package mailruntime

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/buildinfo"
)

const (
	maxJSONBodyBytes        = 16 << 20
	maxPortableRestoreBytes = 256 << 20
)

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
			liveDB, localDir, _, tempDir := resolveBackupPaths(app, ctx)
			if err := os.MkdirAll(tempDir, 0700); err != nil {
				return re.InternalServerError("Could not prepare backup workspace.", err)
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

		// Atomic in-place portable backup restore (accepts multipart/form-data field "file" or raw application/zip).
		se.Router.POST("/api/mail/portable-restore", func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			liveDB, _, storageDir, tempDir := resolveBackupPaths(app, ctx)
			if err := os.MkdirAll(tempDir, 0700); err != nil {
				return re.InternalServerError("Could not prepare restore workspace.", err)
			}
			workDir, err := os.MkdirTemp(tempDir, ".portable-restore-*")
			if err != nil {
				return re.InternalServerError("Could not prepare restore workspace.", err)
			}
			defer os.RemoveAll(workDir)

			tmpZip := filepath.Join(workDir, "upload.zip")
			if err := streamUploadedBackupZip(re.Request, tmpZip, maxPortableRestoreBytes); err != nil {
				if errors.Is(err, portablebackup.ErrArchiveTooLarge) {
					return re.Error(http.StatusRequestEntityTooLarge, "Backup archive exceeds the 256 MiB upload limit.", nil)
				}
				if errors.Is(err, portablebackup.ErrInvalidArchive) {
					return re.BadRequestError(err.Error(), nil)
				}
				return re.InternalServerError("Could not read uploaded backup archive.", err)
			}

			res, err := mirror.RestorePortableBackupInPlace(re.Request.Context(), mirror.RestoreInPlaceOptions{
				ExpectedApp:      "mail",
				ArchivePath:      tmpZip,
				TargetDBPath:     liveDB,
				TargetStorageDir: storageDir,
				TempDir:          workDir,
				MaxBytes:         maxPortableRestoreBytes,
				PreserveTables:   []string{"ingest_tokens", "sync_requests", "mail_settings"},
			})
			if err != nil {
				if errors.Is(err, portablebackup.ErrArchiveTooLarge) {
					return re.Error(http.StatusRequestEntityTooLarge, err.Error(), nil)
				}
				if errors.Is(err, portablebackup.ErrInvalidArchive) {
					return re.BadRequestError(err.Error(), nil)
				}
				return re.InternalServerError("Could not restore portable backup.", err)
			}

			return re.JSON(http.StatusOK, map[string]any{
				"ok":         true,
				"app":        res.App,
				"version":    res.Version,
				"format":     res.Format,
				"created_at": res.CreatedAt,
				"total_rows": res.TotalRows,
				"tables":     res.Tables,
			})
		})

		// Write-only Chrome extension ingest health check (X-Mail-Ingest-Token only).
		pingHandler := func(re *core.RequestEvent) error {
			readOnly := isReadOnlyMethod(re.Request.Method)
			tokRec, err := authenticateIngestRequest(app, re.Request.Header.Get(IngestTokenHeader), readOnly)
			if err != nil {
				return re.UnauthorizedError(err.Error(), nil)
			}
			recordExtensionVersionForRequest(app, re.Request.Header.Get(ExtensionVersionHeader), tokRec.GetString("label"), readOnly)
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Request.Method == http.MethodHead {
				return re.NoContent(http.StatusOK)
			}
			return re.JSON(http.StatusOK, map[string]any{
				"ok":           true,
				"app":          "pocketcontext-mail",
				"version":      buildinfo.Version,
				"token_label":  tokRec.GetString("label"),
				"token_prefix": tokRec.GetString("token_prefix"),
			})
		}
		se.Router.GET("/api/ingest/ping", pingHandler)
		se.Router.HEAD("/api/ingest/ping", pingHandler)

		// PII-free enrichment queue returning thread watermarks + pending sync_requests.
		enrichmentQueueHandler := func(re *core.RequestEvent) error {
			readOnly := isReadOnlyMethod(re.Request.Method)
			var tokenLabel string
			if re.Auth == nil {
				tokRec, err := authenticateIngestRequest(app, re.Request.Header.Get(IngestTokenHeader), readOnly)
				if err != nil {
					return re.UnauthorizedError(err.Error(), nil)
				}
				tokenLabel = tokRec.GetString("label")
			}
			recordExtensionVersionForRequest(app, re.Request.Header.Get(ExtensionVersionHeader), tokenLabel, readOnly)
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
			readOnly := isReadOnlyMethod(re.Request.Method)
			var tokenLabel string
			if re.Auth == nil {
				tokRec, err := authenticateIngestRequest(app, re.Request.Header.Get(IngestTokenHeader), readOnly)
				if err != nil {
					return re.UnauthorizedError(err.Error(), nil)
				}
				tokenLabel = tokRec.GetString("label")
			}
			recordExtensionVersionForRequest(app, re.Request.Header.Get(ExtensionVersionHeader), tokenLabel, readOnly)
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
			tokRec, err := AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader))
			if err != nil {
				return re.UnauthorizedError(err.Error(), nil)
			}
			RecordExtensionVersion(app, re.Request.Header.Get(ExtensionVersionHeader), tokRec.GetString("label"))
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

		registerExtensionBundleRoute(se)
		registerReaderIcons(se)
		return se.Next()
	})
	return nil
}

func isReadOnlyMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead
}

func authenticateIngestRequest(app core.App, raw string, readOnly bool) (*core.Record, error) {
	if readOnly {
		return AuthenticateIngestTokenReadOnly(app, raw)
	}
	return AuthenticateIngestToken(app, raw)
}

func recordExtensionVersionForRequest(app core.App, version string, tokenLabel string, readOnly bool) {
	if readOnly {
		RecordExtensionVersionReadOnly(app, version, tokenLabel)
		return
	}
	RecordExtensionVersion(app, version, tokenLabel)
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

func resolveBackupPaths(app core.App, ctx appserver.RegisterContext) (liveDB, localDir, storageDir, tempDir string) {
	liveDB = ctx.LivePath
	if liveDB == "" {
		liveDB = filepath.Join(app.DataDir(), "data.db")
	}
	localDir = app.DataDir()
	storageDir = filepath.Join(app.DataDir(), "storage")
	tempDir = app.DataDir()
	if ctx.Project != nil {
		localDir = filepath.Dir(ctx.Project.DB)
		storageDir = ctx.Project.StorageDir()
		if ctx.Project.Cache != "" {
			tempDir = ctx.Project.Cache
		}
	}
	return liveDB, localDir, storageDir, tempDir
}

func streamUploadedBackupZip(r *http.Request, dstPath string, maxBytes int64) error {
	if r == nil || r.Body == nil {
		return fmt.Errorf("%w: empty request body", portablebackup.ErrInvalidArchive)
	}
	var src io.Reader
	var closeSrc func() error

	contentType := strings.TrimSpace(r.Header.Get("Content-Type"))
	mediaType, _, _ := mime.ParseMediaType(contentType)
	if mediaType == "multipart/form-data" {
		mr, err := r.MultipartReader()
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				return portablebackup.ErrArchiveTooLarge
			}
			return fmt.Errorf("%w: invalid multipart upload", portablebackup.ErrInvalidArchive)
		}
		for {
			part, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				return fmt.Errorf("%w: missing multipart field 'file'", portablebackup.ErrInvalidArchive)
			}
			if err != nil {
				var maxErr *http.MaxBytesError
				if errors.As(err, &maxErr) {
					return portablebackup.ErrArchiveTooLarge
				}
				return fmt.Errorf("%w: invalid multipart upload", portablebackup.ErrInvalidArchive)
			}
			if part.FormName() == "file" {
				src = part
				closeSrc = part.Close
				break
			}
			_ = part.Close()
		}
	} else {
		src = r.Body
	}
	if closeSrc != nil {
		defer closeSrc()
	}

	out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	n, copyErr := io.Copy(out, io.LimitReader(src, maxBytes+1))
	closeErr := out.Close()
	if copyErr != nil {
		var maxErr *http.MaxBytesError
		if errors.As(copyErr, &maxErr) {
			return portablebackup.ErrArchiveTooLarge
		}
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if n > maxBytes {
		return portablebackup.ErrArchiveTooLarge
	}
	if n == 0 {
		return fmt.Errorf("%w: uploaded archive is empty", portablebackup.ErrInvalidArchive)
	}
	return nil
}
