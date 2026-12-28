package dropsupervisor

import (
	"net/http"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

// extensionOriginPolicy allows Chrome extension background fetches
// (Origin: chrome-extension://...) to reach Mail's write-only ingest endpoints
// without triggering pocketcontext-core's browser-website Origin guard.
//
// Strictly scoped:
//   - only POST /api/ingest/batch, GET/HEAD /api/ingest/ping,
//     GET/HEAD /api/ingest/enrichment-queue, and GET/HEAD /api/ingest/sync-requests
//   - only when X-Mail-Ingest-Token is present
//   - only when Origin starts with "chrome-extension://"
//   - strips Origin, Cookie, and Authorization so only the revocable write-only
//     ingest token can authenticate the forwarded request.
var extensionOriginPolicy = mirror.ExtensionOriginPolicy{
	TokenHeader: "X-Mail-Ingest-Token",
	Routes: []mirror.RouteRule{
		{Method: http.MethodPost, Path: "/api/ingest/batch"},
		{Method: http.MethodGet, Path: "/api/ingest/ping"},
		{Method: http.MethodHead, Path: "/api/ingest/ping"},
		{Method: http.MethodGet, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodHead, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodGet, Path: "/api/ingest/sync-requests"},
		{Method: http.MethodHead, Path: "/api/ingest/sync-requests"},
	},
}

func rewriteExtensionIngestOrigin(in *http.Request, out *http.Request) {
	extensionOriginPolicy.Rewrite(in, out)
}
