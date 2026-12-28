package mailruntime

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"strings"

	_ "github.com/mattn/go-sqlite3"

	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
	"github.com/pocketcontext-labs/pocketcontext-mail/internal/buildinfo"
)

// CreatePortableBackup writes a sanitized drop-backup/v1 ZIP archive to dstPath.
// Live ingest tokens, transient sync requests, and PocketBase auth secrets are scrubbed.
func CreatePortableBackup(ctx context.Context, dstPath, liveDB, localDir, tempDir string, extraLocal []portablebackup.ExtraFile, maxBytes int64) error {
	return portablebackup.Create(ctx, dstPath, portablebackup.CreateOptions{
		App:          "mail",
		Version:      buildinfo.Version,
		LiveDB:       liveDB,
		LocalDir:     localDir,
		ExcludeLocal: []string{"mail.db", "mail.db-wal", "mail.db-shm"},
		ExtraLocal:   extraLocal,
		MaxBytes:     maxBytes,
		TempDir:      tempDir,
		SanitizeDB:   sanitizeMailBackupDB,
	})
}

// WritePortableBackup streams a sanitized drop-backup/v1 ZIP archive to w.
func WritePortableBackup(ctx context.Context, w io.Writer, liveDB, localDir, tempDir string, maxBytes int64) error {
	return portablebackup.Write(ctx, w, portablebackup.CreateOptions{
		App:          "mail",
		Version:      buildinfo.Version,
		LiveDB:       liveDB,
		LocalDir:     localDir,
		ExcludeLocal: []string{"mail.db", "mail.db-wal", "mail.db-shm"},
		MaxBytes:     maxBytes,
		TempDir:      tempDir,
		SanitizeDB:   sanitizeMailBackupDB,
	})
}

func sanitizeMailBackupDB(ctx context.Context, dbPath string) error {
	if err := portablebackup.ScrubPocketBaseAuthSnapshot(ctx, dbPath); err != nil {
		return err
	}
	u := sqliteuri.File(dbPath)
	u.RawQuery = "_busy_timeout=5000"
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return err
	}
	defer db.Close()

	for _, table := range []string{"ingest_tokens", "sync_requests"} {
		var has int
		if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", table).Scan(&has); err != nil {
			return err
		}
		if has > 0 {
			if _, err := db.ExecContext(ctx, "DELETE FROM "+table); err != nil {
				return fmt.Errorf("scrub %s: %w", table, err)
			}
		}
	}
	return nil
}

// ReconcileRestoredOwner aligns the restored users account with the target owner email
// and clears any stale ingest tokens or sync requests.
func ReconcileRestoredOwner(ctx context.Context, dbPath, ownerEmail string, _ bool, _ bool) error {
	ownerEmail = strings.TrimSpace(ownerEmail)
	if ownerEmail == "" {
		return nil
	}
	u := sqliteuri.File(dbPath)
	u.RawQuery = "_busy_timeout=5000"
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return err
	}
	defer db.Close()

	var hasUsers int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='users'").Scan(&hasUsers); err != nil {
		return err
	}
	if hasUsers > 0 {
		if _, err := db.ExecContext(ctx, "UPDATE users SET email = ? WHERE id = (SELECT id FROM users ORDER BY created ASC LIMIT 1)", ownerEmail); err != nil {
			return fmt.Errorf("reconcile owner email: %w", err)
		}
	}
	for _, table := range []string{"ingest_tokens", "sync_requests"} {
		var has int
		if err := db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", table).Scan(&has); err == nil && has > 0 {
			_, _ = db.ExecContext(ctx, "DELETE FROM "+table)
		}
	}
	return nil
}
