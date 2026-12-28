package mailruntime

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/buildinfo"
)

// ReadOps returns the authoritative list of read operations handled by DispatchRead.
func ReadOps() []string {
	return []string{
		"workspace.info",
		"overview",
		"stats.overview",
		"thread.list",
		"thread.get",
		"contact.list",
		"contact.get",
		"message.list",
		"message.get",
		"search",
		"search.global",
		"ingest.runs",
		"enrichment.queue",
		"sync.list",
		"token.list",
		"settings.get",
	}
}

// WriteOps returns the authoritative list of write operations handled by DispatchWrite.
func WriteOps() []string {
	return []string{
		"ingest.batch",
		"thread.note",
		"contact.note",
		"sync.request",
		"sync.complete",
		"token.create",
		"token.revoke",
		"settings.mcp_redirects.set",
	}
}

// DispatchRead executes a read-only Mail operation.
func DispatchRead(app core.App, op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	switch strings.TrimSpace(op) {
	case "workspace.info":
		return opWorkspaceInfo(app)
	case "overview", "stats.overview":
		return opOverview(app)
	case "thread.list":
		return opThreadList(app, input)
	case "thread.get":
		return opThreadGet(app, input)
	case "contact.list":
		return opContactList(app, input)
	case "contact.get":
		return opContactGet(app, input)
	case "message.list":
		return opMessageList(app, input)
	case "message.get":
		return opMessageGet(app, input)
	case "search":
		return opSearch(app, input)
	case "search.global":
		return opSearchGlobal(app, input)
	case "ingest.runs":
		return opIngestRuns(app, input)
	case "enrichment.queue":
		limit := clampInt(intInput(input, "limit", 50), 1, 200)
		return BuildEnrichmentQueue(app, limit)
	case "sync.list":
		items, err := ListPendingSyncRequests(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"sync_requests": items, "count": len(items)}, nil
	case "token.list":
		tokens, err := ListIngestTokens(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"tokens": tokens}, nil
	case "settings.get":
		exceptions, err := MCPRedirectExceptions(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"mcp_redirect_exceptions": exceptions}, nil
	default:
		return nil, fmt.Errorf("unknown read op %q", op)
	}
}

// DispatchWrite executes a mutating Mail operation (for owner UI/CLI or MCP agent).
func DispatchWrite(app core.App, op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	switch strings.TrimSpace(op) {
	case "ingest.batch":
		var req IngestBatchRequest
		if err := decodeMap(input, &req); err != nil {
			return nil, fmt.Errorf("invalid ingest.batch input: %w", err)
		}
		return IngestBatch(app, req)
	case "thread.note":
		return opThreadNote(app, input)
	case "contact.note":
		return opContactNote(app, input)
	case "sync.request":
		return CreateSyncRequest(app, input)
	case "sync.complete":
		if err := CompleteSyncRequest(app, strInput(input, "id")); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "token.create":
		meta, secret, err := CreateIngestToken(app, strInput(input, "label"))
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"token":       secret,
			"token_value": secret,
			"meta":        meta,
			"note":        "Store this write-only ingest token now; it will not be shown again.",
		}, nil
	case "token.revoke":
		meta, err := RevokeIngestToken(app, strInput(input, "id"))
		if err != nil {
			return nil, err
		}
		return map[string]any{"meta": meta, "token": meta}, nil
	case "settings.mcp_redirects.set":
		raw, ok := input["exceptions"]
		var list []string
		if ok && raw != nil {
			b, err := json.Marshal(raw)
			if err != nil {
				return nil, errors.New("exceptions must be a list of URLs")
			}
			if err := json.Unmarshal(b, &list); err != nil {
				return nil, errors.New("exceptions must be a list of URLs")
			}
		}
		saved, err := SetMCPRedirectExceptions(app, list)
		if err != nil {
			return nil, err
		}
		return map[string]any{"mcp_redirect_exceptions": saved}, nil
	default:
		return nil, fmt.Errorf("unknown write op %q", op)
	}
}

func opWorkspaceInfo(app core.App) (any, error) {
	stats, err := opOverview(app)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"app":          "pocketcontext-mail",
		"display_name": "PocketContext Mail",
		"version":      buildinfo.Version,
		"commit":       buildinfo.Commit,
		"stats":        stats,
		"read_ops":     ReadOps(),
		"write_ops":    WriteOps(),
		"extension":    ExtensionMetadata(app),
		"portable_backup": map[string]any{
			"format":       "drop-backup/v1",
			"backup_path":  "/api/mail/portable-backup",
			"restore_path": "/api/mail/portable-restore",
			"max_bytes":    maxPortableRestoreBytes,
		},
	}, nil
}

func opOverview(app core.App) (any, error) {
	counts := map[string]int{}
	for _, table := range []string{"contacts", "threads", "messages", "ingest_runs"} {
		var n int
		if err := app.DB().NewQuery("SELECT count(*) FROM " + table).Row(&n); err != nil {
			return nil, err
		}
		counts[table] = n
	}
	var inboxThreads, archivedThreads, starredThreads, activeTokens int
	_ = app.DB().NewQuery("SELECT count(*) FROM threads WHERE COALESCE(is_archived, 0) = 0").Row(&inboxThreads)
	_ = app.DB().NewQuery("SELECT count(*) FROM threads WHERE COALESCE(is_archived, 0) = 1").Row(&archivedThreads)
	_ = app.DB().NewQuery("SELECT count(*) FROM threads WHERE COALESCE(is_starred, 0) = 1").Row(&starredThreads)
	_ = app.DB().NewQuery("SELECT count(*) FROM ingest_tokens WHERE COALESCE(revoked_at, '') = ''").Row(&activeTokens)

	pendingSyncs, _ := ListPendingSyncRequests(app)
	runs, _ := listIngestRuns(app, 10)
	recentThreads := []map[string]any{}
	if tRes, err := opThreadList(app, map[string]any{"limit": 8}); err == nil {
		if list, ok := tRes.(map[string]any)["threads"].([]map[string]any); ok {
			recentThreads = list
		}
	}
	return map[string]any{
		"contacts":         counts["contacts"],
		"threads":          counts["threads"],
		"inbox_threads":    inboxThreads,
		"archived_threads": archivedThreads,
		"starred_threads":  starredThreads,
		"messages":         counts["messages"],
		"ingest_runs":      counts["ingest_runs"],
		"active_tokens":    activeTokens,
		"pending_syncs":    len(pendingSyncs),
		"recent_threads":   recentThreads,
		"recent_runs":      runs,
	}, nil
}

func opThreadList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	label := strings.TrimSpace(strInput(input, "label"))
	filter := strings.TrimSpace(strings.ToLower(strInput(input, "filter")))
	archived := strings.TrimSpace(strings.ToLower(strInput(input, "archived")))
	starred := strings.TrimSpace(strings.ToLower(strInput(input, "starred")))
	switch filter {
	case "inbox":
		if archived == "" {
			archived = "false"
		}
	case "archived":
		if archived == "" {
			archived = "true"
		}
	case "starred":
		if starred == "" {
			starred = "true"
		}
	}
	contactEmail := normalizeEmail(strInput(input, "contact_email"))
	limit := clampInt(intInput(input, "limit", 50), 1, 200)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	whereSQL := []string{}
	sqlParams := dbx.Params{"limit": limit, "offset": offset}
	switch archived {
	case "only", "true", "1":
		whereSQL = append(whereSQL, "COALESCE(is_archived, 0) = 1")
	case "active", "false", "0":
		whereSQL = append(whereSQL, "COALESCE(is_archived, 0) = 0")
	}
	switch starred {
	case "true", "1", "only":
		whereSQL = append(whereSQL, "COALESCE(is_starred, 0) = 1")
	case "false", "0":
		whereSQL = append(whereSQL, "COALESCE(is_starred, 0) = 0")
	}
	if label != "" {
		whereSQL = append(whereSQL, "LOWER(COALESCE(labels_json, '')) LIKE {:lbl}")
		sqlParams["lbl"] = "%" + strings.ToLower(label) + "%"
	}
	if contactEmail != "" {
		whereSQL = append(whereSQL, `(LOWER(COALESCE(participants, '')) LIKE {:cem} OR id IN (SELECT thread_id FROM messages WHERE LOWER(COALESCE(sender_email, '')) = {:cem_exact} OR LOWER(COALESCE(recipients_json, '')) LIKE {:cem}))`)
		sqlParams["cem"] = "%" + contactEmail + "%"
		sqlParams["cem_exact"] = contactEmail
	}
	if query != "" {
		likeQ := "%" + strings.ToLower(query) + "%"
		whereSQL = append(whereSQL, `(LOWER(COALESCE(subject, '')) LIKE {:q} OR LOWER(COALESCE(snippet, '')) LIKE {:q} OR LOWER(COALESCE(participants, '')) LIKE {:q} OR LOWER(COALESCE(labels_json, '')) LIKE {:q} OR LOWER(COALESCE(notes, '')) LIKE {:q})`)
		sqlParams["q"] = likeQ
	}

	sqlStr := "SELECT id FROM threads"
	if len(whereSQL) > 0 {
		sqlStr += " WHERE " + strings.Join(whereSQL, " AND ")
	}
	sqlStr += ` ORDER BY
		CASE WHEN COALESCE(list_order, 0) > 0 THEN 0 ELSE 1 END ASC,
		CASE WHEN COALESCE(list_order, 0) > 0 THEN list_order ELSE 2147483647 END ASC,
		last_message_at DESC,
		last_seen_at DESC,
		updated DESC
		LIMIT {:limit} OFFSET {:offset}`

	var ids []string
	if err := app.DB().NewQuery(sqlStr).Bind(sqlParams).Column(&ids); err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		if r, err := app.FindRecordById("threads", id); err == nil && r != nil {
			items = append(items, serializeThread(r))
		}
	}
	return map[string]any{"threads": items, "count": len(items)}, nil
}

func opThreadGet(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	threadKey := strings.TrimSpace(strInput(input, "thread_key"))

	var rec *core.Record
	var err error
	switch {
	case id != "":
		rec, err = app.FindRecordById("threads", id)
	case threadKey != "":
		nk := mirror.CanonicalKey("gm", threadKey)
		rec, err = app.FindRecordById("threads", mirror.RecordID("threads", nk))
	default:
		return nil, errors.New("thread id or thread_key is required")
	}
	if err != nil || rec == nil {
		return nil, errors.New("thread not found")
	}

	limit := clampInt(intInput(input, "limit", 100), 1, 500)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	msgs, err := app.FindRecordsByFilter("messages", "thread_id = {:tid}", "sent_at,created", limit, offset, dbx.Params{"tid": rec.Id})
	if err != nil {
		return nil, err
	}
	avatarMap := loadContactAvatarMap(app, msgs)
	serialized := make([]map[string]any, 0, len(msgs))
	contactIDs := map[string]bool{}
	for _, m := range msgs {
		em := normalizeEmail(m.GetString("sender_email"))
		serialized = append(serialized, serializeMessage(m, rec.GetString("subject"), avatarMap[em]))
		if em != "" {
			contactIDs[mirror.RecordID("contacts", mirror.CanonicalKey("email", em))] = true
		}
	}
	for _, em := range extractEmailsFromText(rec.GetString("participants")) {
		contactIDs[mirror.RecordID("contacts", mirror.CanonicalKey("email", em))] = true
	}

	contacts := make([]map[string]any, 0, len(contactIDs))
	for cid := range contactIDs {
		if cRec, err := app.FindRecordById("contacts", cid); err == nil && cRec != nil {
			contacts = append(contacts, serializeContact(cRec))
		}
	}

	var total int
	_ = app.DB().NewQuery("SELECT count(*) FROM messages WHERE thread_id = {:tid}").Bind(dbx.Params{"tid": rec.Id}).Row(&total)

	return map[string]any{
		"thread":         serializeThread(rec),
		"messages":       serialized,
		"total_messages": total,
		"contacts":       contacts,
	}, nil
}

func opContactList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	domain := strings.TrimSpace(strings.ToLower(strInput(input, "domain")))
	limit := clampInt(intInput(input, "limit", 50), 1, 200)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	clauses := []string{}
	params := dbx.Params{}
	if domain != "" {
		clauses = append(clauses, "domain = {:dom}")
		params["dom"] = domain
	}
	if query != "" {
		clauses = append(clauses, "(display_name ~ {:q} || email ~ {:q} || domain ~ {:q} || notes ~ {:q})")
		params["q"] = query
	}
	filter := strings.Join(clauses, " && ")
	records, err := app.FindRecordsByFilter("contacts", filter, "-thread_count,-last_seen_at,-updated", limit, offset, params)
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(records))
	for _, r := range records {
		items = append(items, serializeContact(r))
	}
	return map[string]any{"contacts": items, "count": len(items)}, nil
}

func opContactGet(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	email := normalizeEmail(strInput(input, "email"))

	var rec *core.Record
	var err error
	switch {
	case id != "":
		rec, err = app.FindRecordById("contacts", id)
	case email != "":
		nk := mirror.CanonicalKey("email", email)
		rec, err = app.FindRecordById("contacts", mirror.RecordID("contacts", nk))
	default:
		return nil, errors.New("contact id or email is required")
	}
	if err != nil || rec == nil {
		return nil, errors.New("contact not found")
	}

	limit := clampInt(intInput(input, "limit", 50), 1, 200)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)
	em := normalizeEmail(rec.GetString("email"))

	var threadIDs []string
	if em != "" {
		_ = app.DB().NewQuery(`
			SELECT id FROM threads
			WHERE id IN (
				SELECT thread_id FROM messages
				WHERE LOWER(COALESCE(sender_email, '')) = {:em}
				   OR LOWER(COALESCE(recipients_json, '')) LIKE {:like}
			) OR LOWER(COALESCE(participants, '')) LIKE {:like}
			ORDER BY last_message_at DESC, updated DESC
			LIMIT {:limit} OFFSET {:offset}
		`).Bind(dbx.Params{"em": em, "like": "%" + em + "%", "limit": limit, "offset": offset}).Column(&threadIDs)
	}
	threads := make([]map[string]any, 0, len(threadIDs))
	for _, tid := range threadIDs {
		if tRec, err := app.FindRecordById("threads", tid); err == nil && tRec != nil {
			threads = append(threads, serializeThread(tRec))
		}
	}

	var msgs []*core.Record
	if em != "" {
		msgs, err = app.FindRecordsByFilter("messages", "sender_email = {:em}", "-sent_at,-created", limit, offset, dbx.Params{"em": em})
		if err != nil {
			return nil, err
		}
	}
	subjects := loadThreadSubjectMap(app, msgs)
	avatarMap := loadContactAvatarMap(app, msgs)
	serializedMsgs := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		em := normalizeEmail(m.GetString("sender_email"))
		serializedMsgs = append(serializedMsgs, serializeMessage(m, subjects[m.GetString("thread_id")], avatarMap[em]))
	}

	var totalMsgs int
	if em != "" {
		_ = app.DB().NewQuery("SELECT count(*) FROM messages WHERE LOWER(COALESCE(sender_email, '')) = {:em}").Bind(dbx.Params{"em": em}).Row(&totalMsgs)
	}

	return map[string]any{
		"contact":        serializeContact(rec),
		"threads":        threads,
		"messages":       serializedMsgs,
		"total_messages": totalMsgs,
	}, nil
}

func opMessageList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	threadID := strings.TrimSpace(strInput(input, "thread_id"))
	senderEmail := normalizeEmail(strInput(input, "sender_email"))
	limit := clampInt(intInput(input, "limit", 60), 1, 300)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	clauses := []string{}
	params := dbx.Params{}
	if threadID != "" {
		clauses = append(clauses, "thread_id = {:tid}")
		params["tid"] = threadID
	}
	if senderEmail != "" {
		clauses = append(clauses, "sender_email = {:se}")
		params["se"] = senderEmail
	}
	if query != "" {
		clauses = append(clauses, "(body ~ {:q} || sender_name ~ {:q} || sender_email ~ {:q} || quoted_body ~ {:q})")
		params["q"] = query
	}
	filter := strings.Join(clauses, " && ")
	msgs, err := app.FindRecordsByFilter("messages", filter, "-sent_at,-created", limit, offset, params)
	if err != nil {
		return nil, err
	}
	subjects := loadThreadSubjectMap(app, msgs)
	avatarMap := loadContactAvatarMap(app, msgs)
	items := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		em := normalizeEmail(m.GetString("sender_email"))
		items = append(items, serializeMessage(m, subjects[m.GetString("thread_id")], avatarMap[em]))
	}
	return map[string]any{"messages": items, "count": len(items)}, nil
}

func opMessageGet(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("message id is required")
	}
	rec, err := app.FindRecordById("messages", id)
	if err != nil {
		return nil, errors.New("message not found")
	}
	subject := ""
	if tid := rec.GetString("thread_id"); tid != "" {
		if tRec, err := app.FindRecordById("threads", tid); err == nil && tRec != nil {
			subject = tRec.GetString("subject")
		}
	}
	avatarMap := loadContactAvatarMap(app, []*core.Record{rec})
	return map[string]any{"message": serializeMessage(rec, subject, avatarMap[normalizeEmail(rec.GetString("sender_email"))])}, nil
}

func opSearch(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	if query == "" {
		return nil, errors.New("query is required")
	}
	scope := strings.ToLower(strings.TrimSpace(strInput(input, "scope")))
	if scope == "" {
		scope = strings.ToLower(strings.TrimSpace(strInput(input, "index")))
	}
	if scope == "" {
		scope = "all"
	}
	limit := clampInt(intInput(input, "limit", 25), 1, 100)
	offset := clampInt(intInput(input, "offset", 0), 0, 10000)

	result := map[string]any{"query": query, "scope": scope}
	results := make([]map[string]any, 0, limit)
	if scope == "all" || scope == "threads" {
		tRes, err := opThreadList(app, map[string]any{"query": query, "limit": limit, "offset": offset})
		if err != nil {
			return nil, err
		}
		threads := tRes.(map[string]any)["threads"].([]map[string]any)
		result["threads"] = threads
		for _, t := range threads {
			tid, _ := t["id"].(string)
			subj, _ := t["subject"].(string)
			snip, _ := t["snippet"].(string)
			part, _ := t["participants"].(string)
			ts, _ := t["last_message_at"].(string)
			results = append(results, map[string]any{
				"id":          tid,
				"kind":        "thread",
				"thread_id":   tid,
				"subject":     subj,
				"title":       subj,
				"sender_name": part,
				"snippet":     snip,
				"timestamp":   ts,
			})
		}
	}
	if scope == "all" || scope == "messages" {
		mRes, err := opMessageList(app, map[string]any{"query": query, "limit": limit, "offset": offset})
		if err != nil {
			return nil, err
		}
		messages := mRes.(map[string]any)["messages"].([]map[string]any)
		result["messages"] = messages
		for _, m := range messages {
			mid, _ := m["id"].(string)
			tid, _ := m["thread_id"].(string)
			subj, _ := m["thread_subject"].(string)
			sname, _ := m["sender_name"].(string)
			semail, _ := m["sender_email"].(string)
			body, _ := m["body"].(string)
			ts, _ := m["sent_at"].(string)
			results = append(results, map[string]any{
				"id":           mid,
				"kind":         "message",
				"thread_id":    tid,
				"message_id":   mid,
				"subject":      subj,
				"title":        subj,
				"sender_name":  sname,
				"sender_email": semail,
				"snippet":      truncateText(normalizeWhitespace(body), 240),
				"timestamp":    ts,
			})
		}
	}
	if scope == "all" || scope == "contacts" {
		cRes, err := opContactList(app, map[string]any{"query": query, "limit": limit, "offset": offset})
		if err != nil {
			return nil, err
		}
		contacts := cRes.(map[string]any)["contacts"].([]map[string]any)
		result["contacts"] = contacts
		for _, c := range contacts {
			cid, _ := c["id"].(string)
			name, _ := c["display_name"].(string)
			email, _ := c["email"].(string)
			dom, _ := c["domain"].(string)
			notes, _ := c["notes"].(string)
			ts, _ := c["last_seen_at"].(string)
			title := name
			if title == "" {
				title = email
			}
			snip := notes
			if snip == "" {
				snip = dom
			}
			results = append(results, map[string]any{
				"id":           cid,
				"kind":         "contact",
				"contact_id":   cid,
				"title":        title,
				"sender_name":  name,
				"sender_email": email,
				"snippet":      snip,
				"timestamp":    ts,
			})
		}
	}
	result["results"] = results
	return result, nil
}

func opIngestRuns(app core.App, input map[string]any) (any, error) {
	limit := clampInt(intInput(input, "limit", 25), 1, 200)
	runs, err := listIngestRuns(app, limit)
	if err != nil {
		return nil, err
	}
	return map[string]any{"runs": runs, "count": len(runs)}, nil
}

func listIngestRuns(app core.App, limit int) ([]map[string]any, error) {
	recs, err := app.FindRecordsByFilter("ingest_runs", "", "-created", limit, 0)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(recs))
	for _, r := range recs {
		out = append(out, map[string]any{
			"id":             r.Id,
			"source":         r.GetString("source"),
			"surface":        r.GetString("surface"),
			"items_received": r.GetInt("items_received"),
			"items_upserted": r.GetInt("items_upserted"),
			"items_skipped":  r.GetInt("items_skipped"),
			"page_url":       r.GetString("page_url"),
			"created":        r.GetString("created"),
		})
	}
	return out, nil
}

func opThreadNote(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("thread id is required")
	}
	rec, err := app.FindRecordById("threads", id)
	if err != nil {
		return nil, errors.New("thread not found")
	}
	rec.Set("notes", truncateText(strInput(input, "notes"), maxMediumTextLen))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return map[string]any{"thread": serializeThread(rec)}, nil
}

func opContactNote(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("contact id is required")
	}
	rec, err := app.FindRecordById("contacts", id)
	if err != nil {
		return nil, errors.New("contact not found")
	}
	rec.Set("notes", truncateText(strInput(input, "notes"), maxMediumTextLen))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return map[string]any{"contact": serializeContact(rec)}, nil
}

func loadContactAvatarMap(app core.App, msgs []*core.Record) map[string]string {
	avatars := map[string]string{}
	if len(msgs) == 0 {
		return avatars
	}
	emails := make([]string, 0, len(msgs))
	seen := map[string]bool{}
	for _, m := range msgs {
		if m == nil {
			continue
		}
		if em := normalizeEmail(m.GetString("sender_email")); em != "" && !seen[em] {
			seen[em] = true
			emails = append(emails, em)
		}
	}
	if len(emails) == 0 {
		return avatars
	}
	placeholders := make([]string, 0, len(emails))
	params := dbx.Params{}
	for i, em := range emails {
		key := fmt.Sprintf("e%d", i)
		placeholders = append(placeholders, "{:"+key+"}")
		params[key] = em
	}
	var rows []struct {
		Email      string `db:"email"`
		AvatarData string `db:"avatar_data"`
	}
	q := "SELECT LOWER(COALESCE(email, '')) AS email, COALESCE(avatar_data, '') AS avatar_data FROM contacts WHERE LOWER(COALESCE(email, '')) IN (" + strings.Join(placeholders, ",") + ") AND COALESCE(avatar_data, '') != ''"
	if err := app.DB().NewQuery(q).Bind(params).All(&rows); err == nil {
		for _, r := range rows {
			if r.Email != "" && r.AvatarData != "" {
				avatars[r.Email] = r.AvatarData
			}
		}
	}
	return avatars
}

func loadThreadSubjectMap(app core.App, msgs []*core.Record) map[string]string {
	subjects := map[string]string{}
	for _, m := range msgs {
		tid := m.GetString("thread_id")
		if tid == "" {
			continue
		}
		if _, ok := subjects[tid]; ok {
			continue
		}
		if rec, err := app.FindRecordById("threads", tid); err == nil && rec != nil {
			subjects[tid] = rec.GetString("subject")
		}
	}
	return subjects
}

func serializeContact(r *core.Record) map[string]any {
	return map[string]any{
		"id":            r.Id,
		"natural_key":   r.GetString("natural_key"),
		"email":         r.GetString("email"),
		"display_name":  r.GetString("display_name"),
		"domain":        r.GetString("domain"),
		"avatar_data":   r.GetString("avatar_data"),
		"notes":         r.GetString("notes"),
		"thread_count":  r.GetInt("thread_count"),
		"first_seen_at": r.GetString("first_seen_at"),
		"last_seen_at":  r.GetString("last_seen_at"),
		"created":       r.GetString("created"),
		"updated":       r.GetString("updated"),
	}
}

func serializeThread(r *core.Record) map[string]any {
	tk := r.GetString("thread_key")
	gurl := r.GetString("gmail_url")
	if gurl == "" && tk != "" {
		gurl = GmailURLForThread(tk)
	}
	return map[string]any{
		"id":              r.Id,
		"natural_key":     r.GetString("natural_key"),
		"thread_key":      tk,
		"subject":         r.GetString("subject"),
		"snippet":         r.GetString("snippet"),
		"participants":    r.GetString("participants"),
		"labels_json":     r.GetString("labels_json"),
		"is_archived":     r.GetBool("is_archived"),
		"is_starred":      r.GetBool("is_starred"),
		"list_order":      r.GetInt("list_order"),
		"message_count":   r.GetInt("message_count"),
		"last_message_at": r.GetString("last_message_at"),
		"gmail_url":       gurl,
		"notes":           r.GetString("notes"),
		"first_seen_at":   r.GetString("first_seen_at"),
		"last_seen_at":    r.GetString("last_seen_at"),
		"created":         r.GetString("created"),
		"updated":         r.GetString("updated"),
	}
}

func serializeMessage(r *core.Record, threadSubject, senderAvatar string) map[string]any {
	avatar := strings.TrimSpace(senderAvatar)
	if avatar == "" {
		avatar = strings.TrimSpace(r.GetString("sender_avatar_data"))
	}
	return map[string]any{
		"id":                 r.Id,
		"natural_key":        r.GetString("natural_key"),
		"thread_id":          r.GetString("thread_id"),
		"thread_subject":     threadSubject,
		"message_uid":        r.GetString("message_uid"),
		"sender_email":       r.GetString("sender_email"),
		"sender_name":        r.GetString("sender_name"),
		"sender_avatar_data": avatar,
		"recipients_json":    r.GetString("recipients_json"),
		"body":               r.GetString("body"),
		"quoted_body":        r.GetString("quoted_body"),
		"attachments_json":   r.GetString("attachments_json"),
		"sent_at":            r.GetString("sent_at"),
		"is_from_me":         r.GetBool("is_from_me"),
		"source":             r.GetString("source"),
		"first_seen_at":      r.GetString("first_seen_at"),
		"last_seen_at":       r.GetString("last_seen_at"),
		"created":            r.GetString("created"),
		"updated":            r.GetString("updated"),
	}
}

func strInput(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func intInput(m map[string]any, key string, fallback int) int {
	v, ok := m[key]
	if !ok || v == nil {
		return fallback
	}
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	case json.Number:
		if i, err := n.Int64(); err == nil {
			return int(i)
		}
	}
	return fallback
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func decodeMap(src map[string]any, dst any) error {
	b, err := json.Marshal(src)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}
