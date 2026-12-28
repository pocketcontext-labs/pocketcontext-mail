package mailruntime

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const (
	maxGlobalScanThreads  = 3000
	maxGlobalScanMessages = 5000
	maxGlobalScanContacts = 3000
	maxGlobalLabelFacets  = 15
)

// SearchFacetBucket represents one facet option and its matching count.
type SearchFacetBucket struct {
	Value string `json:"value"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

// SearchAttributeFacets summarizes boolean attribute counts across matching hits.
type SearchAttributeFacets struct {
	Starred         int `json:"starred"`
	Archived        int `json:"archived"`
	WithAttachments int `json:"with_attachments"`
	WithNotes       int `json:"with_notes"`
	FromMe          int `json:"from_me"`
}

// GlobalSearchFacets holds all facet dimensions returned by search.global.
type GlobalSearchFacets struct {
	Types      []SearchFacetBucket   `json:"types"`
	Dates      []SearchFacetBucket   `json:"dates"`
	Labels     []SearchFacetBucket   `json:"labels"`
	Attributes SearchAttributeFacets `json:"attributes"`
}

// GlobalSearchHit represents one ranked result across threads, messages, or contacts.
type GlobalSearchHit struct {
	Type             string   `json:"type"`
	ID               string   `json:"id"`
	Score            float64  `json:"score"`
	Snippet          string   `json:"snippet"`
	Timestamp        string   `json:"timestamp"`
	MatchedFields    []string `json:"matched_fields"`

	// Thread / Message shared
	ThreadID     *string  `json:"thread_id,omitempty"`
	Subject      *string  `json:"subject,omitempty"`
	Participants *string  `json:"participants,omitempty"`
	Labels       []string `json:"labels,omitempty"`
	GmailURL     *string  `json:"gmail_url,omitempty"`
	IsStarred    *bool    `json:"is_starred,omitempty"`
	IsArchived   *bool    `json:"is_archived,omitempty"`
	MessageCount *int     `json:"message_count,omitempty"`

	// Message fields
	SenderName       *string `json:"sender_name,omitempty"`
	SenderEmail      *string `json:"sender_email,omitempty"`
	SenderAvatarData *string `json:"sender_avatar_data,omitempty"`
	HasAttachments   *bool   `json:"has_attachments,omitempty"`
	IsFromMe         *bool   `json:"is_from_me,omitempty"`

	// Contact fields
	DisplayName *string `json:"display_name,omitempty"`
	Email       *string `json:"email,omitempty"`
	Domain      *string `json:"domain,omitempty"`
	AvatarData  *string `json:"avatar_data,omitempty"`
	ThreadCount *int    `json:"thread_count,omitempty"`

	// Thread / Contact shared
	HasNote *bool `json:"has_note,omitempty"`
}

// GlobalSearchResponse is returned by the search.global read operation.
type GlobalSearchResponse struct {
	Query          string             `json:"query"`
	TookMS         int64              `json:"took_ms"`
	Total          int                `json:"total"`
	HasMore        bool               `json:"has_more"`
	HighlightTerms []string           `json:"highlight_terms"`
	Hits           []GlobalSearchHit  `json:"hits"`
	Facets         GlobalSearchFacets `json:"facets"`
}

type globalSearchParams struct {
	rawQuery        string
	types           map[string]bool
	dateWindow      string
	label           string
	starred         bool
	archived        bool
	withAttachments bool
	withNotes       bool
	fromMe          bool
	sortBy          string
	limit           int
	offset          int
}

type globalCandidate struct {
	hit             GlobalSearchHit
	entityType      string
	timestamp       string
	labels          []string
	isStarred       bool
	isArchived      bool
	hasAttachments  bool
	hasNote         bool
	isFromMe        bool
}

type scanContactRow struct {
	ID          string `db:"id"`
	Email       string `db:"email"`
	DisplayName string `db:"display_name"`
	Domain      string `db:"domain"`
	AvatarData  string `db:"avatar_data"`
	Notes       string `db:"notes"`
	ThreadCount int    `db:"thread_count"`
	LastSeenAt  string `db:"last_seen_at"`
	Updated     string `db:"updated"`
}

type scanThreadRow struct {
	ID            string `db:"id"`
	ThreadKey     string `db:"thread_key"`
	Subject       string `db:"subject"`
	Snippet       string `db:"snippet"`
	Participants  string `db:"participants"`
	LabelsJSON    string `db:"labels_json"`
	IsArchived    bool   `db:"is_archived"`
	IsStarred     bool   `db:"is_starred"`
	MessageCount  int    `db:"message_count"`
	LastMessageAt string `db:"last_message_at"`
	GmailURL      string `db:"gmail_url"`
	Notes         string `db:"notes"`
	LastSeenAt    string `db:"last_seen_at"`
	Updated       string `db:"updated"`
}

type scanMessageRow struct {
	ID              string `db:"id"`
	ThreadID        string `db:"thread_id"`
	SenderEmail     string `db:"sender_email"`
	SenderName      string `db:"sender_name"`
	RecipientsJSON  string `db:"recipients_json"`
	Body            string `db:"body"`
	QuotedBody      string `db:"quoted_body"`
	AttachmentsJSON string `db:"attachments_json"`
	SentAt          string `db:"sent_at"`
	IsFromMe        bool   `db:"is_from_me"`
	Created         string `db:"created"`
}

func opSearchGlobal(app core.App, input map[string]any) (GlobalSearchResponse, error) {
	started := time.Now()
	now := time.Now().UTC()

	params := parseGlobalSearchParams(input)
	pq := mirror.ParseGlobalQuery(
		params.rawQuery,
		"type", "in", "kind",
		"from", "sender", "by",
		"label",
		"is", "has",
	)

	// Merge query operators into effective filter parameters.
	for _, tv := range pq.OperatorValues("type", "kind") {
		if norm := normalizeMailEntityType(tv); norm != "" {
			params.types[norm] = true
		}
	}
	var opLabels []string
	for _, iv := range pq.OperatorValues("in") {
		if norm := normalizeMailEntityType(iv); norm != "" {
			params.types[norm] = true
		} else if clean := strings.TrimSpace(iv); clean != "" {
			opLabels = append(opLabels, clean)
		}
	}
	for _, lv := range pq.OperatorValues("label") {
		if clean := strings.TrimSpace(lv); clean != "" {
			opLabels = append(opLabels, clean)
		}
	}
	if params.label != "" {
		opLabels = append(opLabels, params.label)
	}

	fromFilters := make([]string, 0)
	for _, fv := range pq.OperatorValues("from", "sender", "by") {
		if low := strings.ToLower(strings.TrimSpace(fv)); low != "" {
			fromFilters = append(fromFilters, low)
		}
	}

	for _, flag := range pq.OperatorValues("is", "has") {
		switch strings.ToLower(strings.TrimSpace(flag)) {
		case "starred", "star":
			params.starred = true
		case "archived", "archive":
			params.archived = true
		case "attachment", "attachments", "file", "files":
			params.withAttachments = true
		case "note", "notes":
			params.withNotes = true
		case "mine", "me", "sent":
			params.fromMe = true
		}
	}

	// 1. Bounded scan of contacts (also yields avatar lookup by lowercase email).
	var contactRows []scanContactRow
	if err := app.DB().NewQuery(`
		SELECT id,
			COALESCE(email, '') AS email,
			COALESCE(display_name, '') AS display_name,
			COALESCE(domain, '') AS domain,
			COALESCE(avatar_data, '') AS avatar_data,
			COALESCE(notes, '') AS notes,
			COALESCE(thread_count, 0) AS thread_count,
			COALESCE(last_seen_at, '') AS last_seen_at,
			COALESCE(updated, '') AS updated
		FROM contacts
		ORDER BY thread_count DESC, last_seen_at DESC, updated DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": maxGlobalScanContacts}).All(&contactRows); err != nil {
		return GlobalSearchResponse{}, err
	}
	avatarByEmail := make(map[string]string, len(contactRows))
	for _, c := range contactRows {
		if em := strings.ToLower(strings.TrimSpace(c.Email)); em != "" && c.AvatarData != "" {
			avatarByEmail[em] = c.AvatarData
		}
	}

	// 2. Bounded scan of threads.
	var threadRows []scanThreadRow
	if err := app.DB().NewQuery(`
		SELECT id,
			COALESCE(thread_key, '') AS thread_key,
			COALESCE(subject, '') AS subject,
			COALESCE(snippet, '') AS snippet,
			COALESCE(participants, '') AS participants,
			COALESCE(labels_json, '') AS labels_json,
			COALESCE(is_archived, 0) AS is_archived,
			COALESCE(is_starred, 0) AS is_starred,
			COALESCE(message_count, 0) AS message_count,
			COALESCE(last_message_at, '') AS last_message_at,
			COALESCE(gmail_url, '') AS gmail_url,
			COALESCE(notes, '') AS notes,
			COALESCE(last_seen_at, '') AS last_seen_at,
			COALESCE(updated, '') AS updated
		FROM threads
		ORDER BY last_message_at DESC, last_seen_at DESC, updated DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": maxGlobalScanThreads}).All(&threadRows); err != nil {
		return GlobalSearchResponse{}, err
	}

	type threadMeta struct {
		row        scanThreadRow
		labels     []string
		gmailURL   string
		hasNote    bool
		hasAttach  bool
		hasFromMe  bool
		senderBlob strings.Builder
	}
	threadByID := make(map[string]*threadMeta, len(threadRows))
	for _, tr := range threadRows {
		gurl := tr.GmailURL
		if gurl == "" && tr.ThreadKey != "" {
			gurl = GmailURLForThread(tr.ThreadKey)
		}
		threadByID[tr.ID] = &threadMeta{
			row:      tr,
			labels:   parseLabelsSlice(tr.LabelsJSON),
			gmailURL: gurl,
			hasNote:  strings.TrimSpace(tr.Notes) != "",
		}
	}

	// 3. Bounded scan of messages.
	var messageRows []scanMessageRow
	if err := app.DB().NewQuery(`
		SELECT id,
			COALESCE(thread_id, '') AS thread_id,
			COALESCE(sender_email, '') AS sender_email,
			COALESCE(sender_name, '') AS sender_name,
			COALESCE(recipients_json, '') AS recipients_json,
			COALESCE(body, '') AS body,
			COALESCE(quoted_body, '') AS quoted_body,
			COALESCE(attachments_json, '') AS attachments_json,
			COALESCE(sent_at, '') AS sent_at,
			COALESCE(is_from_me, 0) AS is_from_me,
			COALESCE(created, '') AS created
		FROM messages
		ORDER BY sent_at DESC, created DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": maxGlobalScanMessages}).All(&messageRows); err != nil {
		return GlobalSearchResponse{}, err
	}

	candidates := make([]globalCandidate, 0, 128)

	// Score messages and roll up thread-level attachment/from_me/sender hints.
	for _, m := range messageRows {
		tm := threadByID[m.ThreadID]
		attNames := parseAttachmentNames(m.AttachmentsJSON)
		hasAtt := len(attNames) > 0
		if tm != nil {
			if hasAtt {
				tm.hasAttach = true
			}
			if m.IsFromMe {
				tm.hasFromMe = true
			}
			if m.SenderName != "" || m.SenderEmail != "" {
				if tm.senderBlob.Len() > 0 {
					tm.senderBlob.WriteByte(' ')
				}
				tm.senderBlob.WriteString(m.SenderName)
				tm.senderBlob.WriteByte(' ')
				tm.senderBlob.WriteString(m.SenderEmail)
			}
		}

		// Apply from: filter early.
		if len(fromFilters) > 0 && !matchesAllSubstrings(strings.ToLower(m.SenderName+" "+m.SenderEmail), fromFilters) {
			continue
		}

		subj := ""
		var labels []string
		var isStarred, isArchived bool
		if tm != nil {
			subj = tm.row.Subject
			labels = tm.labels
			isStarred = tm.row.IsStarred
			isArchived = tm.row.IsArchived
		}
		attText := strings.Join(attNames, " ")
		recipText := parseRecipientsSummary(m.RecipientsJSON)

		score, matched, matchedFields := mirror.ScoreTextFields(pq, []mirror.ScoredField{
			{Name: "subject", Text: subj, Weight: 2.2},
			{Name: "sender", Text: m.SenderName + " " + m.SenderEmail, Weight: 2.0},
			{Name: "body", Text: m.Body, Weight: 1.8},
			{Name: "attachments", Text: attText, Weight: 1.5},
			{Name: "recipients", Text: recipText, Weight: 1.2},
			{Name: "quoted_body", Text: m.QuotedBody, Weight: 0.8},
			{Name: "labels", Text: strings.Join(labels, " "), Weight: 1.1},
		})
		if !matched {
			continue
		}

		ts := firstNonEmpty(m.SentAt, m.Created)
		if pq.HasTextQuery() {
			score += mirror.RecencyScoreBoost(ts, now)
		}

		snippetSrc := chooseMessageSnippetSource(m.Body, m.QuotedBody, attText, subj, matchedFields)
		snippet := mirror.BuildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220)
		if matchedFields == nil {
			matchedFields = []string{}
		}
		avatar := avatarByEmail[strings.ToLower(strings.TrimSpace(m.SenderEmail))]

		hit := GlobalSearchHit{
			Type:             "message",
			ID:               m.ID,
			Score:            score,
			Snippet:          snippet,
			Timestamp:        ts,
			MatchedFields:    matchedFields,
			ThreadID:         strPtr(m.ThreadID),
			Subject:          strPtr(subj),
			SenderName:       strPtr(m.SenderName),
			SenderEmail:      strPtr(m.SenderEmail),
			SenderAvatarData: strPtr(avatar),
			HasAttachments:   boolPtr(hasAtt),
			IsFromMe:         boolPtr(m.IsFromMe),
		}
		if len(labels) > 0 {
			hit.Labels = labels
		}
		candidates = append(candidates, globalCandidate{
			hit:            hit,
			entityType:     "message",
			timestamp:      ts,
			labels:         labels,
			isStarred:      isStarred,
			isArchived:     isArchived,
			hasAttachments: hasAtt,
			hasNote:        false,
			isFromMe:       m.IsFromMe,
		})
	}

	// Score threads.
	for _, tr := range threadRows {
		tm := threadByID[tr.ID]
		if len(fromFilters) > 0 {
			hay := strings.ToLower(tr.Participants + " " + tm.senderBlob.String())
			if !matchesAllSubstrings(hay, fromFilters) {
				continue
			}
		}

		score, matched, matchedFields := mirror.ScoreTextFields(pq, []mirror.ScoredField{
			{Name: "subject", Text: tr.Subject, Weight: 3.0},
			{Name: "participants", Text: tr.Participants, Weight: 2.0},
			{Name: "snippet", Text: tr.Snippet, Weight: 1.6},
			{Name: "notes", Text: tr.Notes, Weight: 2.2},
			{Name: "labels", Text: strings.Join(tm.labels, " "), Weight: 1.4},
		})
		if !matched {
			continue
		}

		ts := firstNonEmpty(tr.LastMessageAt, tr.LastSeenAt, tr.Updated)
		if pq.HasTextQuery() {
			score += mirror.RecencyScoreBoost(ts, now)
		}

		snippetSrc := tr.Snippet
		if containsString(matchedFields, "notes") && strings.TrimSpace(tr.Notes) != "" && !containsString(matchedFields, "snippet") {
			snippetSrc = tr.Notes
		}
		if strings.TrimSpace(snippetSrc) == "" {
			snippetSrc = firstNonEmpty(tr.Notes, tr.Participants)
		}
		snippet := mirror.BuildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220)
		if matchedFields == nil {
			matchedFields = []string{}
		}
		labels := tm.labels
		if labels == nil {
			labels = []string{}
		}

		hit := GlobalSearchHit{
			Type:          "thread",
			ID:            tr.ID,
			Score:         score,
			Snippet:       snippet,
			Timestamp:     ts,
			MatchedFields: matchedFields,
			Subject:       strPtr(tr.Subject),
			Participants:  strPtr(tr.Participants),
			Labels:        labels,
			GmailURL:      strPtr(tm.gmailURL),
			IsStarred:     boolPtr(tr.IsStarred),
			IsArchived:    boolPtr(tr.IsArchived),
			HasNote:       boolPtr(tm.hasNote),
			MessageCount:  intPtr(tr.MessageCount),
		}
		candidates = append(candidates, globalCandidate{
			hit:            hit,
			entityType:     "thread",
			timestamp:      ts,
			labels:         labels,
			isStarred:      tr.IsStarred,
			isArchived:     tr.IsArchived,
			hasAttachments: tm.hasAttach,
			hasNote:        tm.hasNote,
			isFromMe:       tm.hasFromMe,
		})
	}

	// Score contacts.
	for _, c := range contactRows {
		if len(fromFilters) > 0 {
			hay := strings.ToLower(c.DisplayName + " " + c.Email + " " + c.Domain)
			if !matchesAllSubstrings(hay, fromFilters) {
				continue
			}
		}

		score, matched, matchedFields := mirror.ScoreTextFields(pq, []mirror.ScoredField{
			{Name: "display_name", Text: c.DisplayName, Weight: 3.0},
			{Name: "email", Text: c.Email, Weight: 2.6},
			{Name: "domain", Text: c.Domain, Weight: 1.6},
			{Name: "notes", Text: c.Notes, Weight: 2.2},
		})
		if !matched {
			continue
		}

		ts := firstNonEmpty(c.LastSeenAt, c.Updated)
		if pq.HasTextQuery() {
			score += mirror.RecencyScoreBoost(ts, now)
		}

		hasNote := strings.TrimSpace(c.Notes) != ""
		snippetSrc := c.Notes
		if strings.TrimSpace(snippetSrc) == "" {
			if c.Domain != "" && c.Email != "" {
				snippetSrc = c.Email + " · " + c.Domain
			} else {
				snippetSrc = firstNonEmpty(c.Email, c.Domain)
			}
		}
		snippet := mirror.BuildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220)
		if matchedFields == nil {
			matchedFields = []string{}
		}

		hit := GlobalSearchHit{
			Type:          "contact",
			ID:            c.ID,
			Score:         score,
			Snippet:       snippet,
			Timestamp:     ts,
			MatchedFields: matchedFields,
			DisplayName:   strPtr(c.DisplayName),
			Email:         strPtr(c.Email),
			Domain:        strPtr(c.Domain),
			AvatarData:    strPtr(c.AvatarData),
			HasNote:       boolPtr(hasNote),
			ThreadCount:   intPtr(c.ThreadCount),
		}
		candidates = append(candidates, globalCandidate{
			hit:            hit,
			entityType:     "contact",
			timestamp:      ts,
			labels:         nil,
			isStarred:      false,
			isArchived:     false,
			hasAttachments: false,
			hasNote:        hasNote,
			isFromMe:       false,
		})
	}

	// Filter predicate helpers for disjunctive faceting.
	matchType := func(c globalCandidate) bool {
		if len(params.types) == 0 {
			return true
		}
		return params.types[c.entityType]
	}
	matchDate := func(c globalCandidate) bool {
		return mirror.MatchesDateWindow(c.timestamp, params.dateWindow, now)
	}
	matchLabels := func(c globalCandidate) bool {
		if len(opLabels) == 0 {
			return true
		}
		for _, want := range opLabels {
			if !hasLabelCaseInsensitive(c.labels, want) {
				return false
			}
		}
		return true
	}
	matchAttrs := func(c globalCandidate, skip string) bool {
		if params.starred && skip != "starred" && !c.isStarred {
			return false
		}
		if params.archived && skip != "archived" && !c.isArchived {
			return false
		}
		if params.withAttachments && skip != "with_attachments" && !c.hasAttachments {
			return false
		}
		if params.withNotes && skip != "with_notes" && !c.hasNote {
			return false
		}
		if params.fromMe && skip != "from_me" && !c.isFromMe {
			return false
		}
		return true
	}

	// Compute facets and collect final matching hits in one pass.
	typeCounts := map[string]int{"thread": 0, "message": 0, "contact": 0}
	dateCounts := map[string]int{"7d": 0, "30d": 0, "90d": 0, "365d": 0}
	labelCounts := map[string]int{}
	labelDisplay := map[string]string{}
	var attrFacets SearchAttributeFacets
	matched := make([]globalCandidate, 0, len(candidates))

	for _, c := range candidates {
		tOK := matchType(c)
		dOK := matchDate(c)
		lOK := matchLabels(c)
		aOK := matchAttrs(c, "")

		if dOK && lOK && aOK {
			typeCounts[c.entityType]++
		}
		if tOK && lOK && aOK {
			for _, w := range []string{"7d", "30d", "90d", "365d"} {
				if mirror.MatchesDateWindow(c.timestamp, w, now) {
					dateCounts[w]++
				}
			}
		}
		if tOK && dOK && aOK {
			seenLbl := map[string]bool{}
			for _, lbl := range c.labels {
				low := strings.ToLower(strings.TrimSpace(lbl))
				if low == "" || seenLbl[low] {
					continue
				}
				seenLbl[low] = true
				labelCounts[low]++
				if _, ok := labelDisplay[low]; !ok {
					labelDisplay[low] = strings.TrimSpace(lbl)
				}
			}
		}
		if tOK && dOK && lOK {
			if c.isStarred && matchAttrs(c, "starred") {
				attrFacets.Starred++
			}
			if c.isArchived && matchAttrs(c, "archived") {
				attrFacets.Archived++
			}
			if c.hasAttachments && matchAttrs(c, "with_attachments") {
				attrFacets.WithAttachments++
			}
			if c.hasNote && matchAttrs(c, "with_notes") {
				attrFacets.WithNotes++
			}
			if c.isFromMe && matchAttrs(c, "from_me") {
				attrFacets.FromMe++
			}
		}
		if tOK && dOK && lOK && aOK {
			matched = append(matched, c)
		}
	}

	// Sort final hits.
	useNewest := params.sortBy == "newest" || !pq.HasTextQuery()
	sort.SliceStable(matched, func(i, j int) bool {
		if useNewest {
			if matched[i].timestamp != matched[j].timestamp {
				return matched[i].timestamp > matched[j].timestamp
			}
			if matched[i].hit.Score != matched[j].hit.Score {
				return matched[i].hit.Score > matched[j].hit.Score
			}
			return matched[i].hit.ID < matched[j].hit.ID
		}
		if matched[i].hit.Score != matched[j].hit.Score {
			return matched[i].hit.Score > matched[j].hit.Score
		}
		if matched[i].timestamp != matched[j].timestamp {
			return matched[i].timestamp > matched[j].timestamp
		}
		return matched[i].hit.ID < matched[j].hit.ID
	})

	total := len(matched)
	start := params.offset
	if start > total {
		start = total
	}
	end := start + params.limit
	if end > total {
		end = total
	}
	hits := make([]GlobalSearchHit, 0, end-start)
	for _, c := range matched[start:end] {
		hits = append(hits, c.hit)
	}

	// Build sorted top label facets.
	labelBuckets := make([]SearchFacetBucket, 0, len(labelCounts))
	for low, cnt := range labelCounts {
		lbl := labelDisplay[low]
		labelBuckets = append(labelBuckets, SearchFacetBucket{
			Value: lbl,
			Label: lbl,
			Count: cnt,
		})
	}
	sort.SliceStable(labelBuckets, func(i, j int) bool {
		if labelBuckets[i].Count != labelBuckets[j].Count {
			return labelBuckets[i].Count > labelBuckets[j].Count
		}
		return strings.ToLower(labelBuckets[i].Label) < strings.ToLower(labelBuckets[j].Label)
	})
	if len(labelBuckets) > maxGlobalLabelFacets {
		labelBuckets = labelBuckets[:maxGlobalLabelFacets]
	}

	highlightTerms := pq.HighlightTerms
	if highlightTerms == nil {
		highlightTerms = []string{}
	}

	return GlobalSearchResponse{
		Query:          pq.Raw,
		TookMS:         time.Since(started).Milliseconds(),
		Total:          total,
		HasMore:        end < total,
		HighlightTerms: highlightTerms,
		Hits:           hits,
		Facets: GlobalSearchFacets{
			Types: []SearchFacetBucket{
				{Value: "thread", Label: "Threads", Count: typeCounts["thread"]},
				{Value: "message", Label: "Messages", Count: typeCounts["message"]},
				{Value: "contact", Label: "Contacts", Count: typeCounts["contact"]},
			},
			Dates: []SearchFacetBucket{
				{Value: "7d", Label: "Last 7 days", Count: dateCounts["7d"]},
				{Value: "30d", Label: "Last 30 days", Count: dateCounts["30d"]},
				{Value: "90d", Label: "Last 90 days", Count: dateCounts["90d"]},
				{Value: "365d", Label: "Last year", Count: dateCounts["365d"]},
			},
			Labels:     labelBuckets,
			Attributes: attrFacets,
		},
	}, nil
}

func parseGlobalSearchParams(input map[string]any) globalSearchParams {
	rawQuery := strings.TrimSpace(strInput(input, "query"))
	if rawQuery == "" {
		rawQuery = strings.TrimSpace(strInput(input, "q"))
	}

	types := map[string]bool{}
	addType := func(raw string) {
		for _, part := range strings.Split(raw, ",") {
			if norm := normalizeMailEntityType(part); norm != "" {
				types[norm] = true
			}
		}
	}
	if rawTypes, ok := input["types"]; ok && rawTypes != nil {
		switch v := rawTypes.(type) {
		case []string:
			for _, item := range v {
				addType(item)
			}
		case []any:
			for _, item := range v {
				if s, ok := item.(string); ok {
					addType(s)
				}
			}
		case string:
			addType(v)
		}
	}
	if singleType := strInput(input, "type"); singleType != "" {
		addType(singleType)
	}

	dateWindow := strings.ToLower(strings.TrimSpace(strInput(input, "date")))
	if dateWindow == "" {
		dateWindow = strings.ToLower(strings.TrimSpace(strInput(input, "date_range")))
	}
	if dateWindow == "any" {
		dateWindow = "all"
	}

	sortBy := strings.ToLower(strings.TrimSpace(strInput(input, "sort")))
	if sortBy != "newest" {
		sortBy = "relevance"
	}

	return globalSearchParams{
		rawQuery:        rawQuery,
		types:           types,
		dateWindow:      dateWindow,
		label:           strings.TrimSpace(strInput(input, "label")),
		starred:         boolInput(input, "starred"),
		archived:        boolInput(input, "archived"),
		withAttachments: boolInput(input, "with_attachments"),
		withNotes:       boolInput(input, "with_notes"),
		fromMe:          boolInput(input, "from_me"),
		sortBy:          sortBy,
		limit:           clampInt(intInput(input, "limit", 30), 1, 100),
		offset:          clampInt(intInput(input, "offset", 0), 0, 10000),
	}
}

func normalizeMailEntityType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "thread", "threads":
		return "thread"
	case "message", "messages", "msg", "msgs", "email", "emails":
		return "message"
	case "contact", "contacts", "person", "people":
		return "contact"
	default:
		return ""
	}
}

func boolInput(m map[string]any, key string) bool {
	v, ok := m[key]
	if !ok || v == nil {
		return false
	}
	switch b := v.(type) {
	case bool:
		return b
	case string:
		low := strings.ToLower(strings.TrimSpace(b))
		return low == "true" || low == "1" || low == "yes"
	case float64:
		return b != 0
	case int:
		return b != 0
	default:
		return false
	}
}

func parseLabelsSlice(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return []string{}
	}
	var list []string
	if err := json.Unmarshal([]byte(s), &list); err == nil {
		out := make([]string, 0, len(list))
		for _, item := range list {
			if clean := strings.TrimSpace(item); clean != "" {
				out = append(out, clean)
			}
		}
		return out
	}
	return []string{}
}

func parseAttachmentNames(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" || s == "[]" {
		return nil
	}
	var strs []string
	if err := json.Unmarshal([]byte(s), &strs); err == nil {
		out := make([]string, 0, len(strs))
		for _, item := range strs {
			if clean := strings.TrimSpace(item); clean != "" {
				out = append(out, clean)
			}
		}
		return out
	}
	var objs []map[string]any
	if err := json.Unmarshal([]byte(s), &objs); err == nil {
		out := make([]string, 0, len(objs))
		for _, o := range objs {
			for _, k := range []string{"name", "filename", "title"} {
				if v, ok := o[k].(string); ok && strings.TrimSpace(v) != "" {
					out = append(out, strings.TrimSpace(v))
					break
				}
			}
		}
		return out
	}
	return nil
}

func parseRecipientsSummary(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || s == "[]" {
		return ""
	}
	var strs []string
	if err := json.Unmarshal([]byte(s), &strs); err == nil {
		return strings.Join(strs, " ")
	}
	var objs []map[string]any
	if err := json.Unmarshal([]byte(s), &objs); err == nil {
		parts := make([]string, 0, len(objs)*2)
		for _, o := range objs {
			if n, ok := o["name"].(string); ok && strings.TrimSpace(n) != "" {
				parts = append(parts, strings.TrimSpace(n))
			}
			if e, ok := o["email"].(string); ok && strings.TrimSpace(e) != "" {
				parts = append(parts, strings.TrimSpace(e))
			}
		}
		return strings.Join(parts, " ")
	}
	return s
}

func chooseMessageSnippetSource(body, quotedBody, attText, subject string, matchedFields []string) string {
	if containsString(matchedFields, "body") && strings.TrimSpace(body) != "" {
		return body
	}
	if containsString(matchedFields, "attachments") && strings.TrimSpace(attText) != "" {
		if strings.TrimSpace(body) != "" {
			return "Attachments: " + attText + " — " + body
		}
		return "Attachments: " + attText
	}
	if containsString(matchedFields, "quoted_body") && strings.TrimSpace(quotedBody) != "" {
		return quotedBody
	}
	return firstNonEmpty(body, quotedBody, attText, subject)
}

func hasLabelCaseInsensitive(labels []string, target string) bool {
	want := strings.ToLower(strings.TrimSpace(target))
	if want == "" {
		return true
	}
	for _, lbl := range labels {
		if strings.ToLower(strings.TrimSpace(lbl)) == want {
			return true
		}
	}
	return false
}

func matchesAllSubstrings(hayLower string, needles []string) bool {
	for _, n := range needles {
		if !strings.Contains(hayLower, n) {
			return false
		}
	}
	return true
}

func containsString(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func strPtr(s string) *string { return &s }
func boolPtr(b bool) *bool    { return &b }
func intPtr(i int) *int       { return &i }
