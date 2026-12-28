package mailruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const (
	maxAvatarDataLen   = 65536
	maxBodyLen         = 131072
	maxQuotedBodyLen   = 32768
	maxAttachmentsLen  = 32768
	maxMediumTextLen   = 16384
	maxShortTextLen    = 2000
	defaultIngestSrc   = "extension"
	gmailThreadBaseURL = "https://mail.google.com/mail/u/0/#all/"
)

// FlexibleText unmarshals either a JSON string or a JSON array of strings/objects
// into a clean comma-separated string (used for thread participants).
type FlexibleText string

func (f *FlexibleText) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*f = ""
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		*f = FlexibleText(s)
		return nil
	}
	var list []string
	if err := json.Unmarshal(data, &list); err == nil {
		cleaned := make([]string, 0, len(list))
		for _, item := range list {
			if t := strings.TrimSpace(item); t != "" {
				cleaned = append(cleaned, t)
			}
		}
		*f = FlexibleText(strings.Join(cleaned, ", "))
		return nil
	}
	var objs []map[string]any
	if err := json.Unmarshal(data, &objs); err == nil {
		cleaned := make([]string, 0, len(objs))
		for _, o := range objs {
			name, _ := o["name"].(string)
			email, _ := o["email"].(string)
			switch {
			case strings.TrimSpace(name) != "" && strings.TrimSpace(email) != "":
				cleaned = append(cleaned, fmt.Sprintf("%s <%s>", strings.TrimSpace(name), strings.TrimSpace(email)))
			case strings.TrimSpace(name) != "":
				cleaned = append(cleaned, strings.TrimSpace(name))
			case strings.TrimSpace(email) != "":
				cleaned = append(cleaned, strings.TrimSpace(email))
			}
		}
		*f = FlexibleText(strings.Join(cleaned, ", "))
		return nil
	}
	*f = FlexibleText(trimmed)
	return nil
}

// FlexibleJSON unmarshals either a pre-serialized JSON string or raw JSON array/object
// into a normalized JSON string.
type FlexibleJSON string

func (f *FlexibleJSON) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*f = ""
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		*f = FlexibleJSON(strings.TrimSpace(s))
		return nil
	}
	*f = FlexibleJSON(trimmed)
	return nil
}

// IngestContact represents one email contact in a passive Gmail capture batch.
type IngestContact struct {
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
	Domain      string `json:"domain"`
	AvatarData  string `json:"avatar_data"`
	LastSeenAt  string `json:"last_seen_at"`
}

// IngestThread represents one Gmail thread row or expanded thread header.
type IngestThread struct {
	ThreadKey     string       `json:"thread_key"`
	Subject       string       `json:"subject"`
	Snippet       string       `json:"snippet"`
	Participants  FlexibleText `json:"participants"`
	Labels        FlexibleJSON `json:"labels"`
	LabelsJSON    FlexibleJSON `json:"labels_json"`
	IsArchived    *bool        `json:"is_archived"`
	IsStarred     *bool        `json:"is_starred"`
	ListOrder     int          `json:"list_order"`
	LastMessageAt string       `json:"last_message_at"`
	GmailURL      string       `json:"gmail_url"`
}

// IngestMessage represents one message inside an expanded Gmail thread.
type IngestMessage struct {
	ThreadKey        string       `json:"thread_key"`
	ThreadSubject    string       `json:"thread_subject"`
	MessageUID       string       `json:"message_uid"`
	SenderEmail      string       `json:"sender_email"`
	SenderName       string       `json:"sender_name"`
	SenderAvatarData string       `json:"sender_avatar_data"`
	Recipients       FlexibleJSON `json:"recipients"`
	RecipientsJSON   FlexibleJSON `json:"recipients_json"`
	Body             string       `json:"body"`
	QuotedBody       string       `json:"quoted_body"`
	Attachments      FlexibleJSON `json:"attachments"`
	AttachmentsJSON  FlexibleJSON `json:"attachments_json"`
	SentAt           string       `json:"sent_at"`
	IsFromMe         bool         `json:"is_from_me"`
	Source           string       `json:"source"`
}

// IngestBatchRequest is the payload posted to POST /api/ingest/batch.
type IngestBatchRequest struct {
	Source          string          `json:"source"`
	Surface         string          `json:"surface"`
	PageURL         string          `json:"page_url"`
	SyncCompletedID string          `json:"sync_completed_id,omitempty"`
	Contacts        []IngestContact `json:"contacts"`
	Threads         []IngestThread  `json:"threads"`
	Messages        []IngestMessage `json:"messages"`
}

// IngestBatchResult summarizes an ingestion batch outcome.
type IngestBatchResult struct {
	OK               bool `json:"ok"`
	ItemsReceived    int  `json:"items_received"`
	ItemsUpserted    int  `json:"items_upserted"`
	ItemsSkipped     int  `json:"items_skipped"`
	ContactsUpserted int  `json:"contacts_upserted"`
	ThreadsUpserted  int  `json:"threads_upserted"`
	MessagesUpserted int  `json:"messages_upserted"`
}

// IngestBatch idempotently merges captured Gmail contacts, threads, and messages
// using case-consistent canonical keys and deterministic record IDs.
func IngestBatch(app core.App, req IngestBatchRequest) (IngestBatchResult, error) {
	now := nowUTC()
	source := normalizeSource(req.Source)
	surface := truncateText(strings.ToLower(strings.TrimSpace(req.Surface)), 64)
	if surface == "" {
		surface = "inbox"
	}
	pageURL := truncateText(strings.TrimSpace(req.PageURL), maxShortTextLen)

	contactsCol, err := app.FindCollectionByNameOrId("contacts")
	if err != nil {
		return IngestBatchResult{}, fmt.Errorf("contacts collection: %w", err)
	}
	threadsCol, err := app.FindCollectionByNameOrId("threads")
	if err != nil {
		return IngestBatchResult{}, fmt.Errorf("threads collection: %w", err)
	}
	messagesCol, err := app.FindCollectionByNameOrId("messages")
	if err != nil {
		return IngestBatchResult{}, fmt.Errorf("messages collection: %w", err)
	}

	res := IngestBatchResult{
		OK:            true,
		ItemsReceived: len(req.Contacts) + len(req.Threads) + len(req.Messages),
	}

	touchedThreadIDs := map[string]bool{}
	touchedThreadKeys := map[string]bool{}
	touchedEmails := map[string]bool{}
	threadByKey := map[string]*core.Record{}

	for _, c := range req.Contacts {
		email := normalizeEmail(c.Email)
		if email == "" {
			res.ItemsSkipped++
			continue
		}
		if _, err := upsertContact(app, contactsCol, email, c.DisplayName, c.Domain, c.AvatarData, c.LastSeenAt, now); err != nil {
			return res, fmt.Errorf("upsert contact %s: %w", email, err)
		}
		touchedEmails[email] = true
		res.ContactsUpserted++
		res.ItemsUpserted++
	}

	for _, t := range req.Threads {
		threadKey := truncateText(strings.TrimSpace(t.ThreadKey), maxShortTextLen)
		if threadKey == "" {
			res.ItemsSkipped++
			continue
		}
		rec, emailsFromThread, err := upsertThread(app, threadsCol, t, threadKey, now)
		if err != nil {
			return res, fmt.Errorf("upsert thread %s: %w", threadKey, err)
		}
		threadByKey[strings.ToLower(threadKey)] = rec
		touchedThreadIDs[rec.Id] = true
		touchedThreadKeys[strings.ToLower(threadKey)] = true
		for _, em := range emailsFromThread {
			if _, err := upsertContact(app, contactsCol, em, "", "", "", t.LastMessageAt, now); err == nil {
				touchedEmails[em] = true
			}
		}
		res.ThreadsUpserted++
		res.ItemsUpserted++
	}

	for _, m := range req.Messages {
		threadKey := truncateText(strings.TrimSpace(m.ThreadKey), maxShortTextLen)
		if threadKey == "" {
			res.ItemsSkipped++
			continue
		}
		lk := strings.ToLower(threadKey)
		threadRec := threadByKey[lk]
		if threadRec == nil {
			var err error
			threadRec, _, err = upsertThread(app, threadsCol, IngestThread{
				ThreadKey:     threadKey,
				Subject:       m.ThreadSubject,
				LastMessageAt: m.SentAt,
			}, threadKey, now)
			if err != nil {
				return res, fmt.Errorf("ensure thread %s: %w", threadKey, err)
			}
			threadByKey[lk] = threadRec
		}
		touchedThreadIDs[threadRec.Id] = true
		touchedThreadKeys[lk] = true

		msgSource := normalizeSource(m.Source)
		if strings.TrimSpace(m.Source) == "" {
			msgSource = source
		}
		senderEmail := normalizeEmail(m.SenderEmail)
		if senderEmail != "" {
			if _, err := upsertContact(app, contactsCol, senderEmail, m.SenderName, "", m.SenderAvatarData, m.SentAt, now); err == nil {
				touchedEmails[senderEmail] = true
			}
		}

		recipRaw := pickFlexibleJSON(m.RecipientsJSON, m.Recipients)
		recipJSON := clampJSONString(recipRaw, maxMediumTextLen)
		for _, em := range extractEmailsFromJSON(recipJSON) {
			if _, err := upsertContact(app, contactsCol, em, "", "", "", m.SentAt, now); err == nil {
				touchedEmails[em] = true
			}
		}

		if _, err := upsertMessage(app, messagesCol, threadRec, threadKey, m, senderEmail, recipJSON, msgSource, now); err != nil {
			return res, fmt.Errorf("upsert message in thread %s: %w", threadKey, err)
		}

		// Update thread summary fields non-destructively when a newer message arrives.
		if updatedThread := advanceThreadFromMessage(threadRec, m, now); updatedThread {
			if err := app.Save(threadRec); err != nil {
				return res, fmt.Errorf("update thread summary %s: %w", threadKey, err)
			}
		}

		res.MessagesUpserted++
		res.ItemsUpserted++
	}

	// Recompute thread.message_count for every touched thread.
	for tid := range touchedThreadIDs {
		var count int
		if err := app.DB().NewQuery("SELECT count(*) FROM messages WHERE thread_id = {:tid}").Bind(dbx.Params{"tid": tid}).Row(&count); err == nil {
			if rec, err := app.FindRecordById("threads", tid); err == nil && rec != nil {
				if rec.GetInt("message_count") != count {
					rec.Set("message_count", count)
					_ = app.Save(rec)
				}
			}
		}
	}

	// Recompute contact.thread_count for every touched contact email.
	for email := range touchedEmails {
		nk := mirror.CanonicalKey("email", email)
		cid := mirror.RecordID("contacts", nk)
		rec, err := app.FindRecordById("contacts", cid)
		if err != nil || rec == nil {
			continue
		}
		count := countThreadsForEmail(app, email)
		if rec.GetInt("thread_count") != count {
			rec.Set("thread_count", count)
			_ = app.Save(rec)
		}
	}

	// Mark matching sync requests completed if any.
	if req.SyncCompletedID != "" {
		_ = CompleteSyncRequest(app, req.SyncCompletedID)
	}
	if len(touchedThreadKeys) > 0 {
		CompleteSyncRequestsForThreadKeys(app, touchedThreadKeys)
	}

	// Log ingest run.
	if runsCol, err := app.FindCollectionByNameOrId("ingest_runs"); err == nil && runsCol != nil {
		runRec := core.NewRecord(runsCol)
		runRec.Set("source", source)
		runRec.Set("surface", surface)
		runRec.Set("items_received", res.ItemsReceived)
		runRec.Set("items_upserted", res.ItemsUpserted)
		runRec.Set("items_skipped", res.ItemsSkipped)
		runRec.Set("page_url", pageURL)
		_ = app.Save(runRec)
	}

	return res, nil
}

func upsertContact(app core.App, col *core.Collection, email, displayName, domain, avatarData, seenAt, now string) (*core.Record, error) {
	nk := mirror.CanonicalKey("email", email)
	id := mirror.RecordID("contacts", nk)

	rec, err := app.FindRecordById("contacts", id)
	if err != nil || rec == nil {
		rec, _ = app.FindFirstRecordByFilter("contacts", "natural_key = {:nk}", dbx.Params{"nk": nk})
	}
	isNew := rec == nil
	if isNew {
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", nk)
		rec.Set("email", truncateText(email, maxShortTextLen))
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
	}

	if rec.GetString("email") == "" {
		rec.Set("email", truncateText(email, maxShortTextLen))
	}

	cleanDomain := strings.ToLower(strings.TrimSpace(domain))
	if cleanDomain == "" {
		if _, dom, ok := strings.Cut(email, "@"); ok {
			cleanDomain = dom
		}
	}
	if cleanDomain != "" && rec.GetString("domain") == "" {
		rec.Set("domain", truncateText(cleanDomain, maxShortTextLen))
	}

	cleanName := truncateText(normalizeWhitespace(displayName), maxShortTextLen)
	if cleanName != "" {
		existingName := strings.TrimSpace(rec.GetString("display_name"))
		// Never regress a real display name to an email-only placeholder or shorter empty value.
		if existingName == "" || (strings.EqualFold(existingName, email) && !strings.EqualFold(cleanName, email)) {
			rec.Set("display_name", cleanName)
		}
	}

	// Safe avatar handling: only persist valid data URIs within TextField.Max (65536).
	// Oversized avatars (e.g., 90 KiB) are skipped without failing the upsert or corrupting base64.
	if safeAvatar := sanitizeAvatarData(avatarData); safeAvatar != "" {
		rec.Set("avatar_data", safeAvatar)
	}

	effectiveSeen := strings.TrimSpace(seenAt)
	if effectiveSeen == "" {
		effectiveSeen = now
	}
	if newerTimestamp(effectiveSeen, rec.GetString("last_seen_at")) {
		rec.Set("last_seen_at", truncateText(effectiveSeen, 64))
	}

	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return rec, nil
}

func upsertThread(app core.App, col *core.Collection, in IngestThread, threadKey, now string) (*core.Record, []string, error) {
	nk := mirror.CanonicalKey("gm", threadKey)
	id := mirror.RecordID("threads", nk)

	rec, err := app.FindRecordById("threads", id)
	if err != nil || rec == nil {
		rec, _ = app.FindFirstRecordByFilter("threads", "natural_key = {:nk}", dbx.Params{"nk": nk})
	}
	isNew := rec == nil
	if isNew {
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", nk)
		rec.Set("thread_key", threadKey)
		rec.Set("gmail_url", GmailURLForThread(threadKey))
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
	}

	if rec.GetString("thread_key") == "" {
		rec.Set("thread_key", threadKey)
	}
	gmailURL := strings.TrimSpace(in.GmailURL)
	if gmailURL == "" {
		gmailURL = GmailURLForThread(rec.GetString("thread_key"))
	}
	if gmailURL != "" && rec.GetString("gmail_url") == "" {
		rec.Set("gmail_url", truncateText(gmailURL, maxShortTextLen))
	}

	if subj := truncateText(normalizeWhitespace(in.Subject), maxMediumTextLen); subj != "" {
		if existing := strings.TrimSpace(rec.GetString("subject")); existing == "" || len(subj) > len(existing) {
			rec.Set("subject", subj)
		}
	}

	incomingAt := truncateText(strings.TrimSpace(in.LastMessageAt), 64)
	existingAt := strings.TrimSpace(rec.GetString("last_message_at"))
	isNewer := incomingAt != "" && newerTimestamp(incomingAt, existingAt)
	if isNewer {
		rec.Set("last_message_at", incomingAt)
	}

	if snip := truncateText(normalizeWhitespace(in.Snippet), maxMediumTextLen); snip != "" {
		if strings.TrimSpace(rec.GetString("snippet")) == "" || isNewer || existingAt == "" {
			rec.Set("snippet", snip)
		}
	}

	participantsStr := truncateText(normalizeWhitespace(string(in.Participants)), maxMediumTextLen)
	if participantsStr != "" {
		if existing := strings.TrimSpace(rec.GetString("participants")); existing == "" || len(participantsStr) >= len(existing) {
			rec.Set("participants", participantsStr)
		}
	}

	labelsRaw := pickFlexibleJSON(in.LabelsJSON, in.Labels)
	if mergedLabels := mergeLabelsJSON(rec.GetString("labels_json"), labelsRaw); mergedLabels != "" {
		rec.Set("labels_json", mergedLabels)
	}

	if in.IsArchived != nil {
		rec.Set("is_archived", *in.IsArchived)
	}
	if in.IsStarred != nil {
		rec.Set("is_starred", *in.IsStarred)
	}
	if in.ListOrder > 0 {
		rec.Set("list_order", in.ListOrder)
	}

	rec.Set("last_seen_at", now)

	if err := app.Save(rec); err != nil {
		return nil, nil, err
	}

	emails := extractEmailsFromText(participantsStr)
	return rec, emails, nil
}

func upsertMessage(
	app core.App,
	col *core.Collection,
	threadRec *core.Record,
	threadKey string,
	in IngestMessage,
	senderEmail, recipJSON, source, now string,
) (*core.Record, error) {
	uid := truncateText(strings.TrimSpace(in.MessageUID), maxShortTextLen)
	if uid == "" {
		sum := sha256.Sum256([]byte(strings.ToLower(threadKey) + "\x00" + senderEmail + "\x00" + strings.TrimSpace(in.SentAt) + "\x00" + truncateText(in.Body, 512)))
		uid = "h_" + hex.EncodeToString(sum[:])[:16]
	}
	nk := mirror.CanonicalKey("gm_msg", threadKey+":"+uid)
	id := mirror.RecordID("messages", nk)

	rec, err := app.FindRecordById("messages", id)
	if err != nil || rec == nil {
		rec, _ = app.FindFirstRecordByFilter("messages", "natural_key = {:nk}", dbx.Params{"nk": nk})
	}
	isNew := rec == nil
	if isNew {
		rec = core.NewRecord(col)
		rec.Id = id
		rec.Set("natural_key", nk)
		rec.Set("thread_id", threadRec.Id)
		rec.Set("message_uid", uid)
		rec.Set("source", source)
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
	}

	if rec.GetString("thread_id") == "" {
		rec.Set("thread_id", threadRec.Id)
	}
	if rec.GetString("message_uid") == "" {
		rec.Set("message_uid", uid)
	}
	if senderEmail != "" && rec.GetString("sender_email") == "" {
		rec.Set("sender_email", truncateText(senderEmail, maxShortTextLen))
	}
	if sname := truncateText(normalizeWhitespace(in.SenderName), maxShortTextLen); sname != "" {
		if existing := strings.TrimSpace(rec.GetString("sender_name")); existing == "" || (strings.EqualFold(existing, senderEmail) && !strings.EqualFold(sname, senderEmail)) {
			rec.Set("sender_name", sname)
		}
	}
	if recipJSON != "" {
		if existing := strings.TrimSpace(rec.GetString("recipients_json")); existing == "" || len(recipJSON) > len(existing) {
			rec.Set("recipients_json", recipJSON)
		}
	}

	body := truncateText(strings.TrimSpace(in.Body), maxBodyLen)
	if body != "" {
		if existing := rec.GetString("body"); existing == "" || len(body) > len(existing) {
			rec.Set("body", body)
		}
	}
	quoted := truncateText(strings.TrimSpace(in.QuotedBody), maxQuotedBodyLen)
	if quoted != "" {
		if existing := rec.GetString("quoted_body"); existing == "" || len(quoted) > len(existing) {
			rec.Set("quoted_body", quoted)
		}
	}

	attRaw := pickFlexibleJSON(in.AttachmentsJSON, in.Attachments)
	if attJSON := clampJSONString(attRaw, maxAttachmentsLen); attJSON != "" {
		if existing := strings.TrimSpace(rec.GetString("attachments_json")); existing == "" || len(attJSON) > len(existing) {
			rec.Set("attachments_json", attJSON)
		}
	}

	if sentAt := truncateText(strings.TrimSpace(in.SentAt), 64); sentAt != "" {
		if existing := strings.TrimSpace(rec.GetString("sent_at")); existing == "" || len(sentAt) > len(existing) {
			rec.Set("sent_at", sentAt)
		}
	}
	if in.IsFromMe {
		rec.Set("is_from_me", true)
	}
	if rec.GetString("source") == "" {
		rec.Set("source", source)
	}
	rec.Set("last_seen_at", now)

	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return rec, nil
}

func advanceThreadFromMessage(threadRec *core.Record, m IngestMessage, now string) bool {
	changed := false
	if subj := truncateText(normalizeWhitespace(m.ThreadSubject), maxMediumTextLen); subj != "" && strings.TrimSpace(threadRec.GetString("subject")) == "" {
		threadRec.Set("subject", subj)
		changed = true
	}
	sentAt := truncateText(strings.TrimSpace(m.SentAt), 64)
	isNewer := sentAt != "" && newerTimestamp(sentAt, threadRec.GetString("last_message_at"))
	if isNewer {
		threadRec.Set("last_message_at", sentAt)
		changed = true
	}
	if body := normalizeWhitespace(m.Body); body != "" {
		if strings.TrimSpace(threadRec.GetString("snippet")) == "" || isNewer {
			threadRec.Set("snippet", truncateText(body, 280))
			changed = true
		}
	}
	if changed {
		threadRec.Set("last_seen_at", now)
	}
	return changed
}

func countThreadsForEmail(app core.App, email string) int {
	low := strings.ToLower(strings.TrimSpace(email))
	if low == "" {
		return 0
	}
	like := "%" + low + "%"
	var count int
	err := app.DB().NewQuery(`
		SELECT COUNT(DISTINCT id) FROM (
			SELECT thread_id AS id FROM messages
			WHERE LOWER(COALESCE(sender_email, '')) = {:em}
			   OR LOWER(COALESCE(recipients_json, '')) LIKE {:like}
			UNION
			SELECT id FROM threads
			WHERE LOWER(COALESCE(participants, '')) LIKE {:like}
		)
	`).Bind(dbx.Params{"em": low, "like": like}).Row(&count)
	if err != nil {
		return 0
	}
	return count
}

// GmailURLForThread constructs the canonical Gmail Web URL for a thread key.
func GmailURLForThread(threadKey string) string {
	k := strings.TrimSpace(threadKey)
	if k == "" {
		return "https://mail.google.com/mail/u/0/#inbox"
	}
	return gmailThreadBaseURL + k
}

func normalizeSource(raw string) string {
	s := truncateText(strings.ToLower(strings.TrimSpace(raw)), 64)
	if s == "" {
		return defaultIngestSrc
	}
	return s
}

func normalizeEmail(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if addr, err := mail.ParseAddress(s); err == nil && addr != nil && strings.Contains(addr.Address, "@") {
		s = addr.Address
	}
	s = strings.ToLower(strings.TrimSpace(strings.Trim(s, "<>\"'")))
	if !strings.Contains(s, "@") || strings.ContainsAny(s, " \t\r\n") {
		return ""
	}
	return s
}

func sanitizeAvatarData(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(s), "data:image/") {
		return ""
	}
	// Never exceed PocketBase TextField.Max (65536) and never store corrupted truncated base64.
	if len(s) > maxAvatarDataLen || utf8.RuneCountInString(s) > maxAvatarDataLen {
		return ""
	}
	return s
}

func pickFlexibleJSON(primary, fallback FlexibleJSON) string {
	if s := strings.TrimSpace(string(primary)); s != "" {
		return s
	}
	return strings.TrimSpace(string(fallback))
}

func clampJSONString(raw string, maxLen int) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if len(s) <= maxLen && utf8.RuneCountInString(s) <= maxLen {
		return s
	}
	// Attempt to shrink a JSON array cleanly while preserving valid JSON.
	var arr []json.RawMessage
	if err := json.Unmarshal([]byte(s), &arr); err == nil {
		kept := make([]json.RawMessage, 0, len(arr))
		total := 2 // "[]"
		for _, el := range arr {
			add := len(el)
			if len(kept) > 0 {
				add++ // comma
			}
			if total+add > maxLen {
				break
			}
			kept = append(kept, el)
			total += add
		}
		if b, err := json.Marshal(kept); err == nil && len(b) <= maxLen {
			return string(b)
		}
	}
	return "[]"
}

func mergeLabelsJSON(existing, incoming string) string {
	parseLabels := func(raw string) []string {
		s := strings.TrimSpace(raw)
		if s == "" {
			return nil
		}
		var list []string
		if err := json.Unmarshal([]byte(s), &list); err == nil {
			return list
		}
		return nil
	}
	inc := parseLabels(incoming)
	if len(inc) == 0 {
		return ""
	}
	seen := map[string]bool{}
	merged := make([]string, 0, len(inc)+4)
	for _, lbl := range append(parseLabels(existing), inc...) {
		clean := strings.TrimSpace(lbl)
		if clean == "" {
			continue
		}
		low := strings.ToLower(clean)
		if !seen[low] {
			seen[low] = true
			merged = append(merged, clean)
		}
	}
	b, err := json.Marshal(merged)
	if err != nil {
		return ""
	}
	return clampJSONString(string(b), maxMediumTextLen)
}

func extractEmailsFromText(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	if addrs, err := mail.ParseAddressList(raw); err == nil {
		for _, a := range addrs {
			if em := normalizeEmail(a.Address); em != "" && !seen[em] {
				seen[em] = true
				out = append(out, em)
			}
		}
		return out
	}
	for _, token := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\t' || r == '\n' || r == '<' || r == '>'
	}) {
		if em := normalizeEmail(token); em != "" && !seen[em] {
			seen[em] = true
			out = append(out, em)
		}
	}
	return out
}

func extractEmailsFromJSON(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	add := func(candidate string) {
		if em := normalizeEmail(candidate); em != "" && !seen[em] {
			seen[em] = true
			out = append(out, em)
		}
	}
	var strs []string
	if err := json.Unmarshal([]byte(s), &strs); err == nil {
		for _, item := range strs {
			add(item)
		}
		return out
	}
	var objs []map[string]any
	if err := json.Unmarshal([]byte(s), &objs); err == nil {
		for _, o := range objs {
			if em, ok := o["email"].(string); ok {
				add(em)
			}
		}
		return out
	}
	return extractEmailsFromText(s)
}

func newerTimestamp(incoming, existing string) bool {
	inc := strings.TrimSpace(incoming)
	ex := strings.TrimSpace(existing)
	if inc == "" {
		return false
	}
	if ex == "" {
		return true
	}
	tInc, errInc := parseTimestamp(inc)
	tEx, errEx := parseTimestamp(ex)
	if errInc == nil && errEx == nil {
		return tInc.After(tEx)
	}
	return inc > ex
}

func parseTimestamp(raw string) (time.Time, error) {
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05.999Z", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("unparsed time %q", raw)
}

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func normalizeWhitespace(s string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func truncateText(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if maxRunes <= 0 || s == "" {
		return ""
	}
	if len(s) <= maxRunes {
		return s
	}
	count := 0
	for i := range s {
		if count == maxRunes {
			return s[:i]
		}
		count++
	}
	return s
}
