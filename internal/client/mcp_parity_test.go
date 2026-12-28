package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/database"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/appconfig"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/buildinfo"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/mailruntime"
)

func parseJSONSchemaOps(tag string) []string {
	parts := strings.Split(tag, ",")
	ops := make([]string, 0, len(parts))
	for _, part := range parts {
		s := strings.TrimSpace(part)
		s = strings.TrimPrefix(s, "or ")
		s = strings.TrimSpace(s)
		if s != "" {
			ops = append(ops, s)
		}
	}
	return ops
}

func TestMCPOpSchemaParity(t *testing.T) {
	readField, ok := reflect.TypeOf(mcpMailReadInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpMailReadInput missing Op field")
	}
	readTag := readField.Tag.Get("jsonschema")
	readSchemaOps := parseJSONSchemaOps(readTag)

	readOps := mailruntime.ReadOps()
	if len(readOps) == 0 {
		t.Fatal("mailruntime.ReadOps() returned empty slice")
	}
	seenRead := map[string]bool{}
	for _, op := range readOps {
		if seenRead[op] {
			t.Errorf("duplicate op %q in mailruntime.ReadOps()", op)
		}
		seenRead[op] = true
		if !slices.Contains(readSchemaOps, op) {
			t.Errorf("read op %q from mailruntime.ReadOps() missing from mcpMailReadInput jsonschema tag %q", op, readTag)
		}
	}
	for _, op := range readSchemaOps {
		if !seenRead[op] {
			t.Errorf("read op %q in mcpMailReadInput jsonschema tag is not in mailruntime.ReadOps()", op)
		}
	}

	writeField, ok := reflect.TypeOf(mcpMailWriteInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpMailWriteInput missing Op field")
	}
	writeTag := writeField.Tag.Get("jsonschema")
	writeSchemaOps := parseJSONSchemaOps(writeTag)

	writeOps := mailruntime.WriteOps()
	if len(writeOps) == 0 {
		t.Fatal("mailruntime.WriteOps() returned empty slice")
	}
	seenWrite := map[string]bool{}
	for _, op := range writeOps {
		if seenWrite[op] {
			t.Errorf("duplicate op %q in mailruntime.WriteOps()", op)
		}
		seenWrite[op] = true
		if !slices.Contains(writeSchemaOps, op) {
			t.Errorf("write op %q from mailruntime.WriteOps() missing from mcpMailWriteInput jsonschema tag %q", op, writeTag)
		}
	}
	for _, op := range writeSchemaOps {
		if !seenWrite[op] {
			t.Errorf("write op %q in mcpMailWriteInput jsonschema tag is not in mailruntime.WriteOps()", op)
		}
	}

	// Verify instructions mention faceted search and portable backup/restore endpoints.
	for _, needle := range []string{"search.global", "/api/mail/portable-backup", "/api/mail/portable-restore"} {
		if !strings.Contains(mcpInstructions, needle) {
			t.Errorf("mcpInstructions missing %q", needle)
		}
	}
}

func newParityTestApp(t *testing.T) (*tests.TestApp, string) {
	t.Helper()
	dir := t.TempDir()
	app, err := tests.NewTestAppWithConfig(core.BaseAppConfig{
		DataDir:   dir,
		DBConnect: database.Connect,
	})
	if err != nil {
		t.Fatalf("NewTestAppWithConfig: %v", err)
	}
	t.Cleanup(app.Cleanup)

	if err := app.RunAllMigrations(); err != nil {
		t.Fatalf("RunAllMigrations: %v", err)
	}
	users, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatalf("FindCollectionByNameOrId(users): %v", err)
	}
	u := core.NewRecord(users)
	u.SetEmail("owner@example.test")
	u.SetPassword("StrongPassword!123456")
	if err := app.Save(u); err != nil {
		t.Fatalf("save owner user: %v", err)
	}
	token, err := u.NewAuthToken()
	if err != nil {
		t.Fatalf("NewAuthToken: %v", err)
	}
	return app, token
}

func TestReadOpsDispatchContract(t *testing.T) {
	app, _ := newParityTestApp(t)

	starred := true
	_, err := mailruntime.IngestBatch(app, mailruntime.IngestBatchRequest{
		Source:  "extension",
		Surface: "thread",
		Contacts: []mailruntime.IngestContact{
			{
				Email:       "alice@acme.test",
				DisplayName: "Alice Lovelace",
				LastSeenAt:  "2026-12-28T09:00:00Z",
			},
		},
		Threads: []mailruntime.IngestThread{
			{
				ThreadKey:     "FMfcgzParity001",
				Subject:       "Quarterly Reliability Review",
				Snippet:       "All SLO targets met across clusters",
				Participants:  mailruntime.FlexibleText("Alice Lovelace <alice@acme.test>"),
				Labels:        mailruntime.FlexibleJSON(`["Inbox","Engineering"]`),
				IsStarred:     &starred,
				LastMessageAt: "2026-12-28T09:00:00Z",
			},
		},
		Messages: []mailruntime.IngestMessage{
			{
				ThreadKey:   "FMfcgzParity001",
				MessageUID:  "msg-parity-001",
				SenderEmail: "alice@acme.test",
				SenderName:  "Alice Lovelace",
				Body:        "Quarterly Reliability Review: all SLO targets met.",
				SentAt:      "2026-12-28T09:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch seed: %v", err)
	}

	threadID := mirror.RecordID("threads", mirror.CanonicalKey("gm", "FMfcgzParity001"))
	contactID := mirror.RecordID("contacts", mirror.CanonicalKey("email", "alice@acme.test"))
	messageID := mirror.RecordID("messages", mirror.CanonicalKey("gm_msg", "fmfcgzparity001:msg-parity-001"))

	inputs := map[string]map[string]any{
		"thread.get":    {"id": threadID},
		"contact.get":   {"id": contactID},
		"message.get":   {"id": messageID},
		"search":        {"query": "Reliability"},
		"search.global": {"query": "Reliability"},
	}

	for _, op := range mailruntime.ReadOps() {
		t.Run("read/"+op, func(t *testing.T) {
			res, err := mailruntime.DispatchRead(app, op, inputs[op])
			if err != nil {
				if strings.Contains(err.Error(), "unknown read op") {
					t.Fatalf("read op %q returned unknown read op: %v", op, err)
				}
				t.Fatalf("DispatchRead(%q) unexpected error: %v", op, err)
			}
			if res == nil {
				t.Fatalf("DispatchRead(%q) returned nil result", op)
			}
		})
	}

	if _, err := mailruntime.DispatchRead(app, "nonexistent.read.op", nil); err == nil || !strings.Contains(err.Error(), "unknown read op") {
		t.Fatalf("expected unknown read op error, got %v", err)
	}
	if _, err := mailruntime.DispatchWrite(app, "nonexistent.write.op", nil); err == nil || !strings.Contains(err.Error(), "unknown write op") {
		t.Fatalf("expected unknown write op error, got %v", err)
	}
}

func callMCPToolJSON(t *testing.T, ctx context.Context, session *mcp.ClientSession, name string, args map[string]any) map[string]any {
	t.Helper()
	res, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      name,
		Arguments: args,
	})
	if err != nil {
		t.Fatalf("CallTool(%s) transport/protocol error: %v", name, err)
	}
	if res.IsError {
		t.Fatalf("CallTool(%s) returned tool error: %+v", name, res.Content)
	}
	if len(res.Content) == 0 {
		t.Fatalf("CallTool(%s) returned empty content", name)
	}
	tc, ok := res.Content[0].(*mcp.TextContent)
	if !ok {
		t.Fatalf("CallTool(%s) returned non-text content: %T", name, res.Content[0])
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(tc.Text), &out); err != nil {
		t.Fatalf("CallTool(%s) invalid JSON %q: %v", name, tc.Text, err)
	}
	return out
}

func TestMCPServerEndToEndParity(t *testing.T) {
	app, authToken := newParityTestApp(t)

	cfg, err := appconfig.LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig: %v", err)
	}

	liveDB := filepath.Join(app.DataDir(), "data.db")
	if err := appconfig.Hooks().Register(app, appserver.RegisterContext{LivePath: liveDB}); err != nil {
		t.Fatalf("Hooks.Register: %v", err)
	}

	pbRouter, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("apis.NewRouter: %v", err)
	}
	if err := app.OnServe().Trigger(&core.ServeEvent{App: app, Router: pbRouter}); err != nil {
		t.Fatalf("OnServe.Trigger: %v", err)
	}
	apiHandler, err := pbRouter.BuildMux()
	if err != nil {
		t.Fatalf("BuildMux: %v", err)
	}

	server := mcp.NewServer(&mcp.Implementation{
		Name:    appconfig.Identity.DisplayName,
		Version: buildinfo.Version,
	}, &mcp.ServerOptions{
		Instructions: mcpInstructions,
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	server.AddReceivingMiddleware(observeMCPMethods)
	addMCPTools(server, apiHandler, cfg)

	streamHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless:                    true,
		JSONResponse:                 true,
		MaxRequestBodyBytes:          mcpInputLimit,
		PropagateRequestCancellation: true,
		DisableLocalhostProtection:   true,
	})
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		caller := &mcpCaller{ctx: r.Context(), host: "mail.example.test", token: authToken}
		streamHandler.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), mcpRequestContextKey{}, caller)))
	}))
	defer ts.Close()

	ctx := context.Background()
	mcpCli := mcp.NewClient(&mcp.Implementation{Name: "parity-test-client", Version: "1.0.0"}, nil)
	session, err := mcpCli.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:             ts.URL,
		HTTPClient:           ts.Client(),
		DisableStandaloneSSE: true,
	}, nil)
	if err != nil {
		t.Fatalf("mcp client Connect: %v", err)
	}
	defer session.Close()

	// 1. Verify advertised tools and descriptions.
	toolsRes, err := session.ListTools(ctx, &mcp.ListToolsParams{})
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}
	toolMap := map[string]*mcp.Tool{}
	for _, tool := range toolsRes.Tools {
		toolMap[tool.Name] = tool
	}
	for _, expected := range []string{"mail_read", "mail_write", "mail_search", "mail_schema", "mail_query"} {
		if toolMap[expected] == nil {
			t.Fatalf("missing expected MCP tool %q", expected)
		}
	}
	if !strings.Contains(toolMap["mail_read"].Description, "search.global") {
		t.Errorf("mail_read description should mention search.global: %q", toolMap["mail_read"].Description)
	}
	for _, ep := range []string{"/api/mail/portable-backup", "/api/mail/portable-restore"} {
		if !strings.Contains(toolMap["mail_read"].Description, ep) {
			t.Errorf("mail_read description missing %q: %q", ep, toolMap["mail_read"].Description)
		}
		if !strings.Contains(toolMap["mail_write"].Description, ep) {
			t.Errorf("mail_write description missing %q: %q", ep, toolMap["mail_write"].Description)
		}
	}

	// 2. Seed data via mail_write (ingest.batch).
	ingestOut := callMCPToolJSON(t, ctx, session, "mail_write", map[string]any{
		"op": "ingest.batch",
		"input": map[string]any{
			"source":  "extension",
			"surface": "thread",
			"contacts": []map[string]any{
				{
					"email":        "alice@acme.test",
					"display_name": "Alice Lovelace",
					"avatar_data":  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
					"last_seen_at": "2026-12-28T10:00:00Z",
				},
			},
			"threads": []map[string]any{
				{
					"thread_key":      "FMfcgzMCPE2E01",
					"subject":         "Launch Readiness Checklist",
					"snippet":         "Final signoff for Drop release",
					"participants":    "Alice Lovelace <alice@acme.test>, Bob <bob@acme.test>",
					"labels":          []string{"Inbox", "Launch"},
					"is_starred":      true,
					"last_message_at": "2026-12-28T10:00:00Z",
				},
			},
			"messages": []map[string]any{
				{
					"thread_key":   "FMfcgzMCPE2E01",
					"message_uid":  "msg-e2e-001",
					"sender_email": "alice@acme.test",
					"sender_name":  "Alice Lovelace",
					"recipients":   []map[string]any{{"name": "Bob", "email": "bob@acme.test"}},
					"body":         "Everything is green for the Drop launch readiness checklist.",
					"attachments":  []map[string]any{{"name": "checklist.pdf", "mime": "application/pdf"}},
					"sent_at":      "2026-12-28T10:00:00Z",
				},
			},
		},
	})
	if ingestOut["threads_upserted"].(float64) < 1 || ingestOut["messages_upserted"].(float64) < 1 {
		t.Fatalf("unexpected ingest.batch result: %#v", ingestOut)
	}

	threadID := mirror.RecordID("threads", mirror.CanonicalKey("gm", "FMfcgzMCPE2E01"))
	contactID := mirror.RecordID("contacts", mirror.CanonicalKey("email", "alice@acme.test"))
	messageID := mirror.RecordID("messages", mirror.CanonicalKey("gm_msg", "fmfcgzmcpe2e01:msg-e2e-001"))

	// 3. Exercise mail_write: thread.note, contact.note, sync.request.
	tNoteOut := callMCPToolJSON(t, ctx, session, "mail_write", map[string]any{
		"op":    "thread.note",
		"input": map[string]any{"id": threadID, "notes": "Reviewed via MCP parity test"},
	})
	if tNoteOut["thread"].(map[string]any)["notes"] != "Reviewed via MCP parity test" {
		t.Fatalf("thread.note did not persist note: %#v", tNoteOut)
	}

	cNoteOut := callMCPToolJSON(t, ctx, session, "mail_write", map[string]any{
		"op":    "contact.note",
		"input": map[string]any{"id": contactID, "notes": "Primary release engineer"},
	})
	if cNoteOut["contact"].(map[string]any)["notes"] != "Primary release engineer" {
		t.Fatalf("contact.note did not persist note: %#v", cNoteOut)
	}

	syncReqOut := callMCPToolJSON(t, ctx, session, "mail_write", map[string]any{
		"op": "sync.request",
		"input": map[string]any{
			"resource_type": "thread",
			"resource_id":   threadID,
			"thread_key":    "FMfcgzMCPE2E01",
		},
	})
	if syncReqOut["status"] == "" {
		t.Fatalf("sync.request missing status: %#v", syncReqOut)
	}

	// 4. Exercise mail_read: workspace.info, stats.overview, search.global, thread.list, thread.get,
	//    contact.list, contact.get, message.list, message.get, enrichment.queue, sync.list.
	wsOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "workspace.info"})
	if wsOut["app"] != "pocketcontext-mail" {
		t.Fatalf("workspace.info unexpected app: %#v", wsOut["app"])
	}
	assertStringSliceEqual(t, "workspace.info.read_ops", wsOut["read_ops"], mailruntime.ReadOps())
	assertStringSliceEqual(t, "workspace.info.write_ops", wsOut["write_ops"], mailruntime.WriteOps())
	pbInfo, ok := wsOut["portable_backup"].(map[string]any)
	if !ok {
		t.Fatalf("workspace.info missing portable_backup: %#v", wsOut)
	}
	if pbInfo["format"] != "drop-backup/v1" ||
		pbInfo["backup_path"] != "/api/mail/portable-backup" ||
		pbInfo["restore_path"] != "/api/mail/portable-restore" ||
		int64(pbInfo["max_bytes"].(float64)) != 256<<20 {
		t.Fatalf("workspace.info unexpected portable_backup: %#v", pbInfo)
	}

	statsOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "stats.overview"})
	if statsOut["threads"].(float64) < 1 || statsOut["messages"].(float64) < 1 || statsOut["contacts"].(float64) < 1 || statsOut["pending_syncs"].(float64) < 1 {
		t.Fatalf("stats.overview unexpected counts: %#v", statsOut)
	}

	gsOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{
		"op":    "search.global",
		"input": map[string]any{"query": "Launch", "starred": true},
	})
	if gsOut["total"].(float64) < 1 {
		t.Fatalf("search.global expected >= 1 hit, got %#v", gsOut)
	}
	if _, ok := gsOut["facets"].(map[string]any); !ok {
		t.Fatalf("search.global missing facets: %#v", gsOut)
	}

	tListOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "thread.list", "input": map[string]any{"filter": "starred"}})
	if tListOut["count"].(float64) < 1 {
		t.Fatalf("thread.list expected >= 1 thread: %#v", tListOut)
	}

	tGetOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "thread.get", "input": map[string]any{"id": threadID}})
	if tGetOut["thread"].(map[string]any)["notes"] != "Reviewed via MCP parity test" {
		t.Fatalf("thread.get missing updated note: %#v", tGetOut)
	}
	if len(tGetOut["messages"].([]any)) < 1 {
		t.Fatalf("thread.get missing messages: %#v", tGetOut)
	}

	cListOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "contact.list"})
	if cListOut["count"].(float64) < 1 {
		t.Fatalf("contact.list expected >= 1 contact: %#v", cListOut)
	}

	cGetOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "contact.get", "input": map[string]any{"id": contactID}})
	if cGetOut["contact"].(map[string]any)["notes"] != "Primary release engineer" {
		t.Fatalf("contact.get missing updated note: %#v", cGetOut)
	}

	mListOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "message.list", "input": map[string]any{"thread_id": threadID}})
	if mListOut["count"].(float64) < 1 {
		t.Fatalf("message.list expected >= 1 message: %#v", mListOut)
	}

	mGetOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "message.get", "input": map[string]any{"id": messageID}})
	if mGetOut["message"].(map[string]any)["id"] != messageID {
		t.Fatalf("message.get unexpected message: %#v", mGetOut)
	}

	eqOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "enrichment.queue"})
	if pending, ok := eqOut["pending_sync_requests"].([]any); !ok || len(pending) < 1 {
		t.Fatalf("enrichment.queue expected >= 1 pending_sync_requests: %#v", eqOut)
	}
	if _, ok := eqOut["watermarks"].([]any); !ok {
		t.Fatalf("enrichment.queue missing watermarks: %#v", eqOut)
	}

	syncListOut := callMCPToolJSON(t, ctx, session, "mail_read", map[string]any{"op": "sync.list"})
	if syncListOut["count"].(float64) < 1 {
		t.Fatalf("sync.list expected >= 1 pending sync: %#v", syncListOut)
	}

	// 5. Exercise mail_search (FTS5).
	for _, tc := range []struct {
		index string
		query string
	}{
		{"messages", "readiness"},
		{"threads", "Launch"},
		{"contacts", "Lovelace"},
	} {
		sOut := callMCPToolJSON(t, ctx, session, "mail_search", map[string]any{
			"index": tc.index,
			"query": tc.query,
		})
		hits, _ := sOut["hits"].([]any)
		if len(hits) < 1 {
			t.Fatalf("mail_search(%s, %q) expected >= 1 hit, got %#v", tc.index, tc.query, sOut)
		}
	}

	// 6. Exercise mail_schema and verify domain tables present, secret tables & base64 blobs absent.
	schemaOut := callMCPToolJSON(t, ctx, session, "mail_schema", map[string]any{})
	rawTables, ok := schemaOut["tables"].([]any)
	if !ok {
		t.Fatalf("mail_schema missing tables slice: %#v", schemaOut)
	}
	tables := map[string][]string{}
	for _, entry := range rawTables {
		tbl, ok := entry.(map[string]any)
		if !ok {
			continue
		}
		name, _ := tbl["name"].(string)
		cols := []string{}
		if rawCols, ok := tbl["columns"].([]any); ok {
			for _, c := range rawCols {
				if cm, ok := c.(map[string]any); ok {
					if cn, ok := cm["name"].(string); ok {
						cols = append(cols, cn)
					}
				}
			}
		}
		tables[name] = cols
	}
	for _, present := range []string{"threads", "messages", "contacts", "ingest_runs"} {
		if _, exists := tables[present]; !exists {
			t.Errorf("mail_schema missing expected domain table %q", present)
		}
	}
	for _, forbidden := range []string{"ingest_tokens", "users", "mail_settings", "sync_requests"} {
		if _, exists := tables[forbidden]; exists {
			t.Errorf("mail_schema MUST NOT expose secret/internal table %q", forbidden)
		}
	}
	if slices.Contains(tables["contacts"], "avatar_data") {
		t.Errorf("mail_schema MUST NOT expose raw base64 avatar_data column in contacts")
	}

	// 7. Exercise mail_query (allowlisted SELECT succeeds; secret table SELECT rejected).
	qOut := callMCPToolJSON(t, ctx, session, "mail_query", map[string]any{
		"sql": "SELECT subject, notes FROM threads WHERE id = '" + threadID + "'",
	})
	rows, _ := qOut["rows"].([]any)
	if len(rows) != 1 {
		t.Fatalf("mail_query expected 1 row, got %#v", qOut)
	}
	badRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "mail_query",
		Arguments: map[string]any{"sql": "SELECT * FROM ingest_tokens"},
	})
	if err == nil && (badRes == nil || !badRes.IsError) {
		t.Fatalf("mail_query MUST reject SELECT on ingest_tokens, got %#v", badRes)
	}
}

func assertStringSliceEqual(t *testing.T, label string, raw any, want []string) {
	t.Helper()
	arr, ok := raw.([]any)
	if !ok {
		t.Fatalf("%s expected []any, got %T (%#v)", label, raw, raw)
	}
	got := make([]string, 0, len(arr))
	for _, item := range arr {
		s, ok := item.(string)
		if !ok {
			t.Fatalf("%s contains non-string element %T", label, item)
		}
		got = append(got, s)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("%s mismatch:\n got: %v\nwant: %v", label, got, want)
	}
}
