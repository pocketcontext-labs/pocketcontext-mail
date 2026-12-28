package appconfig

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pocketcontext-labs/pocketcontext-mail/internal/pocketcontext/server"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/pocketcontext/sqlread"
)

var sqliteTagOptions = map[string]string{
	"sqlite_math_functions": "ENABLE_MATH_FUNCTIONS",
	"sqlite_percentile":     "ENABLE_PERCENTILE",
	"sqlite_fts5":           "ENABLE_FTS5",
}

var forbiddenSQLiteTags = []string{"sqlite_icu", "icu", "sqlite_userauth", "sqlite_allow_uri_authority", "sqlite_secure_delete",
	"sqlite_secure_delete_fast", "sqlite_vacuum_full", "sqlite_vacuum_incr", "sqlite_foreign_keys", "sqlite_app_armor", "sqlite_os_trace"}

func buildTags(t *testing.T) map[string]bool {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "build-tags.txt"))
	if err != nil {
		t.Fatal(err)
	}
	tags := map[string]bool{}
	for _, tag := range strings.Split(strings.TrimSpace(string(data)), ",") {
		tags[tag] = true
	}
	return tags
}

func TestSQLiteCompileOptions(t *testing.T) {
	tags := buildTags(t)
	for tag := range sqliteTagOptions {
		if !tags[tag] {
			t.Errorf("build-tags.txt lacks %s", tag)
		}
	}
	for tag := range tags {
		if strings.HasPrefix(tag, "sqlite_") {
			if _, known := sqliteTagOptions[tag]; !known {
				t.Errorf("build-tags.txt enables %s, which this test does not check", tag)
			}
		}
	}
	for _, tag := range forbiddenSQLiteTags {
		if tags[tag] {
			t.Errorf("build-tags.txt must not enable %s", tag)
		}
	}

	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	rows, err := db.Query("SELECT compile_options FROM pragma_compile_options")
	if err != nil {
		t.Fatal(err)
	}
	options := map[string]bool{}
	for rows.Next() {
		var option string
		if err := rows.Scan(&option); err != nil {
			t.Fatal(err)
		}
		option, _, _ = strings.Cut(option, "=")
		options[option] = true
	}
	rows.Close()
	for tag, option := range sqliteTagOptions {
		if option != "" && !options[option] {
			t.Errorf("%s: compile option %s missing", tag, option)
		}
	}
	for _, option := range []string{"USER_AUTHENTICATION", "SECURE_DELETE", "ENABLE_ICU", "DEFAULT_FOREIGN_KEYS", "ENABLE_API_ARMOR"} {
		if options[option] {
			t.Errorf("unexpected compile option %s", option)
		}
	}
	for _, statement := range []string{
		"SELECT round(sqrt(16) + pi(), 2)",
		"SELECT median(value) FROM json_each('[1,2,9]')",
		"CREATE VIRTUAL TABLE probe_fts USING fts5(body)",
		"CREATE TABLE probe(id INTEGER PRIMARY KEY, v)",
		"INSERT INTO probe(v) VALUES (1), (2)",
		"SELECT count(*) FROM pragma_function_list",
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Errorf("%s: %v", statement, err)
		}
	}
}

func TestSQLReaderDeniesSQLiteInternalsAndSecrets(t *testing.T) {
	cfg, err := server.LoadConfig(filepath.Join("..", "..", "server.json"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "data.db")
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`PRAGMA journal_mode=WAL;
		CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT, password TEXT, tokenKey TEXT);
		CREATE TABLE ingest_tokens(id TEXT PRIMARY KEY, label TEXT, token_prefix TEXT, token_hash TEXT, last_used_at TEXT, revoked_at TEXT, created TEXT);
		CREATE TABLE mail_settings(id TEXT PRIMARY KEY, key TEXT, value_json TEXT, updated TEXT);
		CREATE TABLE sync_requests(id TEXT PRIMARY KEY, natural_key TEXT, resource_type TEXT, resource_id TEXT, thread_key TEXT, target_url TEXT, status TEXT, requested_at TEXT, expires_at TEXT, completed_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE contacts(id TEXT PRIMARY KEY, natural_key TEXT, email TEXT, display_name TEXT, domain TEXT, notes TEXT, thread_count INTEGER, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE threads(id TEXT PRIMARY KEY, natural_key TEXT, thread_key TEXT, subject TEXT, snippet TEXT, participants TEXT, labels_json TEXT, is_archived INTEGER, is_starred INTEGER, list_order INTEGER, message_count INTEGER, last_message_at TEXT, gmail_url TEXT, notes TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE messages(id TEXT PRIMARY KEY, natural_key TEXT, thread_id TEXT, message_uid TEXT, sender_email TEXT, sender_name TEXT, recipients_json TEXT, body TEXT, quoted_body TEXT, attachments_json TEXT, sent_at TEXT, is_from_me INTEGER, source TEXT, first_seen_at TEXT, last_seen_at TEXT, created TEXT, updated TEXT);
		CREATE TABLE ingest_runs(id TEXT PRIMARY KEY, source TEXT, surface TEXT, items_received INTEGER, items_upserted INTEGER, items_skipped INTEGER, page_url TEXT, created TEXT);
		CREATE VIRTUAL TABLE messages_fts USING fts5(sender_name, body);
		INSERT INTO users VALUES ('account00000001','account@example.localhost','hash-a','key-a');
		INSERT INTO ingest_tokens VALUES ('tok000000000001','Mac Chrome','mail_ing_1234','deadbeef','','','2026-01-01');
		INSERT INTO mail_settings VALUES ('set000000000001','mcp_redirect_exceptions','[]','2026-01-01');
		INSERT INTO sync_requests VALUES ('syn000000000001','thread:thr1','thread','thr000000000001','FMfcgz1','https://mail.google.com/mail/u/0/#all/FMfcgz1','pending','2026-01-01','2026-01-02','','2026-01-01','2026-01-01');
		INSERT INTO contacts VALUES ('cnt000000000001','email:alice@acme.com','alice@acme.com','Alice Lovelace','acme.com','',1,'2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO threads VALUES ('thr000000000001','gm:fmfcgz1','FMfcgz1','Q4 Budget','See attached','Alice Lovelace','["Inbox"]',0,1,1,2,'2026-01-01T10:00:00Z','https://mail.google.com/mail/u/0/#all/FMfcgz1','','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO messages VALUES ('msg000000000001','gm_msg:fmfcgz1:m1','thr000000000001','m1','alice@acme.com','Alice Lovelace','[]','Hello Mail','','[]','2026-01-01T10:00:00Z',0,'extension','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
		INSERT INTO messages_fts(sender_name, body) SELECT sender_name, body FROM messages;`); err != nil {
		t.Fatal(err)
	}
	queryCfg := sqlread.Config{Tables: cfg.Tables, Timeout: time.Duration(cfg.TimeoutMS) * time.Millisecond, MaxRows: cfg.MaxRows, MaxBytes: cfg.MaxBytes}
	engine, err := sqlread.New(path, queryCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	ctx := context.Background()

	r, err := engine.Query(ctx, "SELECT subject, message_count FROM threads ORDER BY created")
	if err != nil || len(r.Rows) != 1 || r.Rows[0][0] != "Q4 Budget" {
		t.Fatalf("allowlisted read: %#v %v", r.Rows, err)
	}
	if r, err := engine.Query(ctx, "SELECT median(message_count), sqrt(4) FROM threads"); err != nil || len(r.Rows) != 1 {
		t.Fatalf("math and percentile functions: %#v %v", r.Rows, err)
	}

	denied := []string{
		"SELECT * FROM ingest_tokens",
		"SELECT token_hash FROM ingest_tokens",
		"SELECT * FROM mail_settings",
		"SELECT * FROM sync_requests",
		"SELECT * FROM dbstat",
		"SELECT * FROM pragma_table_info('contacts')",
		"SELECT * FROM pragma_compile_options",
		"SELECT * FROM sqlite_schema",
		"SELECT * FROM sqlite_master",
		"SELECT * FROM messages_fts",
		"SELECT * FROM messages_fts_data",
		"SELECT * FROM users",
		"INSERT INTO contacts(id, natural_key) VALUES ('x', 'y')",
		"UPDATE contacts SET display_name = 'changed'",
		"DELETE FROM contacts",
		"DROP TABLE contacts",
		"ATTACH DATABASE ':memory:' AS other",
		"VACUUM INTO 'copy.db'",
		"SELECT 1; DELETE FROM messages",
	}
	for _, query := range denied {
		if r, err := engine.Query(ctx, query); err == nil {
			t.Errorf("reader allowed %q: %#v", query, r.Rows)
		}
	}
}
