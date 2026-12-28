package mailruntime

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
)

const maxJSONBodyBytes = 16 << 20

type opEnvelope struct {
	Op             string         `json:"op"`
	Input          map[string]any `json:"input"`
	IdempotencyKey string         `json:"idempotency_key,omitempty"`
	ReportedAgent  string         `json:"reported_agent,omitempty"`
}

// Register binds all PocketContext Mail HTTP endpoints onto the PocketBase server.
func Register(app core.App, ctx appserver.RegisterContext) error {
	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		// Authenticated owner/agent read ops.
		se.Router.POST("/api/mail/read", func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			env, err := decodeEnvelope(re, maxJSONBodyBytes)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			out, err := DispatchRead(app, env.Op, env.Input)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, out)
		})

		// Authenticated owner/agent write ops.
		writeHandler := func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			env, err := decodeEnvelope(re, maxJSONBodyBytes)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			out, err := DispatchWrite(app, env.Op, env.Input)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, out)
		}
		se.Router.POST("/api/mail/write", writeHandler)
		se.Router.POST("/api/mail/agent-write", writeHandler)

		// Sanitized portable backup download (scrubs ingest_tokens, sync_requests & auth secrets).
		se.Router.GET("/api/mail/portable-backup", func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			liveDB := ctx.LivePath
			if liveDB == "" {
				liveDB = filepath.Join(app.DataDir(), "data.db")
			}
			localDir := app.DataDir()
			tempDir := app.DataDir()
			if ctx.Project != nil {
				localDir = filepath.Dir(ctx.Project.DB)
				if ctx.Project.Cache != "" {
					tempDir = ctx.Project.Cache
				}
			}
			name := fmt.Sprintf("pocketcontext-mail-backup-%s.zip", time.Now().UTC().Format("20060102-150405"))
			re.Response.Header().Set("Cache-Control", "no-store")
			re.Response.Header().Set("Content-Type", "application/zip")
			re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, name))
			if err := WritePortableBackup(re.Request.Context(), re.Response, liveDB, localDir, tempDir, portablebackup.DefaultMaxBytes); err != nil {
				return re.InternalServerError("Could not create portable backup.", err)
			}
			return nil
		})

		// Write-only Chrome extension ingest health check (X-Mail-Ingest-Token only).
		pingHandler := func(re *core.RequestEvent) error {
			tokRec, err := AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader))
			if err != nil {
				return re.UnauthorizedError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Request.Method == http.MethodHead {
				return re.NoContent(http.StatusOK)
			}
			return re.JSON(http.StatusOK, map[string]any{
				"ok":           true,
				"app":          "pocketcontext-mail",
				"token_label":  tokRec.GetString("label"),
				"token_prefix": tokRec.GetString("token_prefix"),
			})
		}
		se.Router.GET("/api/ingest/ping", pingHandler)
		se.Router.HEAD("/api/ingest/ping", pingHandler)

		// PII-free enrichment queue returning thread watermarks + pending sync_requests.
		enrichmentQueueHandler := func(re *core.RequestEvent) error {
			if re.Auth == nil {
				if _, err := AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader)); err != nil {
					return re.UnauthorizedError(err.Error(), nil)
				}
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Request.Method == http.MethodHead {
				return re.NoContent(http.StatusOK)
			}
			limit := 50
			if rawLimit := strings.TrimSpace(re.Request.URL.Query().Get("limit")); rawLimit != "" {
				if parsed, err := strconv.Atoi(rawLimit); err == nil {
					limit = parsed
				}
			}
			queue, err := BuildEnrichmentQueue(app, limit)
			if err != nil {
				return re.InternalServerError("Could not build enrichment queue.", err)
			}
			return re.JSON(http.StatusOK, queue)
		}
		se.Router.GET("/api/ingest/enrichment-queue", enrichmentQueueHandler)
		se.Router.HEAD("/api/ingest/enrichment-queue", enrichmentQueueHandler)

		// PII-free pending priority sync_requests for Chrome extension.
		syncRequestsHandler := func(re *core.RequestEvent) error {
			if re.Auth == nil {
				if _, err := AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader)); err != nil {
					return re.UnauthorizedError(err.Error(), nil)
				}
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Request.Method == http.MethodHead {
				return re.NoContent(http.StatusOK)
			}
			items, err := ListPendingSyncRequests(app)
			if err != nil {
				return re.InternalServerError("Could not list sync requests.", err)
			}
			return re.JSON(http.StatusOK, map[string]any{
				"sync_requests": items,
				"count":         len(items),
			})
		}
		se.Router.GET("/api/ingest/sync-requests", syncRequestsHandler)
		se.Router.HEAD("/api/ingest/sync-requests", syncRequestsHandler)

		// Write-only Chrome extension batch ingest (X-Mail-Ingest-Token only).
		se.Router.POST("/api/ingest/batch", func(re *core.RequestEvent) error {
			if _, err := AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader)); err != nil {
				return re.UnauthorizedError(err.Error(), nil)
			}
			re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, maxJSONBodyBytes)
			var req IngestBatchRequest
			if err := json.NewDecoder(re.Request.Body).Decode(&req); err != nil {
				return re.BadRequestError("Invalid JSON ingest batch.", nil)
			}
			res, err := IngestBatch(app, req)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, res)
		})

		registerReaderIcons(se)
		return se.Next()
	})
	return nil
}

func decodeEnvelope(re *core.RequestEvent, limit int64) (opEnvelope, error) {
	re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, limit)
	var env opEnvelope
	if err := json.NewDecoder(re.Request.Body).Decode(&env); err != nil {
		return opEnvelope{}, fmt.Errorf("invalid JSON request body")
	}
	if strings.TrimSpace(env.Op) == "" {
		return opEnvelope{}, fmt.Errorf("op is required")
	}
	if env.Input == nil {
		env.Input = map[string]any{}
	}
	return env, nil
}
