package mailruntime

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func seedGlobalSearchFixture(t *testing.T) (core.App, map[string]string) {
	t.Helper()
	app := newTestApp(t)
	now := time.Now().UTC()
	tsRecent := now.Add(-2 * 24 * time.Hour).Format(time.RFC3339)  // within 7d
	tsMonth := now.Add(-15 * 24 * time.Hour).Format(time.RFC3339)  // within 30d
	tsOld := now.Add(-200 * 24 * time.Hour).Format(time.RFC3339)   // within 365d
	tsAncient := now.Add(-500 * 24 * time.Hour).Format(time.RFC3339)

	isTrue := true
	isFalse := false
	sampleAvatar := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

	_, err := IngestBatch(app, IngestBatchRequest{
		Surface: "thread",
		Contacts: []IngestContact{
			{
				Email:       "alice@acme.io",
				DisplayName: "Alice Quantum",
				AvatarData:  sampleAvatar,
				LastSeenAt:  tsRecent,
			},
			{
				Email:       "bob@startup.dev",
				DisplayName: "Bob Builder",
				LastSeenAt:  tsMonth,
			},
			{
				Email:       "me@personal.org",
				DisplayName: "Alberto Owner",
				LastSeenAt:  tsRecent,
			},
		},
		Threads: []IngestThread{
			{
				ThreadKey:     "FMfcgzSearch01",
				Subject:       "Q4 Quantum Roadmap",
				Snippet:       "Let us ship the quantum roadmap by Friday",
				Participants:  FlexibleText("Alice Quantum <alice@acme.io>, Alberto Owner <me@personal.org>"),
				Labels:        FlexibleJSON(`["Inbox","Work","Priority"]`),
				IsStarred:     &isTrue,
				IsArchived:    &isFalse,
				LastMessageAt: tsRecent,
			},
			{
				ThreadKey:     "FMfcgzSearch02",
				Subject:       "Invoice for Cloud Hosting",
				Snippet:       "Attached is the PDF receipt for cloud hosting",
				Participants:  FlexibleText("Bob Builder <bob@startup.dev>"),
				Labels:        FlexibleJSON(`["Finance","Receipts"]`),
				IsStarred:     &isFalse,
				IsArchived:    &isTrue,
				LastMessageAt: tsMonth,
			},
			{
				ThreadKey:     "FMfcgzSearch03",
				Subject:       "Old Legacy Migration",
				Snippet:       "Archived legacy server checklist",
				Participants:  FlexibleText("Bob Builder <bob@startup.dev>"),
				Labels:        FlexibleJSON(`["Work"]`),
				IsStarred:     &isFalse,
				IsArchived:    &isTrue,
				LastMessageAt: tsAncient,
			},
		},
		Messages: []IngestMessage{
			{
				ThreadKey:   "FMfcgzSearch01",
				MessageUID:  "msg_q4_1",
				SenderEmail: "alice@acme.io",
				SenderName:  "Alice Quantum",
				Recipients:  FlexibleJSON(`[{"name":"Alberto Owner","email":"me@personal.org"}]`),
				Body:        "Here is the exact quarterly review for the quantum roadmap. Please check the attached deck.",
				Attachments: FlexibleJSON(`[{"name":"quantum-deck.pdf","size":"2.4 MB"}]`),
				SentAt:      tsRecent,
				IsFromMe:    false,
			},
			{
				ThreadKey:   "FMfcgzSearch01",
				MessageUID:  "msg_q4_2",
				SenderEmail: "me@personal.org",
				SenderName:  "Alberto Owner",
				Recipients:  FlexibleJSON(`[{"name":"Alice Quantum","email":"alice@acme.io"}]`),
				Body:        "Looks great Alice! Approved the quantum roadmap budget.",
				SentAt:      now.Add(-1 * 24 * time.Hour).Format(time.RFC3339),
				IsFromMe:    true,
			},
			{
				ThreadKey:   "FMfcgzSearch02",
				MessageUID:  "msg_inv_1",
				SenderEmail: "bob@startup.dev",
				SenderName:  "Bob Builder",
				Recipients:  FlexibleJSON(`["me@personal.org"]`),
				Body:        "Please find attached your monthly cloud invoice and spam disclaimer.",
				Attachments: FlexibleJSON(`[{"name":"invoice-2026.pdf","size":"120 KB"}]`),
				SentAt:      tsMonth,
				IsFromMe:    false,
			},
			{
				ThreadKey:   "FMfcgzSearch03",
				MessageUID:  "msg_old_1",
				SenderEmail: "bob@startup.dev",
				SenderName:  "Bob Builder",
				Body:        "Legacy migration from last year completed.",
				SentAt:      tsOld,
				IsFromMe:    false,
			},
		},
	})
	if err != nil {
		t.Fatalf("seed ingest failed: %v", err)
	}

	// Add notes to thread 1 and contact alice.
	tListAny, err := DispatchRead(app, "thread.list", map[string]any{"query": "Quantum"})
	if err != nil {
		t.Fatalf("thread.list: %v", err)
	}
	t1ID := tListAny.(map[string]any)["threads"].([]map[string]any)[0]["id"].(string)
	if _, err := DispatchWrite(app, "thread.note", map[string]any{"id": t1ID, "notes": "Key strategic memo for board"}); err != nil {
		t.Fatalf("thread.note: %v", err)
	}

	cListAny, err := DispatchRead(app, "contact.list", map[string]any{"query": "Alice"})
	if err != nil {
		t.Fatalf("contact.list: %v", err)
	}
	cAliceID := cListAny.(map[string]any)["contacts"].([]map[string]any)[0]["id"].(string)
	if _, err := DispatchWrite(app, "contact.note", map[string]any{"id": cAliceID, "notes": "VP Engineering quantum lead"}); err != nil {
		t.Fatalf("contact.note: %v", err)
	}

	return app, map[string]string{
		"thread1": t1ID,
		"alice":   cAliceID,
	}
}

func TestGlobalSearchMultiEntityAndJSONSchema(t *testing.T) {
	app, _ := seedGlobalSearchFixture(t)

	resAny, err := DispatchRead(app, "search.global", map[string]any{
		"query": "quantum",
	})
	if err != nil {
		t.Fatalf("search.global failed: %v", err)
	}
	resp, ok := resAny.(GlobalSearchResponse)
	if !ok {
		t.Fatalf("expected GlobalSearchResponse, got %T", resAny)
	}
	if resp.Total < 4 {
		t.Fatalf("expected at least 4 hits (1 thread + 2 messages + 1 contact), got %d", resp.Total)
	}
	if len(resp.HighlightTerms) != 1 || resp.HighlightTerms[0] != "quantum" {
		t.Fatalf("unexpected highlight_terms: %+v", resp.HighlightTerms)
	}

	// Verify facets structure.
	if len(resp.Facets.Types) != 3 {
		t.Fatalf("expected 3 type facets, got %d", len(resp.Facets.Types))
	}
	typeMap := map[string]int{}
	for _, b := range resp.Facets.Types {
		typeMap[b.Value] = b.Count
	}
	if typeMap["thread"] != 1 || typeMap["message"] != 2 || typeMap["contact"] != 1 {
		t.Fatalf("unexpected type facet counts: %+v", typeMap)
	}
	if len(resp.Facets.Dates) != 4 {
		t.Fatalf("expected 4 date facets, got %d", len(resp.Facets.Dates))
	}
	if len(resp.Facets.Labels) == 0 {
		t.Fatalf("expected non-empty label facets")
	}
	if resp.Facets.Attributes.Starred < 1 || resp.Facets.Attributes.WithAttachments < 1 || resp.Facets.Attributes.WithNotes < 1 || resp.Facets.Attributes.FromMe < 1 {
		t.Fatalf("unexpected attribute facets: %+v", resp.Facets.Attributes)
	}

	// Verify exact JSON keys on every entity type hit.
	rawJSON, err := json.Marshal(resp)
	if err != nil {
		t.Fatalf("marshal response: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(rawJSON, &decoded); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	hits := decoded["hits"].([]any)
	seenTypes := map[string]bool{}
	for _, rawHit := range hits {
		h := rawHit.(map[string]any)
		typ := h["type"].(string)
		seenTypes[typ] = true
		switch typ {
		case "message":
			for _, k := range []string{"id", "thread_id", "subject", "sender_name", "sender_email", "snippet", "timestamp", "matched_fields", "has_attachments", "is_from_me"} {
				if _, ok := h[k]; !ok {
					t.Fatalf("message hit missing required key %q: %+v", k, h)
				}
			}
		case "thread":
			for _, k := range []string{"id", "subject", "participants", "labels", "snippet", "timestamp", "is_starred", "is_archived", "has_note", "message_count"} {
				if _, ok := h[k]; !ok {
					t.Fatalf("thread hit missing required key %q: %+v", k, h)
				}
			}
		case "contact":
			for _, k := range []string{"id", "display_name", "email", "domain", "avatar_data", "snippet", "timestamp", "has_note", "thread_count"} {
				if _, ok := h[k]; !ok {
					t.Fatalf("contact hit missing required key %q: %+v", k, h)
				}
			}
			if !strings.HasPrefix(h["avatar_data"].(string), "data:image/png;base64,") {
				t.Fatalf("expected contact avatar_data preserved, got %q", h["avatar_data"])
			}
		}
	}
	if !seenTypes["thread"] || !seenTypes["message"] || !seenTypes["contact"] {
		t.Fatalf("expected all 3 entity types in hits, got %+v", seenTypes)
	}
}

func TestGlobalSearchOperatorsFiltersAndPagination(t *testing.T) {
	app := newTestApp(t)
	now := time.Now().UTC()
	tsRecent := now.Add(-2 * 24 * time.Hour).Format(time.RFC3339)
	tsMonth := now.Add(-20 * 24 * time.Hour).Format(time.RFC3339)
	tsAncient := now.Add(-400 * 24 * time.Hour).Format(time.RFC3339)
	isTrue := true
	isFalse := false

	_, err := IngestBatch(app, IngestBatchRequest{
		Surface: "thread",
		Threads: []IngestThread{
			{
				ThreadKey:     "op_t1",
				Subject:       "Budget Approval Needed",
				Snippet:       "Exact phrase budget approval for Q4",
				Participants:  FlexibleText("Alice <alice@corp.com>, Me <me@corp.com>"),
				Labels:        FlexibleJSON(`["Inbox","Finance"]`),
				IsStarred:     &isTrue,
				IsArchived:    &isFalse,
				LastMessageAt: tsRecent,
			},
			{
				ThreadKey:     "op_t2",
				Subject:       "Budget Spam Newsletter",
				Snippet:       "Promotional spam budget offer",
				Participants:  FlexibleText("Promo <promo@spam.io>"),
				Labels:        FlexibleJSON(`["Promotions"]`),
				IsStarred:     &isFalse,
				IsArchived:    &isTrue,
				LastMessageAt: tsMonth,
			},
			{
				ThreadKey:     "op_t3",
				Subject:       "Old Budget 2024",
				Snippet:       "Very old budget archive",
				Participants:  FlexibleText("Alice <alice@corp.com>"),
				Labels:        FlexibleJSON(`["Finance"]`),
				IsStarred:     &isFalse,
				IsArchived:    &isTrue,
				LastMessageAt: tsAncient,
			},
		},
		Messages: []IngestMessage{
			{
				ThreadKey:   "op_t1",
				MessageUID:  "op_m1",
				SenderEmail: "alice@corp.com",
				SenderName:  "Alice",
				Body:        "Please review the exact phrase budget approval attached.",
				Attachments: FlexibleJSON(`[{"name":"budget.xlsx"}]`),
				SentAt:      tsRecent,
				IsFromMe:    false,
			},
			{
				ThreadKey:   "op_t1",
				MessageUID:  "op_m2",
				SenderEmail: "me@corp.com",
				SenderName:  "Me",
				Body:        "Budget approval looks solid, sending now.",
				SentAt:      now.Add(-1 * 24 * time.Hour).Format(time.RFC3339),
				IsFromMe:    true,
			},
			{
				ThreadKey:   "op_t2",
				MessageUID:  "op_m3",
				SenderEmail: "promo@spam.io",
				SenderName:  "Promo",
				Body:        "Budget spam newsletter deal!",
				SentAt:      tsMonth,
				IsFromMe:    false,
			},
		},
	})
	if err != nil {
		t.Fatalf("ingest failed: %v", err)
	}

	// 1. Quoted phrase + exclusion (-spam)
	r1Any, err := DispatchRead(app, "search.global", map[string]any{
		"query": `"budget approval" -spam`,
	})
	if err != nil {
		t.Fatalf("phrase/exclude query failed: %v", err)
	}
	r1 := r1Any.(GlobalSearchResponse)
	if r1.Total == 0 {
		t.Fatalf("expected hits for quoted phrase")
	}
	for _, h := range r1.Hits {
		if strings.Contains(strings.ToLower(h.Snippet), "spam") {
			t.Fatalf("excluded term 'spam' appeared in hit: %+v", h)
		}
	}

	// 2. Operators: from:alice has:attachment type:message
	r2Any, err := DispatchRead(app, "search.global", map[string]any{
		"query": "from:alice has:attachment type:message",
	})
	if err != nil {
		t.Fatalf("operator query failed: %v", err)
	}
	r2 := r2Any.(GlobalSearchResponse)
	if r2.Total != 1 || r2.Hits[0].Type != "message" || !*r2.Hits[0].HasAttachments {
		t.Fatalf("expected 1 message hit from alice with attachment, got %+v", r2.Hits)
	}

	// 3. Operator: is:mine
	r3Any, err := DispatchRead(app, "search.global", map[string]any{
		"query": "is:mine type:message",
	})
	if err != nil {
		t.Fatalf("is:mine query failed: %v", err)
	}
	r3 := r3Any.(GlobalSearchResponse)
	if r3.Total != 1 || !*r3.Hits[0].IsFromMe {
		t.Fatalf("expected 1 from_me message hit, got %+v", r3.Hits)
	}

	// 4. Operator: label:Finance + date=7d
	r4Any, err := DispatchRead(app, "search.global", map[string]any{
		"query": "label:Finance",
		"types": []string{"thread"},
		"date":  "7d",
	})
	if err != nil {
		t.Fatalf("label + date query failed: %v", err)
	}
	r4 := r4Any.(GlobalSearchResponse)
	if r4.Total != 1 || *r4.Hits[0].Subject != "Budget Approval Needed" {
		t.Fatalf("expected 1 recent Finance thread, got %+v", r4.Hits)
	}

	// 5. Explicit archived + sort=newest + pagination (limit=1, offset=0/1)
	r5aAny, err := DispatchRead(app, "search.global", map[string]any{
		"types":    []string{"thread"},
		"archived": true,
		"sort":     "newest",
		"limit":    1,
		"offset":   0,
	})
	if err != nil {
		t.Fatalf("paginated query failed: %v", err)
	}
	r5a := r5aAny.(GlobalSearchResponse)
	if r5a.Total != 2 || len(r5a.Hits) != 1 || !r5a.HasMore {
		t.Fatalf("expected total=2, len=1, has_more=true, got total=%d len=%d has_more=%v", r5a.Total, len(r5a.Hits), r5a.HasMore)
	}
	if *r5a.Hits[0].Subject != "Budget Spam Newsletter" {
		t.Fatalf("expected newest archived thread first, got %q", *r5a.Hits[0].Subject)
	}

	r5bAny, err := DispatchRead(app, "search.global", map[string]any{
		"types":    []string{"thread"},
		"archived": true,
		"sort":     "newest",
		"limit":    1,
		"offset":   1,
	})
	if err != nil {
		t.Fatalf("paginated page 2 failed: %v", err)
	}
	r5b := r5bAny.(GlobalSearchResponse)
	if len(r5b.Hits) != 1 || r5b.HasMore || *r5b.Hits[0].Subject != "Old Budget 2024" {
		t.Fatalf("unexpected page 2: %+v", r5b)
	}

	// 6. in:label syntax (e.g. in:Promotions)
	r6Any, err := DispatchRead(app, "search.global", map[string]any{
		"query": "in:Promotions",
		"types": []string{"thread"},
	})
	if err != nil {
		t.Fatalf("in:Promotions query failed: %v", err)
	}
	r6 := r6Any.(GlobalSearchResponse)
	if r6.Total != 1 || *r6.Hits[0].Subject != "Budget Spam Newsletter" {
		t.Fatalf("expected Promotions thread via in: operator, got %+v", r6.Hits)
	}
}
