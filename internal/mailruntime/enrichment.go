package mailruntime

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const syncRequestTTL = 10 * time.Minute

// ThreadWatermark is a strictly PII-free summary of a thread's capture state
// exposed to the Chrome extension on GET /api/ingest/enrichment-queue.
// It contains ONLY the opaque Gmail thread_key, message count, and timestamp —
// never subject, snippet, participants, email addresses, or bodies.
type ThreadWatermark struct {
	ThreadKey     string `json:"thread_key"`
	MessageCount  int    `json:"message_count"`
	LastMessageAt string `json:"last_message_at"`
	NeedsDetail   bool   `json:"needs_detail"`
	GmailURL      string `json:"gmail_url"`
}

// PendingSyncRequest is a strictly PII-free priority refresh job exposed to the
// Chrome extension on GET /api/ingest/sync-requests and GET /api/ingest/enrichment-queue.
type PendingSyncRequest struct {
	ID           string `json:"id"`
	ResourceType string `json:"resource_type"`
	ThreadKey    string `json:"thread_key,omitempty"`
	TargetURL    string `json:"target_url"`
	RequestedAt  string `json:"requested_at"`
	ExpiresAt    string `json:"expires_at"`
}

// EnrichmentQueueResponse is the strictly PII-free response of GET /api/ingest/enrichment-queue.
type EnrichmentQueueResponse struct {
	Watermarks          []ThreadWatermark    `json:"watermarks"`
	Counts              map[string]int       `json:"counts"`
	PendingSyncRequests []PendingSyncRequest `json:"pending_sync_requests"`
}

// SyncRequestResult is returned to the authenticated owner UI/MCP caller when
// queueing a priority refresh request in Gmail Web.
type SyncRequestResult struct {
	OK           bool               `json:"ok"`
	GmailURL     string             `json:"gmail_url"`
	SyncRequest  PendingSyncRequest `json:"sync_request"`
	PendingCount int                `json:"pending_count"`
}

// BuildEnrichmentQueue builds a strictly PII-free list of thread watermarks
// (prioritizing threads with 0 captured messages) plus pending sync_requests.
func BuildEnrichmentQueue(app core.App, limit int) (*EnrichmentQueueResponse, error) {
	limit = clampInt(limit, 1, 200)

	var totalThreads, threadsWithoutMessages int
	_ = app.DB().NewQuery("SELECT count(*) FROM threads").Row(&totalThreads)
	_ = app.DB().NewQuery("SELECT count(*) FROM threads WHERE COALESCE(message_count, 0) = 0").Row(&threadsWithoutMessages)

	var rows []struct {
		ThreadKey     string `db:"thread_key"`
		MessageCount  int    `db:"message_count"`
		LastMessageAt string `db:"last_message_at"`
		GmailURL      string `db:"gmail_url"`
	}
	err := app.DB().NewQuery(`
		SELECT
			COALESCE(thread_key, '') AS thread_key,
			COALESCE(message_count, 0) AS message_count,
			COALESCE(last_message_at, '') AS last_message_at,
			COALESCE(gmail_url, '') AS gmail_url
		FROM threads
		WHERE TRIM(COALESCE(thread_key, '')) != ''
		ORDER BY
			CASE WHEN COALESCE(message_count, 0) = 0 THEN 0 ELSE 1 END ASC,
			last_message_at DESC,
			updated DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": limit}).All(&rows)
	if err != nil {
		return nil, err
	}

	watermarks := make([]ThreadWatermark, 0, len(rows))
	for _, r := range rows {
		tk := strings.TrimSpace(r.ThreadKey)
		if tk == "" {
			continue
		}
		gurl := sanitizeGmailURL(r.GmailURL, tk)
		watermarks = append(watermarks, ThreadWatermark{
			ThreadKey:     tk,
			MessageCount:  r.MessageCount,
			LastMessageAt: r.LastMessageAt,
			NeedsDetail:   r.MessageCount == 0,
			GmailURL:      gurl,
		})
	}

	pending, err := ListPendingSyncRequests(app)
	if err != nil {
		return nil, err
	}

	return &EnrichmentQueueResponse{
		Watermarks: watermarks,
		Counts: map[string]int{
			"threads_total":            totalThreads,
			"threads_without_messages": threadsWithoutMessages,
			"pending_sync_requests":    len(pending),
		},
		PendingSyncRequests: pending,
	}, nil
}

// CreateSyncRequest queues a priority refresh job in sync_requests (TTL 10 minutes)
// and returns the canonical Gmail Web URL to open.
func CreateSyncRequest(app core.App, input map[string]any) (SyncRequestResult, error) {
	rt := strings.ToLower(strings.TrimSpace(strInput(input, "resource_type")))
	resourceID := strings.TrimSpace(strInput(input, "resource_id"))
	if resourceID == "" {
		resourceID = strings.TrimSpace(strInput(input, "thread_id"))
	}
	if resourceID == "" {
		resourceID = strings.TrimSpace(strInput(input, "contact_id"))
	}
	threadKey := strings.TrimSpace(strInput(input, "thread_key"))
	surface := strings.ToLower(strings.TrimSpace(strInput(input, "surface")))

	if rt == "" {
		switch {
		case threadKey != "" || strInput(input, "thread_id") != "":
			rt = "thread"
		case strInput(input, "contact_id") != "":
			rt = "contact"
		case surface != "":
			rt = "surface"
		case resourceID != "":
			rt = "thread"
		default:
			rt = "surface"
			surface = "inbox"
		}
	}

	var targetURL string
	switch rt {
	case "thread":
		if threadKey == "" && resourceID != "" {
			rec, err := app.FindRecordById("threads", resourceID)
			if err != nil || rec == nil {
				return SyncRequestResult{}, errors.New("thread not found")
			}
			threadKey = strings.TrimSpace(rec.GetString("thread_key"))
		}
		if threadKey == "" {
			return SyncRequestResult{}, errors.New("thread_id or thread_key is required")
		}
		targetURL = GmailURLForThread(threadKey)
	case "contact":
		if resourceID == "" {
			return SyncRequestResult{}, errors.New("contact resource_id is required")
		}
		cRec, err := app.FindRecordById("contacts", resourceID)
		if err != nil || cRec == nil {
			return SyncRequestResult{}, errors.New("contact not found")
		}
		// Never place email PII into sync_requests.target_url! Resolve the most recent
		// thread_key for this contact if available, otherwise fall back to #all.
		em := strings.ToLower(strings.TrimSpace(cRec.GetString("email")))
		var latestKey string
		if em != "" {
			_ = app.DB().NewQuery(`
				SELECT COALESCE(t.thread_key, '')
				FROM threads t
				WHERE t.id IN (SELECT thread_id FROM messages WHERE LOWER(sender_email) = {:em})
				   OR LOWER(COALESCE(t.participants, '')) LIKE {:like}
				ORDER BY t.last_message_at DESC
				LIMIT 1
			`).Bind(dbx.Params{"em": em, "like": "%" + em + "%"}).Row(&latestKey)
		}
		threadKey = strings.TrimSpace(latestKey)
		if threadKey != "" {
			targetURL = GmailURLForThread(threadKey)
		} else {
			targetURL = "https://mail.google.com/mail/u/0/#all"
		}
	case "inbox", "sent", "all":
		surface = rt
		rt = "surface"
		targetURL = "https://mail.google.com/mail/u/0/#" + surface
	case "surface":
		switch surface {
		case "", "inbox":
			surface = "inbox"
			targetURL = "https://mail.google.com/mail/u/0/#inbox"
		case "sent":
			targetURL = "https://mail.google.com/mail/u/0/#sent"
		case "all":
			targetURL = "https://mail.google.com/mail/u/0/#all"
		default:
			return SyncRequestResult{}, fmt.Errorf("unsupported surface %q (use inbox, sent, or all)", surface)
		}
	default:
		return SyncRequestResult{}, fmt.Errorf("unsupported resource_type %q (use thread, contact, or surface)", rt)
	}

	col, err := app.FindCollectionByNameOrId("sync_requests")
	if err != nil {
		return SyncRequestResult{}, err
	}

	keyPart := threadKey
	if keyPart == "" {
		keyPart = surface
	}
	if keyPart == "" {
		keyPart = resourceID
	}
	nk := mirror.CanonicalKey("sync", rt+":"+keyPart)
	id := mirror.RecordID("sync_requests", nk)

	now := time.Now().UTC()
	exp := now.Add(syncRequestTTL)

	rec, err := app.FindRecordById("sync_requests", id)
	if err != nil || rec == nil {
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", nk)
	}
	rec.Set("resource_type", rt)
	rec.Set("resource_id", truncateText(resourceID, 64))
	rec.Set("thread_key", truncateText(threadKey, maxShortTextLen))
	rec.Set("target_url", truncateText(targetURL, maxShortTextLen))
	rec.Set("status", "pending")
	rec.Set("requested_at", now.Format(time.RFC3339))
	rec.Set("expires_at", exp.Format(time.RFC3339))
	rec.Set("completed_at", "")
	if err := app.Save(rec); err != nil {
		return SyncRequestResult{}, err
	}

	pending, _ := ListPendingSyncRequests(app)
	return SyncRequestResult{
		OK:           true,
		GmailURL:     targetURL,
		SyncRequest:  recordToSyncRequest(rec),
		PendingCount: len(pending),
	}, nil
}

// ListPendingSyncRequests returns all active, non-expired pending sync_requests
// without exposing any PII.
func ListPendingSyncRequests(app core.App) ([]PendingSyncRequest, error) {
	records, err := app.FindRecordsByFilter("sync_requests", "status = 'pending'", "-requested_at", 100, 0)
	if err != nil {
		return []PendingSyncRequest{}, nil
	}
	now := time.Now().UTC()
	out := make([]PendingSyncRequest, 0, len(records))
	for _, r := range records {
		expStr := strings.TrimSpace(r.GetString("expires_at"))
		if exp, err := time.Parse(time.RFC3339, expStr); err != nil || !exp.After(now) {
			r.Set("status", "expired")
			_ = app.Save(r)
			continue
		}
		out = append(out, recordToSyncRequest(r))
	}
	return out, nil
}

// CompleteSyncRequest marks a pending sync request as completed by ID.
func CompleteSyncRequest(app core.App, id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return errors.New("sync request id is required")
	}
	rec, err := app.FindRecordById("sync_requests", id)
	if err != nil || rec == nil {
		return errors.New("sync request not found")
	}
	rec.Set("status", "completed")
	rec.Set("completed_at", nowUTC())
	return app.Save(rec)
}

// CompleteSyncRequestsForThreadKeys marks pending sync requests whose thread_key
// was just ingested as completed.
func CompleteSyncRequestsForThreadKeys(app core.App, lowerThreadKeys map[string]bool) {
	if len(lowerThreadKeys) == 0 {
		return
	}
	records, err := app.FindRecordsByFilter("sync_requests", "status = 'pending'", "", 100, 0)
	if err != nil {
		return
	}
	now := nowUTC()
	for _, r := range records {
		tk := strings.ToLower(strings.TrimSpace(r.GetString("thread_key")))
		if tk != "" && lowerThreadKeys[tk] {
			r.Set("status", "completed")
			r.Set("completed_at", now)
			_ = app.Save(r)
		}
	}
}

func recordToSyncRequest(r *core.Record) PendingSyncRequest {
	tk := strings.TrimSpace(r.GetString("thread_key"))
	return PendingSyncRequest{
		ID:           r.Id,
		ResourceType: r.GetString("resource_type"),
		ThreadKey:    tk,
		TargetURL:    sanitizeGmailURL(r.GetString("target_url"), tk),
		RequestedAt:  r.GetString("requested_at"),
		ExpiresAt:    r.GetString("expires_at"),
	}
}

func sanitizeGmailURL(raw, threadKey string) string {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(s, "https://mail.google.com/mail/") {
		return s
	}
	if threadKey != "" {
		return GmailURLForThread(threadKey)
	}
	return "https://mail.google.com/mail/u/0/#inbox"
}
