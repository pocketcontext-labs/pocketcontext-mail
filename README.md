# PocketContext Mail

Single-binary personal passive Gmail Web memory archive, FTS5 full-text search engine, remote MCP server, and Chrome MV3 extension built on `pocketcontext-core`.

## Highlights

- **Single binary (`pocketcontext-mail`):** Embedded SQLite + FTS5 search (`contacts`, `threads`, `messages`), PocketBase auth, React reader UI, CLI, and remote MCP OAuth 2.1 (`mail_read`, `mail_write`, `mail_query`, `mail_search`, `mail_schema`).
- **Passive Gmail Web capture:** Chrome MV3 extension sends captured threads, messages, and contacts to `POST /api/ingest/batch` authenticated by revocable write-only `mail_ing_*` tokens (`X-Mail-Ingest-Token`).
- **PII-free enrichment & priority sync:** `GET /api/ingest/enrichment-queue` and `GET /api/ingest/sync-requests` expose only opaque thread watermarks and Gmail URLs without leaking personal email data to write-only tokens.
- **Portable backups & Drop guest:** Supports `drop-backup/v1` sanitized ZIP backups (scrubbing auth secrets, `ingest_tokens`, and `sync_requests`) and Linux/amd64 PocketContext Drop deployment (`mail_drop`).

## Quick Start

```sh
# Build binary
make build

# Initialize a local project
./bin/pocketcontext-mail init

# Open the web reader
./bin/pocketcontext-mail open

# Inspect archive via CLI
./bin/pocketcontext-mail read overview --pretty
./bin/pocketcontext-mail search "invoice" --index messages --pretty
```
