package mailruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	assets "github.com/pocketcontext-labs/pocketcontext-mail"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/buildinfo"
)

const (
	ExtensionVersionHeader    = "X-Extension-Version"
	extensionStatusSettingKey = "extension_client_status"
	extensionGithubRepo       = "pocketcontext-labs/pocketcontext-mail"
	extensionAppID            = "pocketcontext-mail"
	extensionDownloadPath     = "/api/mail/extension.zip"
	extensionInstallDir       = "~/.pocketcontext/extensions/" + extensionAppID
	extensionZipAssetPath     = "extension/bundle/extension.zip"
	extensionStatusThrottle   = 1 * time.Hour
	maxExtensionVersionLen    = 40
	maxExtensionLabelLen      = 120
)

var (
	strictSemverRe            = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)$`)
	extensionAssetsFS fs.FS   = assets.Assets
	extensionNow              = func() time.Time { return time.Now().UTC() }
)

type extensionClientStatus struct {
	Version    string `json:"version"`
	SeenAt     string `json:"seen_at"`
	TokenLabel string `json:"token_label,omitempty"`
}

// ReadEmbeddedExtensionZip reads extension/bundle/extension.zip from the embedded binary assets.
// Returns ok=false when the bundle is absent or empty.
func ReadEmbeddedExtensionZip() (data []byte, sha256Hex string, ok bool) {
	if extensionAssetsFS == nil {
		return nil, "", false
	}
	raw, err := fs.ReadFile(extensionAssetsFS, extensionZipAssetPath)
	if err != nil || len(raw) == 0 {
		return nil, "", false
	}
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:]), true
}

func sanitizePrintableASCII(raw string, maxLen int) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(trimmed))
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		if ch >= 0x20 && ch <= 0x7e {
			b.WriteByte(ch)
		}
	}
	out := strings.TrimSpace(b.String())
	if maxLen > 0 && len(out) > maxLen {
		out = strings.TrimSpace(out[:maxLen])
	}
	return out
}

func parseStrictSemver(raw string) ([3]int, string, bool) {
	m := strictSemverRe.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return [3]int{}, "", false
	}
	maj, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	pat, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return [3]int{}, "", false
	}
	return [3]int{maj, min, pat}, fmt.Sprintf("%d.%d.%d", maj, min, pat), true
}

func compareStrictSemver(a, b string) (int, bool) {
	va, _, okA := parseStrictSemver(a)
	vb, _, okB := parseStrictSemver(b)
	if !okA || !okB {
		return 0, false
	}
	for i := 0; i < 3; i++ {
		if va[i] < vb[i] {
			return -1, true
		}
		if va[i] > vb[i] {
			return 1, true
		}
	}
	return 0, true
}

func loadExtensionClientStatus(app core.App) (extensionClientStatus, *core.Record) {
	if app == nil {
		return extensionClientStatus{}, nil
	}
	rec, err := app.FindFirstRecordByFilter("mail_settings", "key = {:key}", dbx.Params{"key": extensionStatusSettingKey})
	if err != nil || rec == nil {
		return extensionClientStatus{}, nil
	}
	var status extensionClientStatus
	if raw := strings.TrimSpace(rec.GetString("value_json")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &status)
	}
	return status, rec
}

// RecordExtensionVersion records the last-seen Chrome extension version in mail_settings.
// Writes are throttled to at most once every hour unless the reported version changes.
func RecordExtensionVersion(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, false)
}

// RecordExtensionVersionReadOnly records the Chrome extension version only when no
// version has been stored yet or the reported version has changed. Steady-state
// GET/HEAD requests with an unchanged version perform zero SQLite writes.
func RecordExtensionVersionReadOnly(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, true)
}

func recordExtensionVersion(app core.App, version string, tokenLabel string, readOnly bool) {
	if app == nil {
		return
	}
	cleanVersion := sanitizePrintableASCII(version, maxExtensionVersionLen)
	if cleanVersion == "" {
		return
	}
	cleanLabel := sanitizePrintableASCII(tokenLabel, maxExtensionLabelLen)
	now := extensionNow().UTC()

	existing, rec := loadExtensionClientStatus(app)
	if rec != nil && existing.Version == cleanVersion {
		if readOnly {
			return
		}
		if existing.SeenAt != "" {
			if seenAt, err := time.Parse(time.RFC3339, existing.SeenAt); err == nil {
				if now.Sub(seenAt) < extensionStatusThrottle {
					return
				}
			}
		}
	}

	payload, err := json.Marshal(extensionClientStatus{
		Version:    cleanVersion,
		SeenAt:     now.Format(time.RFC3339),
		TokenLabel: cleanLabel,
	})
	if err != nil {
		return
	}

	if rec == nil {
		col, err := app.FindCollectionByNameOrId("mail_settings")
		if err != nil || col == nil {
			return
		}
		rec = core.NewRecord(col)
		rec.Set("key", extensionStatusSettingKey)
	}
	rec.Set("value_json", string(payload))
	_ = app.Save(rec)
}

// ExtensionMetadata returns standardized Chrome extension onboarding, download,
// and version-drift metadata for workspace.info.
func ExtensionMetadata(app core.App) map[string]any {
	appVersion := strings.TrimSpace(buildinfo.Version)
	if appVersion == "" {
		appVersion = "dev"
	}

	githubReleaseTag := ""
	githubZipURL := ""
	githubSha256URL := ""
	if _, cleanAppVer, ok := parseStrictSemver(appVersion); ok {
		githubReleaseTag = "v" + cleanAppVer
		githubZipURL = fmt.Sprintf(
			"https://github.com/%s/releases/download/%s/%s-extension-%s.zip",
			extensionGithubRepo,
			githubReleaseTag,
			extensionAppID,
			githubReleaseTag,
		)
		githubSha256URL = githubZipURL + ".sha256"
	}

	zipData, zipSha256, embeddedAvailable := ReadEmbeddedExtensionZip()
	status, _ := loadExtensionClientStatus(app)

	updateAvailable := false
	if cmp, ok := compareStrictSemver(status.Version, appVersion); ok && cmp < 0 {
		updateAvailable = true
	}

	return map[string]any{
		"app_version":         appVersion,
		"download_path":       extensionDownloadPath,
		"embedded_available":  embeddedAvailable,
		"embedded_sha256":     zipSha256,
		"embedded_size_bytes": len(zipData),
		"github_repo":         extensionGithubRepo,
		"github_release_tag":  githubReleaseTag,
		"github_zip_url":      githubZipURL,
		"github_sha256_url":   githubSha256URL,
		"install_dir":         extensionInstallDir,
		"last_seen_version":   status.Version,
		"last_seen_at":        status.SeenAt,
		"last_seen_label":     status.TokenLabel,
		"update_available":    updateAvailable,
	}
}

func extensionBundleFilename() string {
	if _, cleanVer, ok := parseStrictSemver(buildinfo.Version); ok {
		return fmt.Sprintf("%s-extension-v%s.zip", extensionAppID, cleanVer)
	}
	return fmt.Sprintf("%s-extension-dev.zip", extensionAppID)
}

func registerExtensionBundleRoute(e *core.ServeEvent) {
	e.Router.GET(extensionDownloadPath, func(re *core.RequestEvent) error {
		re.Response.Header().Set("Cache-Control", "no-store")
		data, shaHex, ok := ReadEmbeddedExtensionZip()
		if !ok {
			return re.NotFoundError("Embedded Chrome extension bundle is not available in this build.", nil)
		}
		filename := extensionBundleFilename()
		re.Response.Header().Set("Content-Type", "application/zip")
		re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
		re.Response.Header().Set("X-Extension-SHA256", shaHex)
		re.Response.Header().Set("X-Content-Type-Options", "nosniff")
		re.Response.Header().Set("Content-Length", strconv.Itoa(len(data)))
		re.Response.WriteHeader(http.StatusOK)
		if re.Request.Method == http.MethodHead {
			return nil
		}
		_, err := re.Response.Write(data)
		return err
	}).Bind(apis.RequireAuth("users"))
}
