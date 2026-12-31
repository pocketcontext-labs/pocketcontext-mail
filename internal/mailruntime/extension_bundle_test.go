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

	// Within 1 hour with same version -> throttled (no SQLite write).
	curTime = curTime.Add(30 * time.Minute)
	RecordExtensionVersion(app, "0.5.0", "Other Label")
	status2, _ := loadExtensionClientStatus(app)
	if status2.SeenAt != "2026-12-28T12:00:00Z" || status2.TokenLabel != "Work Chrome" {
		t.Fatalf("expected write to be throttled within 1h, got %+v", status2)
	}

	// After >= 1 hour with same version -> writes updated seen_at.
	curTime = curTime.Add(35 * time.Minute)
	RecordExtensionVersion(app, "0.5.0", "Work Chrome 2")
	status3, _ := loadExtensionClientStatus(app)
	if status3.SeenAt != "2026-12-28T13:05:00Z" || status3.TokenLabel != "Work Chrome 2" {
		t.Fatalf("expected write after 1h TTL, got %+v", status3)
	}

	// Version change bypasses throttle immediately.
	curTime = curTime.Add(30 * time.Second)
	RecordExtensionVersion(app, "0.5.1", "Work Chrome 2")
	status4, _ := loadExtensionClientStatus(app)
	if status4.Version != "0.5.1" || status4.SeenAt != "2026-12-28T13:05:30Z" {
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

func TestReadOnlyIngestEndpointsZeroSQLiteWrites(t *testing.T) {
	app := newTestApp(t)

	origExtNow := extensionNow
	origTokNow := tokenNow
	origVer := buildinfo.Version
	t.Cleanup(func() {
		extensionNow = origExtNow
		tokenNow = origTokNow
		buildinfo.Version = origVer
	})
	buildinfo.Version = "0.6.1"

	curTime := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	extensionNow = func() time.Time { return curTime }
	tokenNow = func() time.Time { return curTime }

	mux, _ := buildTestRouterWithUser(t, app)
	meta, secret, err := CreateIngestToken(app, "Desktop Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	// Seed extension_client_status once via initial GET /api/ingest/ping.
	// Note: last_used_at must remain empty on GET even on the first request.
	seedReq := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	seedReq.Header.Set(IngestTokenHeader, secret)
	seedReq.Header.Set(ExtensionVersionHeader, "0.6.1")
	seedRec := httptest.NewRecorder()
	mux.ServeHTTP(seedRec, seedReq)
	if seedRec.Code != http.StatusOK {
		t.Fatalf("initial GET /api/ingest/ping status=%d body=%s", seedRec.Code, seedRec.Body.String())
	}

	tokAfterSeed, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("find token: %v", err)
	}
	if tokAfterSeed.GetString("last_used_at") != "" {
		t.Fatalf("expected GET /api/ingest/ping not to touch last_used_at, got %q", tokAfterSeed.GetString("last_used_at"))
	}
	statusAfterSeed, _ := loadExtensionClientStatus(app)
	if statusAfterSeed.Version != "0.6.1" || statusAfterSeed.SeenAt != "2026-12-31T10:00:00Z" {
		t.Fatalf("unexpected seeded extension status: %+v", statusAfterSeed)
	}

	// Track every SQLite record mutation from this point onward.
	writes := 0
	app.OnRecordCreate().BindFunc(func(e *core.RecordEvent) error {
		writes++
		return e.Next()
	})
	app.OnRecordUpdate().BindFunc(func(e *core.RecordEvent) error {
		writes++
		return e.Next()
	})
	app.OnRecordDelete().BindFunc(func(e *core.RecordEvent) error {
		writes++
		return e.Next()
	})

	// Advance clock by 3 hours (well beyond 1h throttle) and hit read-only ingest endpoints repeatedly.
	curTime = curTime.Add(3 * time.Hour)
	for i := 0; i < 5; i++ {
		curTime = curTime.Add(15 * time.Minute)
		for _, tc := range []struct {
			method string
			path   string
		}{
			{http.MethodGet, "/api/ingest/sync-requests"},
			{http.MethodHead, "/api/ingest/sync-requests"},
			{http.MethodGet, "/api/ingest/ping"},
			{http.MethodHead, "/api/ingest/ping"},
			{http.MethodGet, "/api/ingest/enrichment-queue"},
			{http.MethodHead, "/api/ingest/enrichment-queue"},
		} {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			req.Header.Set(IngestTokenHeader, secret)
			req.Header.Set(ExtensionVersionHeader, "0.6.1")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s %s status=%d body=%s", tc.method, tc.path, rec.Code, rec.Body.String())
			}
		}
	}

	if writes != 0 {
		t.Fatalf("expected 0 SQLite record writes across steady-state read-only ingest requests, got %d", writes)
	}
	tokAfterReads, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("find token after reads: %v", err)
	}
	if tokAfterReads.GetString("last_used_at") != "" {
		t.Fatalf("expected last_used_at untouched after read-only requests, got %q", tokAfterReads.GetString("last_used_at"))
	}
	statusAfterReads, _ := loadExtensionClientStatus(app)
	if statusAfterReads.SeenAt != "2026-12-31T10:00:00Z" || statusAfterReads.Version != "0.6.1" {
		t.Fatalf("expected extension_client_status untouched after read-only requests, got %+v", statusAfterReads)
	}

	// Changing X-Extension-Version on GET writes once, then subsequent GETs do zero writes again.
	reqUpgrade := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	reqUpgrade.Header.Set(IngestTokenHeader, secret)
	reqUpgrade.Header.Set(ExtensionVersionHeader, "0.6.2")
	recUpgrade := httptest.NewRecorder()
	mux.ServeHTTP(recUpgrade, reqUpgrade)
	if recUpgrade.Code != http.StatusOK {
		t.Fatalf("GET /api/ingest/ping upgrade status=%d", recUpgrade.Code)
	}
	if writes != 1 {
		t.Fatalf("expected exactly 1 write on extension version change, got %d", writes)
	}
	statusUpgraded, _ := loadExtensionClientStatus(app)
	if statusUpgraded.Version != "0.6.2" {
		t.Fatalf("expected version updated to 0.6.2, got %+v", statusUpgraded)
	}

	curTime = curTime.Add(2 * time.Hour)
	reqPostUpgrade := httptest.NewRequest(http.MethodGet, "/api/ingest/sync-requests", nil)
	reqPostUpgrade.Header.Set(IngestTokenHeader, secret)
	reqPostUpgrade.Header.Set(ExtensionVersionHeader, "0.6.2")
	recPostUpgrade := httptest.NewRecorder()
	mux.ServeHTTP(recPostUpgrade, reqPostUpgrade)
	if recPostUpgrade.Code != http.StatusOK {
		t.Fatalf("GET /api/ingest/sync-requests post-upgrade status=%d", recPostUpgrade.Code)
	}
	if writes != 1 {
		t.Fatalf("expected 0 additional writes after version settled, got total writes=%d", writes)
	}

	// POST /api/ingest/batch touches last_used_at once, then throttles updates for 1 hour.
	batchBody := []byte(`{"surface":"inbox","contacts":[],"threads":[],"messages":[]}`)
	post1 := httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewReader(batchBody))
	post1.Header.Set(IngestTokenHeader, secret)
	post1.Header.Set(ExtensionVersionHeader, "0.6.2")
	post1.Header.Set("Content-Type", "application/json")
	recPost1 := httptest.NewRecorder()
	mux.ServeHTTP(recPost1, post1)
	if recPost1.Code != http.StatusOK {
		t.Fatalf("POST /api/ingest/batch #1 status=%d body=%s", recPost1.Code, recPost1.Body.String())
	}
	tokAfterPost1, _ := app.FindRecordById("ingest_tokens", meta.ID)
	wantLastUsed1 := curTime.Format(time.RFC3339)
	if tokAfterPost1.GetString("last_used_at") != wantLastUsed1 {
		t.Fatalf("expected last_used_at=%q after first POST, got %q", wantLastUsed1, tokAfterPost1.GetString("last_used_at"))
	}

	// Within 1 hour -> last_used_at NOT rewritten.
	curTime = curTime.Add(30 * time.Minute)
	post2 := httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewReader(batchBody))
	post2.Header.Set(IngestTokenHeader, secret)
	post2.Header.Set(ExtensionVersionHeader, "0.6.2")
	post2.Header.Set("Content-Type", "application/json")
	recPost2 := httptest.NewRecorder()
	mux.ServeHTTP(recPost2, post2)
	if recPost2.Code != http.StatusOK {
		t.Fatalf("POST /api/ingest/batch #2 status=%d body=%s", recPost2.Code, recPost2.Body.String())
	}
	tokAfterPost2, _ := app.FindRecordById("ingest_tokens", meta.ID)
	if tokAfterPost2.GetString("last_used_at") != wantLastUsed1 {
		t.Fatalf("expected last_used_at throttled within 1h (%q), got %q", wantLastUsed1, tokAfterPost2.GetString("last_used_at"))
	}

	// After >= 1 hour -> last_used_at updated.
	curTime = curTime.Add(35 * time.Minute)
	post3 := httptest.NewRequest(http.MethodPost, "/api/ingest/batch", bytes.NewReader(batchBody))
	post3.Header.Set(IngestTokenHeader, secret)
	post3.Header.Set(ExtensionVersionHeader, "0.6.2")
	post3.Header.Set("Content-Type", "application/json")
	recPost3 := httptest.NewRecorder()
	mux.ServeHTTP(recPost3, post3)
	if recPost3.Code != http.StatusOK {
		t.Fatalf("POST /api/ingest/batch #3 status=%d body=%s", recPost3.Code, recPost3.Body.String())
	}
	tokAfterPost3, _ := app.FindRecordById("ingest_tokens", meta.ID)
	wantLastUsed3 := curTime.Format(time.RFC3339)
	if tokAfterPost3.GetString("last_used_at") != wantLastUsed3 {
		t.Fatalf("expected last_used_at updated after 1h to %q, got %q", wantLastUsed3, tokAfterPost3.GetString("last_used_at"))
	}
}
