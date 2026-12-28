package mailruntime

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
)

func newTestApp(t *testing.T) core.App {
	t.Helper()
	dir := t.TempDir()
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: dir})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap test app: %v", err)
	}
	if err := migrate1811100000MailSchema(app); err != nil {
		t.Fatalf("migrate mail schema: %v", err)
	}
	t.Cleanup(func() {
		_ = app.ResetBootstrapState()
	})
	return app
}

func TestMirrorTextFieldLimits(t *testing.T) {
	app := newTestApp(t)
	violations, err := mirror.CheckTextFieldLimits(app, mirror.TextFieldLintOptions{
		MinLargeMax:      16384,
		MinMediaDataMax:  65536,
		ExtraLargeFields: []string{"subject", "participants"},
	})
	if err != nil {
		t.Fatalf("CheckTextFieldLimits error: %v", err)
	}
	if len(violations) != 0 {
		t.Fatalf("expected 0 TextField.Max violations, got %d:\n%s", len(violations), strings.Join(violations, "\n"))
	}
}

func TestDirtyDataIngestMixedCaseAndOversizedPayloads(t *testing.T) {
	app := newTestApp(t)

	// 90 KiB base64 avatar_data (exceeds 65536 TextField.Max) + 150 KiB body (exceeds 131072 TextField.Max).
	oversizedAvatar := "data:image/png;base64," + strings.Repeat("A", 90*1024)
	hugeBody := strings.Repeat("Quarterly budget review line. ", 5200) // ~156 KiB

	res1, err := IngestBatch(app, IngestBatchRequest{
		Surface: "inbox",
		Contacts: []IngestContact{
			{
				Email:       "Alice@Acme.COM",
				DisplayName: "Alice Lovelace",
				AvatarData:  oversizedAvatar,
				LastSeenAt:  "2026-12-28T08:00:00Z",
			},
		},
		Threads: []IngestThread{
			{
				ThreadKey:     "FMfcgzQXTest001",
				Subject:       "Q4 Architecture Plan",
				Snippet:       "See full plan inside",
				Participants:  FlexibleText("Alice@Acme.COM, Bob <bob@acme.com>"),
				Labels:        FlexibleJSON(`["Inbox","Engineering"]`),
				LastMessageAt: "2026-12-28T08:00:00Z",
			},
		},
		Messages: []IngestMessage{
			{
				ThreadKey:   "FMfcgzQXTest001",
				MessageUID:  "msg-001",
				SenderEmail: "Alice@Acme.COM",
				SenderName:  "Alice Lovelace",
				Recipients:  FlexibleJSON(`[{"name":"Bob","email":"BOB@ACME.COM"}]`),
				Body:        hugeBody,
				QuotedBody:  strings.Repeat("> Prior thread quote.\n", 2000),
				SentAt:      "2026-12-28T08:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch 1 failed on dirty payload: %v", err)
	}
	if res1.ContactsUpserted != 1 || res1.ThreadsUpserted != 1 || res1.MessagesUpserted != 1 {
		t.Fatalf("unexpected res1: %+v", res1)
	}

	// Second batch with lowercase alice@acme.com and a valid small avatar must merge cleanly without UNIQUE error.
	smallAvatar := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
	_, err = IngestBatch(app, IngestBatchRequest{
		Surface: "thread",
		Contacts: []IngestContact{
			{
				Email:       "alice@acme.com",
				DisplayName: "",
				AvatarData:  smallAvatar,
				LastSeenAt:  "2026-12-28T09:00:00Z",
			},
		},
		Messages: []IngestMessage{
			{
				ThreadKey:   "fmfcgzqxtest001", // mixed-case thread_key
				MessageUID:  "MSG-001",         // mixed-case message_uid
				SenderEmail: "alice@acme.com",
				SenderName:  "",
				Body:        "Short snippet should not clobber full body",
				SentAt:      "2026-12-28T08:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch 2 failed on case-variant merge: %v", err)
	}

	contacts, err := app.FindAllRecords("contacts")
	if err != nil {
		t.Fatalf("FindAllRecords contacts: %v", err)
	}
	// Expect exactly 2 contacts: alice@acme.com and bob@acme.com (no duplicate for Alice@Acme.COM!).
	if len(contacts) != 2 {
		t.Fatalf("expected 2 deduplicated contacts (alice + bob), got %d", len(contacts))
	}
	aliceRec, err := app.FindRecordById("contacts", mirror.RecordID("contacts", mirror.CanonicalKey("email", "alice@acme.com")))
	if err != nil || aliceRec == nil {
		t.Fatalf("expected deterministic alice contact record: %v", err)
	}
	if aliceRec.GetString("display_name") != "Alice Lovelace" {
		t.Fatalf("non-destructive merge regressed display_name: %q", aliceRec.GetString("display_name"))
	}
	if aliceRec.GetString("avatar_data") != smallAvatar {
		t.Fatalf("expected valid small avatar saved, got len=%d", len(aliceRec.GetString("avatar_data")))
	}
	if aliceRec.GetString("domain") != "acme.com" {
		t.Fatalf("expected domain acme.com, got %q", aliceRec.GetString("domain"))
	}
	if aliceRec.GetInt("thread_count") != 1 {
		t.Fatalf("expected alice thread_count=1, got %d", aliceRec.GetInt("thread_count"))
	}

	threads, _ := app.FindAllRecords("threads")
	if len(threads) != 1 {
		t.Fatalf("expected 1 merged thread despite mixed-case thread_key, got %d", len(threads))
	}
	th := threads[0]
	if th.GetString("gmail_url") != "https://mail.google.com/mail/u/0/#all/FMfcgzQXTest001" {
		t.Fatalf("unexpected gmail_url: %q", th.GetString("gmail_url"))
	}
	if th.GetInt("message_count") != 1 {
		t.Fatalf("expected message_count=1, got %d", th.GetInt("message_count"))
	}

	msgs, _ := app.FindAllRecords("messages")
	if len(msgs) != 1 {
		t.Fatalf("expected 1 deduplicated message, got %d", len(msgs))
	}
	if msgs[0].GetString("source") != "extension" {
		t.Fatalf("expected default source 'extension', got %q", msgs[0].GetString("source"))
	}
	if len(msgs[0].GetString("body")) < 100000 {
		t.Fatalf("expected full clamped body preserved without regression, got len=%d", len(msgs[0].GetString("body")))
	}
}

func TestMirrorMemoryBudget(t *testing.T) {
	app := newTestApp(t)

	messages := make([]IngestMessage, 0, 200)
	for i := 0; i < 200; i++ {
		threadIdx := i / 4
		messages = append(messages, IngestMessage{
			ThreadKey:     fmt.Sprintf("FMfcgzMemThread%03d", threadIdx),
			ThreadSubject: fmt.Sprintf("Memory Budget Thread #%d", threadIdx),
			MessageUID:    fmt.Sprintf("mem_msg_%04d", i),
			SenderEmail:   fmt.Sprintf("sender%02d@example.org", i%20),
			SenderName:    fmt.Sprintf("Sender %02d", i%20),
			Recipients:    FlexibleJSON(`["owner@example.org"]`),
			Body:          fmt.Sprintf("Message #%d payload: %s", i, strings.Repeat("The quick brown fox jumps over the lazy dog. ", 25)),
			SentAt:        fmt.Sprintf("2026-12-28T%02d:%02d:%02dZ", (i/60)%24, i%60, i%60),
		})
	}

	rep, err := mirror.CheckMemoryBudget(140<<20, 120<<20, func() error {
		res, err := IngestBatch(app, IngestBatchRequest{
			Surface:  "all",
			Messages: messages,
		})
		if err != nil {
			return err
		}
		if res.MessagesUpserted != 200 {
			return fmt.Errorf("expected 200 messages upserted, got %d", res.MessagesUpserted)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("CheckMemoryBudget failed (report=%+v): %v", rep, err)
	}

	var count int
	if err := app.DB().NewQuery("SELECT count(*) FROM messages").Row(&count); err != nil || count != 200 {
		t.Fatalf("expected 200 persisted messages, got %d (err=%v)", count, err)
	}
}

func TestTokenEnrichmentQueueAndSyncRequestRoundTrip(t *testing.T) {
	app := newTestApp(t)

	// 1. token.create via DispatchWrite must return BOTH token (secret string) AND meta.
	createdAny, err := DispatchWrite(app, "token.create", map[string]any{"label": "Work Chrome"})
	if err != nil {
		t.Fatalf("token.create failed: %v", err)
	}
	created := createdAny.(map[string]any)
	secret, ok := created["token"].(string)
	if !ok || !strings.HasPrefix(secret, IngestTokenPrefix) {
		t.Fatalf("expected token.create to return secret string in 'token', got %#v", created["token"])
	}
	meta, ok := created["meta"].(IngestTokenMeta)
	if !ok || !meta.Active || meta.Label != "Work Chrome" {
		t.Fatalf("expected token.create to return IngestTokenMeta in 'meta', got %#v", created["meta"])
	}

	// Verify stored hash using mirror.VerifyIngestTokenHash directly.
	tokRec, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil || tokRec == nil {
		t.Fatalf("find ingest_token record: %v", err)
	}
	if !mirror.VerifyIngestTokenHash(secret, tokRec.GetString("token_hash")) {
		t.Fatalf("mirror.VerifyIngestTokenHash failed for created token")
	}
	if mirror.VerifyIngestTokenHash("mail_ing_wrongsecret0000000000000000", tokRec.GetString("token_hash")) {
		t.Fatalf("mirror.VerifyIngestTokenHash accepted wrong token")
	}

	// AuthenticateIngestToken succeeds, then fails after revoke.
	if _, err := AuthenticateIngestToken(app, secret); err != nil {
		t.Fatalf("AuthenticateIngestToken failed: %v", err)
	}

	// 2. Seed a thread with 0 messages (sidebar capture only) containing sensitive subject/email.
	_, err = IngestBatch(app, IngestBatchRequest{
		Surface: "inbox",
		Threads: []IngestThread{
			{
				ThreadKey:     "FMfcgzSecretSubjectThread",
				Subject:       "CONFIDENTIAL Salary Offer",
				Snippet:       "Top secret numbers",
				Participants:  FlexibleText("ceo@secretcorp.example"),
				LastMessageAt: "2026-12-28T07:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("seed thread failed: %v", err)
	}
	thID := mirror.RecordID("threads", mirror.CanonicalKey("gm", "FMfcgzSecretSubjectThread"))

	// 3. Queue a priority sync.request via DispatchWrite.
	syncAny, err := DispatchWrite(app, "sync.request", map[string]any{
		"resource_type": "thread",
		"resource_id":   thID,
	})
	if err != nil {
		t.Fatalf("sync.request failed: %v", err)
	}
	syncRes := syncAny.(SyncRequestResult)
	if !syncRes.OK || syncRes.GmailURL != "https://mail.google.com/mail/u/0/#all/FMfcgzSecretSubjectThread" || syncRes.PendingCount != 1 {
		t.Fatalf("unexpected sync.request result: %+v", syncRes)
	}

	// 4. Verify enrichment-queue returns thread watermarks + pending sync_requests AND contains ZERO PII!
	q, err := BuildEnrichmentQueue(app, 25)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue failed: %v", err)
	}
	if len(q.Watermarks) != 1 || q.Watermarks[0].ThreadKey != "FMfcgzSecretSubjectThread" || !q.Watermarks[0].NeedsDetail {
		t.Fatalf("unexpected watermarks: %+v", q.Watermarks)
	}
	if len(q.PendingSyncRequests) != 1 || q.PendingSyncRequests[0].ID != syncRes.SyncRequest.ID {
		t.Fatalf("unexpected pending_sync_requests: %+v", q.PendingSyncRequests)
	}
	rawQueueJSON, _ := json.Marshal(q)
	for _, pii := range []string{"CONFIDENTIAL", "Salary", "Top secret", "ceo@secretcorp.example"} {
		if strings.Contains(string(rawQueueJSON), pii) {
			t.Fatalf("PII %q leaked in enrichment-queue response: %s", pii, string(rawQueueJSON))
		}
	}

	// 5. Ingesting the thread's messages automatically completes the pending sync_request!
	_, err = IngestBatch(app, IngestBatchRequest{
		Surface: "thread",
		Messages: []IngestMessage{
			{
				ThreadKey:   "FMfcgzSecretSubjectThread",
				MessageUID:  "m_offer_1",
				SenderEmail: "ceo@secretcorp.example",
				SenderName:  "Jane CEO",
				Body:        "Welcome aboard!",
				SentAt:      "2026-12-28T07:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("ingest thread message failed: %v", err)
	}
	pendingAfter, err := ListPendingSyncRequests(app)
	if err != nil {
		t.Fatalf("ListPendingSyncRequests failed: %v", err)
	}
	if len(pendingAfter) != 0 {
		t.Fatalf("expected 0 pending sync_requests after thread ingest, got %+v", pendingAfter)
	}

	// 6. Portable backup must scrub both ingest_tokens and sync_requests.
	liveDB := filepath.Join(app.DataDir(), "data.db")
	zipPath := filepath.Join(t.TempDir(), "mail-backup.zip")
	if err := CreatePortableBackup(context.Background(), zipPath, liveDB, app.DataDir(), t.TempDir(), nil, portablebackup.DefaultMaxBytes); err != nil {
		t.Fatalf("CreatePortableBackup failed: %v", err)
	}
	ext, err := portablebackup.ExtractAndValidate(context.Background(), zipPath, t.TempDir(), portablebackup.ExtractOptions{
		ExpectedApp: "mail",
		MaxBytes:    portablebackup.DefaultMaxBytes,
	})
	if err != nil {
		t.Fatalf("ExtractAndValidate failed: %v", err)
	}
	db, err := sql.Open("sqlite3", ext.DBPath)
	if err != nil {
		t.Fatalf("open backup db: %v", err)
	}
	defer db.Close()
	for _, table := range []string{"ingest_tokens", "sync_requests"} {
		var n int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil {
			t.Fatalf("query %s in backup: %v", table, err)
		}
		if n != 0 {
			t.Fatalf("expected 0 rows in %s inside portable backup, got %d", table, n)
		}
	}

	// 7. Revoke token and verify rejection.
	if _, err := DispatchWrite(app, "token.revoke", map[string]any{"id": meta.ID}); err != nil {
		t.Fatalf("token.revoke failed: %v", err)
	}
	if _, err := AuthenticateIngestToken(app, secret); err == nil {
		t.Fatalf("expected revoked token to be rejected")
	}
}

func TestReadAndWriteOpsParity(t *testing.T) {
	app := newTestApp(t)

	_, err := DispatchWrite(app, "ingest.batch", map[string]any{
		"surface": "thread",
		"threads": []map[string]any{
			{
				"thread_key":      "FMfcgzOps01",
				"subject":         "Launch Checklist",
				"snippet":         "All systems green",
				"participants":    "Ada Lovelace <ada@example.com>",
				"labels":          []string{"Inbox", "Launch"},
				"is_starred":      true,
				"last_message_at": "2026-12-28T06:00:00Z",
			},
		},
		"messages": []map[string]any{
			{
				"thread_key":   "FMfcgzOps01",
				"message_uid":  "m1",
				"sender_email": "ada@example.com",
				"sender_name":  "Ada Lovelace",
				"body":         "All systems green for the rocket launch.",
				"sent_at":      "2026-12-28T06:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("ingest.batch op: %v", err)
	}

	ovAny, err := DispatchRead(app, "overview", nil)
	if err != nil {
		t.Fatalf("overview op: %v", err)
	}
	ov := ovAny.(map[string]any)
	if ov["threads"].(int) != 1 || ov["messages"].(int) != 1 || ov["contacts"].(int) != 1 || ov["starred_threads"].(int) != 1 {
		t.Fatalf("unexpected overview: %+v", ov)
	}
	if recent, ok := ov["recent_threads"].([]map[string]any); !ok || len(recent) != 1 {
		t.Fatalf("expected 1 recent_thread in overview, got %#v", ov["recent_threads"])
	}

	tListAny, err := DispatchRead(app, "thread.list", map[string]any{"query": "Launch", "filter": "starred"})
	if err != nil {
		t.Fatalf("thread.list op: %v", err)
	}
	tList := tListAny.(map[string]any)["threads"].([]map[string]any)
	if len(tList) != 1 {
		t.Fatalf("expected 1 starred thread, got %d", len(tList))
	}
	tArchAny, err := DispatchRead(app, "thread.list", map[string]any{"filter": "archived"})
	if err != nil {
		t.Fatalf("thread.list archived op: %v", err)
	}
	if len(tArchAny.(map[string]any)["threads"].([]map[string]any)) != 0 {
		t.Fatalf("expected 0 archived threads")
	}
	tid := tList[0]["id"].(string)

	if _, err := DispatchWrite(app, "thread.note", map[string]any{"id": tid, "notes": "Reviewed and approved"}); err != nil {
		t.Fatalf("thread.note op: %v", err)
	}
	tGetAny, err := DispatchRead(app, "thread.get", map[string]any{"id": tid})
	if err != nil {
		t.Fatalf("thread.get op: %v", err)
	}
	if tGetAny.(map[string]any)["thread"].(map[string]any)["notes"] != "Reviewed and approved" {
		t.Fatalf("thread note not persisted")
	}

	cListAny, err := DispatchRead(app, "contact.list", map[string]any{"query": "Ada"})
	if err != nil {
		t.Fatalf("contact.list op: %v", err)
	}
	cList := cListAny.(map[string]any)["contacts"].([]map[string]any)
	if len(cList) != 1 {
		t.Fatalf("expected 1 contact, got %d", len(cList))
	}
	cid := cList[0]["id"].(string)

	if _, err := DispatchWrite(app, "contact.note", map[string]any{"id": cid, "notes": "Chief Architect"}); err != nil {
		t.Fatalf("contact.note op: %v", err)
	}
	cGetAny, err := DispatchRead(app, "contact.get", map[string]any{"id": cid})
	if err != nil {
		t.Fatalf("contact.get op: %v", err)
	}
	if cGetAny.(map[string]any)["contact"].(map[string]any)["notes"] != "Chief Architect" {
		t.Fatalf("contact note not persisted")
	}

	sAny, err := DispatchRead(app, "search", map[string]any{"query": "rocket"})
	if err != nil {
		t.Fatalf("search op: %v", err)
	}
	sMsgs := sAny.(map[string]any)["messages"].([]map[string]any)
	if len(sMsgs) != 1 {
		t.Fatalf("expected 1 search hit for 'rocket', got %d", len(sMsgs))
	}
	sResults := sAny.(map[string]any)["results"].([]map[string]any)
	if len(sResults) != 1 || sResults[0]["kind"] != "message" {
		t.Fatalf("expected 1 flattened message search result, got %#v", sResults)
	}

	inboxSyncAny, err := DispatchWrite(app, "sync.request", map[string]any{"resource_type": "inbox"})
	if err != nil {
		t.Fatalf("sync.request inbox op: %v", err)
	}
	inboxSync := inboxSyncAny.(SyncRequestResult)
	if !inboxSync.OK || inboxSync.GmailURL != "https://mail.google.com/mail/u/0/#inbox" {
		t.Fatalf("unexpected inbox sync result: %+v", inboxSync)
	}
}

func TestMessageSenderAvatarResolution(t *testing.T) {
	app := newTestApp(t)
	avatar := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

	_, err := IngestBatch(app, IngestBatchRequest{
		Surface: "thread",
		Contacts: []IngestContact{
			{
				Email:       "Grace@Hopper.DEV",
				DisplayName: "Grace Hopper",
				AvatarData:  avatar,
			},
		},
		Threads: []IngestThread{
			{
				ThreadKey:     "FMfcgzAvatar01",
				Subject:       "Compiler Notes",
				LastMessageAt: "2026-12-28T08:00:00Z",
			},
		},
		Messages: []IngestMessage{
			{
				ThreadKey:   "FMfcgzAvatar01",
				MessageUID:  "msg_av_1",
				SenderEmail: "grace@hopper.dev",
				SenderName:  "Grace Hopper",
				Body:        "Found a moth in relay #70.",
				SentAt:      "2026-12-28T08:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("ingest failed: %v", err)
	}

	thID := mirror.RecordID("threads", mirror.CanonicalKey("gm", "FMfcgzAvatar01"))
	tGetAny, err := DispatchRead(app, "thread.get", map[string]any{"id": thID})
	if err != nil {
		t.Fatalf("thread.get failed: %v", err)
	}
	msgs := tGetAny.(map[string]any)["messages"].([]map[string]any)
	if len(msgs) != 1 {
		t.Fatalf("expected 1 message, got %d", len(msgs))
	}
	if msgs[0]["sender_avatar_data"] != avatar {
		t.Fatalf("expected sender_avatar_data resolved on thread.get message, got %q", msgs[0]["sender_avatar_data"])
	}

	// Verify message.get and message.list also resolve sender_avatar_data.
	msgID := msgs[0]["id"].(string)
	mGetAny, err := DispatchRead(app, "message.get", map[string]any{"id": msgID})
	if err != nil {
		t.Fatalf("message.get failed: %v", err)
	}
	if mGetAny.(map[string]any)["message"].(map[string]any)["sender_avatar_data"] != avatar {
		t.Fatalf("expected sender_avatar_data on message.get")
	}

	mListAny, err := DispatchRead(app, "message.list", map[string]any{"thread_id": thID})
	if err != nil {
		t.Fatalf("message.list failed: %v", err)
	}
	listMsgs := mListAny.(map[string]any)["messages"].([]map[string]any)
	if len(listMsgs) != 1 || listMsgs[0]["sender_avatar_data"] != avatar {
		t.Fatalf("expected sender_avatar_data on message.list")
	}
}

func TestPortableBackupAndInPlaceRestoreRoundTrip(t *testing.T) {
	ctx := context.Background()

	// 1. Seed source app with domain data + sensitive/transient tables that must be scrubbed.
	srcApp := newTestApp(t)
	starred := true
	if _, err := IngestBatch(srcApp, IngestBatchRequest{
		Surface: "thread",
		Contacts: []IngestContact{
			{
				Email:       "source@example.com",
				DisplayName: "Source Sender",
				LastSeenAt:  "2026-12-28T09:00:00Z",
			},
		},
		Threads: []IngestThread{
			{
				ThreadKey:     "FMfcgzSrcThread01",
				Subject:       "Portable Backup Round-Trip",
				Snippet:       "Cross-environment archive check",
				Participants:  FlexibleText("Source Sender <source@example.com>"),
				Labels:        FlexibleJSON(`["Inbox","Important"]`),
				IsStarred:     &starred,
				LastMessageAt: "2026-12-28T09:00:00Z",
			},
		},
		Messages: []IngestMessage{
			{
				ThreadKey:   "FMfcgzSrcThread01",
				MessageUID:  "src_msg_001",
				SenderEmail: "source@example.com",
				SenderName:  "Source Sender",
				Body:        "Hello from Drop archive!",
				SentAt:      "2026-12-28T09:00:00Z",
			},
		},
	}); err != nil {
		t.Fatalf("seed source app: %v", err)
	}
	_, srcSecret, err := CreateIngestToken(srcApp, "Source Token")
	if err != nil {
		t.Fatalf("create source token: %v", err)
	}
	if _, err := CreateSyncRequest(srcApp, map[string]any{"resource_type": "inbox"}); err != nil {
		t.Fatalf("create source sync request: %v", err)
	}
	if _, err := SetMCPRedirectExceptions(srcApp, []string{"https://source.example.com/cb"}); err != nil {
		t.Fatalf("set source mcp redirects: %v", err)
	}

	// 2. Export sanitized portable backup ZIP from source app.
	srcLiveDB := filepath.Join(srcApp.DataDir(), "data.db")
	zipPath := filepath.Join(t.TempDir(), "mail-roundtrip.zip")
	if err := CreatePortableBackup(ctx, zipPath, srcLiveDB, srcApp.DataDir(), t.TempDir(), nil, portablebackup.DefaultMaxBytes); err != nil {
		t.Fatalf("CreatePortableBackup failed: %v", err)
	}

	// 3. Seed destination app with DIFFERENT domain data + destination's own preserved tables.
	dstApp := newTestApp(t)
	if _, err := IngestBatch(dstApp, IngestBatchRequest{
		Surface: "inbox",
		Threads: []IngestThread{
			{
				ThreadKey:     "FMfcgzOldDstThread99",
				Subject:       "Stale Destination Thread",
				Snippet:       "Should be replaced by restore",
				Participants:  FlexibleText("stale@example.org"),
				LastMessageAt: "2026-12-01T00:00:00Z",
			},
		},
	}); err != nil {
		t.Fatalf("seed dst app: %v", err)
	}
	dstTokMeta, dstSecret, err := CreateIngestToken(dstApp, "Destination Live Token")
	if err != nil {
		t.Fatalf("create dst token: %v", err)
	}
	if _, err := CreateSyncRequest(dstApp, map[string]any{"resource_type": "inbox"}); err != nil {
		t.Fatalf("create dst sync request: %v", err)
	}
	if _, err := SetMCPRedirectExceptions(dstApp, []string{"https://dst.example.com/callback"}); err != nil {
		t.Fatalf("set dst mcp redirects: %v", err)
	}

	// 4. Restore source archive into destination app in-place.
	dstLiveDB := filepath.Join(dstApp.DataDir(), "data.db")
	res, err := mirror.RestorePortableBackupInPlace(ctx, mirror.RestoreInPlaceOptions{
		ExpectedApp:      "mail",
		ArchivePath:      zipPath,
		TargetDBPath:     dstLiveDB,
		TargetStorageDir: filepath.Join(dstApp.DataDir(), "storage"),
		TempDir:          t.TempDir(),
		MaxBytes:         maxPortableRestoreBytes,
		PreserveTables:   []string{"ingest_tokens", "sync_requests", "mail_settings"},
	})
	if err != nil {
		t.Fatalf("RestorePortableBackupInPlace failed: %v", err)
	}
	if res.App != "mail" || res.Format != portablebackup.FormatV1 {
		t.Fatalf("unexpected restore metadata: %+v", res)
	}
	if res.Tables["threads"] != 1 || res.Tables["messages"] != 1 || res.Tables["contacts"] != 1 || res.Tables["ingest_runs"] != 1 {
		t.Fatalf("unexpected restored table counts: %+v", res.Tables)
	}
	if res.TotalRows != 4 {
		t.Fatalf("expected 4 total restored domain rows, got %d (tables=%+v)", res.TotalRows, res.Tables)
	}

	// 5. Verify destination domain data now matches source (stale destination thread replaced).
	threads, err := dstApp.FindAllRecords("threads")
	if err != nil || len(threads) != 1 {
		t.Fatalf("expected 1 restored thread, got %d (err=%v)", len(threads), err)
	}
	if threads[0].GetString("subject") != "Portable Backup Round-Trip" {
		t.Fatalf("unexpected restored thread subject: %q", threads[0].GetString("subject"))
	}
	msgs, err := dstApp.FindAllRecords("messages")
	if err != nil || len(msgs) != 1 || msgs[0].GetString("body") != "Hello from Drop archive!" {
		t.Fatalf("unexpected restored messages: count=%d err=%v", len(msgs), err)
	}

	// 6. Verify preserved tables kept destination's active credentials/settings and rejected source token.
	authed, err := AuthenticateIngestToken(dstApp, dstSecret)
	if err != nil || authed.Id != dstTokMeta.ID {
		t.Fatalf("expected destination ingest token to remain valid after restore: err=%v", err)
	}
	if _, err := AuthenticateIngestToken(dstApp, srcSecret); err == nil {
		t.Fatalf("source ingest token must not authenticate on destination")
	}
	pendingSyncs, err := ListPendingSyncRequests(dstApp)
	if err != nil || len(pendingSyncs) != 1 {
		t.Fatalf("expected destination pending sync_request preserved, got %d (err=%v)", len(pendingSyncs), err)
	}
	redirects, err := MCPRedirectExceptions(dstApp)
	if err != nil || len(redirects) != 1 || redirects[0] != "https://dst.example.com/callback" {
		t.Fatalf("expected destination mail_settings preserved, got %v (err=%v)", redirects, err)
	}
}

func TestStreamUploadedBackupZip(t *testing.T) {
	payload := []byte("PK\x03\x04fake-zip-bytes-for-stream-test")

	// 1. Multipart form-data with field "file".
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("file", "backup.zip")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	_, _ = fw.Write(payload)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/mail/portable-restore", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	dst := filepath.Join(t.TempDir(), "mp.zip")
	if err := streamUploadedBackupZip(req, dst, 1024); err != nil {
		t.Fatalf("multipart stream failed: %v", err)
	}
	got, err := os.ReadFile(dst)
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("multipart content mismatch: got %q err=%v", got, err)
	}

	// 2. Raw application/zip body.
	rawReq := httptest.NewRequest(http.MethodPost, "/api/mail/portable-restore", bytes.NewReader(payload))
	rawReq.Header.Set("Content-Type", "application/zip")
	dstRaw := filepath.Join(t.TempDir(), "raw.zip")
	if err := streamUploadedBackupZip(rawReq, dstRaw, 1024); err != nil {
		t.Fatalf("raw stream failed: %v", err)
	}
	gotRaw, err := os.ReadFile(dstRaw)
	if err != nil || !bytes.Equal(gotRaw, payload) {
		t.Fatalf("raw content mismatch: got %q err=%v", gotRaw, err)
	}

	// 3. Oversized payload maps to ErrArchiveTooLarge.
	overReq := httptest.NewRequest(http.MethodPost, "/api/mail/portable-restore", bytes.NewReader(payload))
	overReq.Header.Set("Content-Type", "application/zip")
	if err := streamUploadedBackupZip(overReq, filepath.Join(t.TempDir(), "over.zip"), 8); !errors.Is(err, portablebackup.ErrArchiveTooLarge) {
		t.Fatalf("expected ErrArchiveTooLarge, got %v", err)
	}

	// 4. Empty body maps to ErrInvalidArchive.
	emptyReq := httptest.NewRequest(http.MethodPost, "/api/mail/portable-restore", bytes.NewReader(nil))
	if err := streamUploadedBackupZip(emptyReq, filepath.Join(t.TempDir(), "empty.zip"), 1024); !errors.Is(err, portablebackup.ErrInvalidArchive) {
		t.Fatalf("expected ErrInvalidArchive for empty body, got %v", err)
	}
}
