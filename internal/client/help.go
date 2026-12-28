package client

import (
	"fmt"
	"os"
	"strings"
)

type helpEntry struct {
	usage   string
	summary string
	example string
}

var commandHelp = map[string]helpEntry{
	"init":           {"init [--port N] [--password-stdin]", "Create a Mail project, database and account.", "pocketcontext-mail init"},
	"open":           {"open [--no-browser] [--public]", "Open the Mail reader, signed in.", "pocketcontext-mail open"},
	"serve":          {"serve [--domain HOST [--mcp]]", "Serve Mail locally or on a public HTTPS origin.", "pocketcontext-mail serve --domain mail.example.com --headless --mcp"},
	"start":          {"start [--take-over]", "Start the local Mail background server.", "pocketcontext-mail start"},
	"ensure-running": {"ensure-running [--take-over]", "Ensure the local Mail background server is running.", "pocketcontext-mail ensure-running"},
	"stop":           {"stop", "Stop the local Mail server and flush changes.", "pocketcontext-mail stop"},
	"status":         {"status", "Show Mail project and server status.", "pocketcontext-mail status"},
	"flush":          {"flush", "Flush the working database back to the synced snapshot.", "pocketcontext-mail flush"},
	"recover":        {"recover --keep local|synced", "Resolve a synced database conflict.", "pocketcontext-mail recover --keep local"},
	"backup":         {"backup --out FILE", "Create a sanitized portable backup ZIP.", "pocketcontext-mail backup --out mail-backup.zip"},
	"restore":        {"restore FILE [--owner-email EMAIL]", "Restore a sanitized portable backup ZIP.", "pocketcontext-mail restore mail-backup.zip"},
	"password":       {"password [--password-stdin]", "Change the reader password.", "pocketcontext-mail password"},
	"skill":          {"skill [--agent NAME] [--dir PATH]", "Install the Mail agent skill.", "pocketcontext-mail skill"},
	"whoami":         {"whoami", "Show the signed-in account.", "pocketcontext-mail whoami"},
	"schema":         {"schema", "List SQL-readable tables, columns, and search indexes.", "pocketcontext-mail schema"},
	"sql":            {"sql QUERY", "Run a read-only SQL SELECT.", "pocketcontext-mail sql \"SELECT subject, participants, message_count, last_message_at FROM threads ORDER BY last_message_at DESC LIMIT 20\""},
	"query":          {"query QUERY", "Alias for sql.", "pocketcontext-mail query \"SELECT sender_name, sender_email, sent_at FROM messages ORDER BY sent_at DESC LIMIT 10\""},
	"read":           {"read OP [JSON]", "Call a Mail read operation (overview, thread.list, thread.get, contact.list, contact.get, message.list, search, ingest.runs, token.list, settings.get).", "pocketcontext-mail read overview"},
	"write":          {"write OP [JSON]", "Call a Mail write operation (ingest.batch, thread.note, contact.note, sync.request, token.create, token.revoke).", "pocketcontext-mail write token.create '{\"label\":\"Chrome\"}'"},
	"search":         {"search TERMS [--index messages|threads|contacts] [--limit N]", "Full-text FTS5 search over captured Gmail data.", "pocketcontext-mail search \"invoice\" --index messages --limit 10"},
	"login-code":     {"login-code [--ttl SECONDS]", "Issue a one-time sign-in code.", "pocketcontext-mail login-code"},
	"login":          {"login --url URL [--code-stdin]", "Sign in to a remote Mail server.", "pocketcontext-mail login --url http://127.0.0.1:8111"},
	"logout":         {"logout --url URL", "Log out of a remote Mail server.", "pocketcontext-mail logout --url http://127.0.0.1:8111"},
	"tunnel":         {"tunnel serve | forward", "Run a private tailcat tunnel.", "pocketcontext-mail tunnel serve"},
	"help":           {"help [COMMAND]", "Show usage or help for one command.", "pocketcontext-mail help search"},
}

func wantsHelp(argv []string) bool {
	for _, a := range argv {
		if a == "--help" || a == "-h" {
			return true
		}
	}
	return false
}

func helpTopic(argv []string) (string, error) {
	if len(argv) == 0 {
		return "", nil
	}
	topic := strings.TrimSpace(argv[0])
	if _, ok := commandHelp[topic]; !ok {
		return "", fail(2, "unknown help topic %q", topic)
	}
	return topic, nil
}

func printHelp(topic string) error {
	if topic == "" {
		fmt.Fprint(os.Stdout, Usage)
		return nil
	}
	e, ok := commandHelp[topic]
	if !ok {
		return fail(2, "unknown help topic %q", topic)
	}
	fmt.Fprintf(os.Stdout, "Usage: pocketcontext-mail %s\n\n%s\n\nExample:\n  %s\n", e.usage, e.summary, e.example)
	return nil
}
