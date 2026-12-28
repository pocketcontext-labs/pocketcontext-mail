package appconfig

import (
	"net/http"
	"testing"
)

func TestPublicRouteAllowlistAndSecretIsolation(t *testing.T) {
	cfg, err := LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig failed: %v", err)
	}

	// Internal security collections must NEVER be exposed in server.json.
	for _, secret := range []string{"users", "ingest_tokens", "mail_settings", "sync_requests"} {
		if cfg.Listed(secret) {
			t.Fatalf("secret/internal collection %q must NOT be listed in server.json", secret)
		}
	}

	// Expected allowed public routes.
	allowed := [][2]string{
		{http.MethodGet, "/"},
		{http.MethodGet, "/api/drop/sign-in"},
		{http.MethodPost, "/api/drop/sign-in"},
		{http.MethodGet, "/api/context/schema"},
		{http.MethodPost, "/api/context/query"},
		{http.MethodPost, "/api/context/search"},
		{http.MethodPost, "/api/mail/read"},
		{http.MethodPost, "/api/mail/write"},
		{http.MethodPost, "/api/mail/agent-write"},
		{http.MethodGet, "/api/mail/portable-backup"},
		{http.MethodPost, "/api/mail/portable-restore"},
		{http.MethodGet, "/api/mail/extension.zip"},
		{http.MethodHead, "/api/mail/extension.zip"},
		{http.MethodGet, "/api/ingest/ping"},
		{http.MethodHead, "/api/ingest/ping"},
		{http.MethodGet, "/api/ingest/enrichment-queue"},
		{http.MethodHead, "/api/ingest/enrichment-queue"},
		{http.MethodGet, "/api/ingest/sync-requests"},
		{http.MethodHead, "/api/ingest/sync-requests"},
		{http.MethodPost, "/api/ingest/batch"},
		{http.MethodGet, "/favicon.ico"},
		{http.MethodGet, "/apple-touch-icon.png"},
		{http.MethodGet, "/icon-192.png"},
		{http.MethodGet, "/icon-512.png"},
		{http.MethodGet, "/icon-maskable-512.png"},
		{http.MethodGet, "/manifest.webmanifest"},
	}
	for _, tc := range allowed {
		if !cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be allowed", tc[0], tc[1])
		}
	}

	// Generic PocketBase REST collection routes and admin routes MUST stay blocked.
	blocked := [][2]string{
		{http.MethodGet, "/api/collections/contacts/records"},
		{http.MethodGet, "/api/collections/threads/records"},
		{http.MethodGet, "/api/collections/messages/records"},
		{http.MethodGet, "/api/collections/ingest_tokens/records"},
		{http.MethodPost, "/api/collections/ingest_tokens/records"},
		{http.MethodGet, "/api/collections/sync_requests/records"},
		{http.MethodDelete, "/api/collections/contacts/records/123"},
		{http.MethodGet, "/_/"},
		{http.MethodPost, "/api/bundle/token"},
		{http.MethodPost, "/api/bundle/flush"},
		{http.MethodPost, "/api/ingest/enrichment-queue"},
		{http.MethodDelete, "/api/ingest/enrichment-queue"},
		{http.MethodPost, "/api/ingest/sync-requests"},
		{http.MethodDelete, "/api/ingest/sync-requests"},
		{http.MethodGet, "/api/mail/portable-restore"},
		{http.MethodDelete, "/api/mail/portable-restore"},
		{http.MethodPost, "/api/mail/extension.zip"},
		{http.MethodDelete, "/api/mail/extension.zip"},
	}
	for _, tc := range blocked {
		if cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be blocked", tc[0], tc[1])
		}
	}
}
