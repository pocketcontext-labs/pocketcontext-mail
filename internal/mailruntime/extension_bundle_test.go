package mailruntime

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/buildinfo"
)

func buildTestRouterWithUser(t *testing.T, app core.App) (http.Handler, string) {
	t.Helper()

	usersCol, err := app.FindCollectionByNameOrId("users")
	if err != nil || usersCol == nil {
		usersCol = core.NewAuthCollection("users")
		if err := app.Save(usersCol); err != nil {
			t.Fatalf("create users auth collection: %v", err)
		}
	}
	userRec := core.NewRecord(usersCol)
	userRec.SetEmail("owner@local.invalid")
	userRec.SetPassword("strong-test-password-12345")
	if err := app.Save(userRec); err != nil {
		t.Fatalf("save test user: %v", err)
	}
	authToken, err := userRec.NewAuthToken()
	if err != nil {
		t.Fatalf("mint auth token: %v", err)
	}

	if err := Register(app, appserver.RegisterContext{}); err != nil {
		t.Fatalf("Register routes: %v", err)
	}
	r, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("apis.NewRouter: %v", err)
	}
	se := &core.ServeEvent{App: app, Router: r}
	if err := app.OnServe().Trigger(se); err != nil {
		t.Fatalf("OnServe trigger: %v", err)
	}
	mux, err := r.BuildMux()
	if err != nil {
		t.Fatalf("BuildMux: %v", err)
	}
	return mux, authToken
}

func makeSampleZipBytes(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("manifest.json")
	if err != nil {
		t.Fatalf("zip create: %v", err)
	}
	if _, err := w.Write([]byte(`{"manifest_version":3,"version":"0.6.0"}`)); err != nil {
		t.Fatalf("zip write: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

func TestRecordExtensionVersionThrottleAndMetadata(t *testing.T) {
	app := newTestApp(t)

	origNow := extensionNow
	origVer := buildinfo.Version
	origFS := extensionAssetsFS
	t.Cleanup(func() {
		extensionNow = origNow
		buildinfo.Version = origVer
		extensionAssetsFS = origFS
	})

	fakeZip := makeSampleZipBytes(t)
	sum := sha256.Sum256(fakeZip)
	fakeSha := hex.EncodeToString(sum[:])
	extensionAssetsFS = fstest.MapFS{
		extensionZipAssetPath: &fstest.MapFile{Data: fakeZip},
	}

	curTime := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	extensionNow = func() time.Time { return curTime }

	// Empty / whitespace version is a no-op.
	RecordExtensionVersion(app, "   \n\t ", "Ignored")
	status, rec := loadExtensionClientStatus(app)
	if rec != nil || status.Version != "" {
		t.Fatalf("expected empty version to be a no-op, got rec=%v status=%+v", rec, status)
	}

	// First record writes immediately and sanitizes non-printable ASCII + max length.
	RecordExtensionVersion(app, " 0.5.0\x00\x1f ", "Work Chrome")
	status1, rec1 := loadExtensionClientStatus(app)
	if rec1 == nil || status1.Version != "0.5.0" || status1.TokenLabel != "Work Chrome" || status1.SeenAt != "2026-12-28T12:00:00Z" {
		t.Fatalf("unexpected initial status: %+v", status1)
	}

	// Within 5 minutes with same version -> throttled (no SQLite write).
	curTime = curTime.Add(2 * time.Minute)
	RecordExtensionVersion(app, "0.5.0", "Other Label")
	status2, _ := loadExtensionClientStatus(app)
	if status2.SeenAt != "2026-12-28T12:00:00Z" || status2.TokenLabel != "Work Chrome" {
		t.Fatalf("expected write to be throttled within 5m, got %+v", status2)
	}

	// After >= 5 minutes with same version -> writes updated seen_at.
	curTime = curTime.Add(4 * time.Minute)
	RecordExtensionVersion(app, "0.5.0", "Work Chrome 2")
	status3, _ := loadExtensionClientStatus(app)
	if status3.SeenAt != "2026-12-28T12:06:00Z" || status3.TokenLabel != "Work Chrome 2" {
		t.Fatalf("expected write after 5m TTL, got %+v", status3)
	}

	// Version change bypasses throttle immediately.
	curTime = curTime.Add(30 * time.Second)
	RecordExtensionVersion(app, "0.5.1", "Work Chrome 2")
	status4, _ := loadExtensionClientStatus(app)
	if status4.Version != "0.5.1" || status4.SeenAt != "2026-12-28T12:06:30Z" {
		t.Fatalf("expected immediate write on version change, got %+v", status4)
	}

	// Strict tagged release: 0.6.0 > 0.5.1 -> update_available = true & GitHub URLs populated.
	buildinfo.Version = "0.6.0"
	meta := ExtensionMetadata(app)
	if meta["app_version"] != "0.6.0" {
		t.Fatalf("unexpected app_version: %v", meta["app_version"])
	}
	if meta["github_release_tag"] != "v0.6.0" {
		t.Fatalf("unexpected github_release_tag: %v", meta["github_release_tag"])
	}
	wantZipURL := "https://github.com/pocketcontext-labs/pocketcontext-mail/releases/download/v0.6.0/pocketcontext-mail-extension-v0.6.0.zip"
	if meta["github_zip_url"] != wantZipURL || meta["github_sha256_url"] != wantZipURL+".sha256" {
		t.Fatalf("unexpected github URLs: zip=%v sha=%v", meta["github_zip_url"], meta["github_sha256_url"])
	}
	if meta["embedded_available"] != true || meta["embedded_sha256"] != fakeSha || meta["embedded_size_bytes"] != len(fakeZip) {
		t.Fatalf("unexpected embedded metadata: %+v", meta)
	}
	if meta["update_available"] != true {
		t.Fatalf("expected update_available=true when 0.5.1 < 0.6.0, got %+v", meta)
	}
	if meta["install_dir"] != "~/.pocketcontext/extensions/pocketcontext-mail" || meta["download_path"] != "/api/mail/extension.zip" {
		t.Fatalf("unexpected paths: %+v", meta)
	}

	// Same version -> update_available = false.
	RecordExtensionVersion(app, "0.6.0", "Work Chrome 2")
	metaSame := ExtensionMetadata(app)
	if metaSame["update_available"] != false {
		t.Fatalf("expected update_available=false when 0.6.0 == 0.6.0")
	}

	// Numeric semver comparison (0.10.0 > 0.9.0).
	buildinfo.Version = "0.10.0"
	RecordExtensionVersion(app, "0.9.0", "Work Chrome 2")
	metaNum := ExtensionMetadata(app)
	if metaNum["update_available"] != true {
		t.Fatalf("expected update_available=true when 0.9.0 < 0.10.0")
	}

	// Non-semver / dev build -> GitHub URLs omitted & update_available = false.
	buildinfo.Version = "dev"
	metaDev := ExtensionMetadata(app)
	if metaDev["github_release_tag"] != "" || metaDev["github_zip_url"] != "" || metaDev["github_sha256_url"] != "" {
		t.Fatalf("expected empty GitHub URLs for dev version, got %+v", metaDev)
	}
	if metaDev["update_available"] != false {
		t.Fatalf("expected update_available=false for dev version")
	}

	// Dirty/prerelease build -> GitHub URLs omitted & update_available = false.
	buildinfo.Version = "0.6.0-rc1"
	metaRC := ExtensionMetadata(app)
	if metaRC["github_release_tag"] != "" || metaRC["github_zip_url"] != "" || metaRC["update_available"] != false {
		t.Fatalf("expected empty GitHub URLs and no update flag for non-strict semver %q, got %+v", buildinfo.Version, metaRC)
	}
}

func TestIngestPingRecordsVersionAndReturnsServerVersion(t *testing.T) {
	app := newTestApp(t)
	origVer := buildinfo.Version
	t.Cleanup(func() { buildinfo.Version = origVer })
	buildinfo.Version = "0.6.0"

	mux, _ := buildTestRouterWithUser(t, app)
	_, secret, err := CreateIngestToken(app, "Laptop Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set(IngestTokenHeader, secret)
	req.Header.Set(ExtensionVersionHeader, "0.5.2")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/ingest/ping status=%d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode ping response: %v", err)
	}
	if payload["ok"] != true || payload["version"] != "0.6.0" || payload["token_label"] != "Laptop Chrome" {
		t.Fatalf("unexpected ping payload: %+v", payload)
	}

	wsAny, err := DispatchRead(app, "workspace.info", nil)
	if err != nil {
		t.Fatalf("workspace.info failed: %v", err)
	}
	ws := wsAny.(map[string]any)
	ext, ok := ws["extension"].(map[string]any)
	if !ok {
		t.Fatalf("workspace.info missing extension object: %#v", ws)
	}
	if ext["last_seen_version"] != "0.5.2" || ext["last_seen_label"] != "Laptop Chrome" || ext["update_available"] != true {
		t.Fatalf("unexpected workspace.info.extension after ping: %+v", ext)
	}
}

func TestExtensionZipEndpointAuthAndServing(t *testing.T) {
	app := newTestApp(t)
	origVer := buildinfo.Version
	origFS := extensionAssetsFS
	t.Cleanup(func() {
		buildinfo.Version = origVer
		extensionAssetsFS = origFS
	})
	buildinfo.Version = "0.6.0"

	mux, authToken := buildTestRouterWithUser(t, app)

	// 1. Unauthenticated request MUST be rejected with 401.
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/mail/extension.zip", nil)
	recUnauth := httptest.NewRecorder()
	mux.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/mail/extension.zip, got %d (%s)", recUnauth.Code, recUnauth.Body.String())
	}

	// 2. Authenticated request when embedded ZIP is absent -> 404 JSON.
	extensionAssetsFS = fstest.MapFS{}
	req404 := httptest.NewRequest(http.MethodGet, "/api/mail/extension.zip", nil)
	req404.Header.Set("Authorization", authToken)
	rec404 := httptest.NewRecorder()
	mux.ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when embedded zip absent, got %d (%s)", rec404.Code, rec404.Body.String())
	}
	var errBody map[string]any
	if err := json.Unmarshal(rec404.Body.Bytes(), &errBody); err != nil {
		t.Fatalf("expected JSON 404 body, got %q: %v", rec404.Body.String(), err)
	}

	// 3. Authenticated request when embedded ZIP is present -> 200 valid ZIP + headers.
	sampleZip := makeSampleZipBytes(t)
	sum := sha256.Sum256(sampleZip)
	wantSha := hex.EncodeToString(sum[:])
	extensionAssetsFS = fstest.MapFS{
		extensionZipAssetPath: &fstest.MapFile{Data: sampleZip},
	}

	reqOK := httptest.NewRequest(http.MethodGet, "/api/mail/extension.zip", nil)
	reqOK.Header.Set("Authorization", authToken)
	recOK := httptest.NewRecorder()
	mux.ServeHTTP(recOK, reqOK)
	if recOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for authenticated /api/mail/extension.zip, got %d (%s)", recOK.Code, recOK.Body.String())
	}
	if recOK.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected Cache-Control: %q", recOK.Header().Get("Cache-Control"))
	}
	if recOK.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("unexpected Content-Type: %q", recOK.Header().Get("Content-Type"))
	}
	wantDisp := `attachment; filename="pocketcontext-mail-extension-v0.6.0.zip"`
	if recOK.Header().Get("Content-Disposition") != wantDisp {
		t.Fatalf("unexpected Content-Disposition: got %q want %q", recOK.Header().Get("Content-Disposition"), wantDisp)
	}
	if recOK.Header().Get("X-Extension-SHA256") != wantSha {
		t.Fatalf("unexpected X-Extension-SHA256: got %q want %q", recOK.Header().Get("X-Extension-SHA256"), wantSha)
	}
	if !bytes.Equal(recOK.Body.Bytes(), sampleZip) {
		t.Fatalf("downloaded ZIP bytes did not match embedded ZIP")
	}
	if _, err := zip.NewReader(bytes.NewReader(recOK.Body.Bytes()), int64(recOK.Body.Len())); err != nil {
		t.Fatalf("downloaded body is not a valid ZIP: %v", err)
	}
}
