import { useEffect, useId, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Loader2,
  Upload,
  X,
} from "lucide-react";
import { api, errorMessage, type PortableRestoreResult } from "../api";

interface BackupRestoreModalProps {
  open: boolean;
  onClose: () => void;
  onRestored: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function BackupRestoreModal({
  open,
  onClose,
  onRestored,
}: BackupRestoreModalProps) {
  const titleId = useId();
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [restoreResult, setRestoreResult] = useState<PortableRestoreResult | null>(null);

  const busy = downloading || restoring;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  const handleDownload = async () => {
    setDownloadError("");
    setDownloading(true);
    try {
      await api.downloadPortableBackup();
    } catch (err) {
      setDownloadError(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleRestore = async () => {
    if (!selectedFile || restoring) return;
    setRestoreError("");
    setRestoreResult(null);
    setRestoring(true);
    try {
      const result = await api.restorePortableBackup(selectedFile);
      setRestoreResult(result);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      onRestored();
    } catch (err) {
      setRestoreError(errorMessage(err));
    } finally {
      setRestoring(false);
    }
  };

  const tableEntries = restoreResult?.tables
    ? Object.entries(restoreResult.tables).sort(([a], [b]) => a.localeCompare(b))
    : [];

  return (
    <div
      className="pc-dialog-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="pc-dialog-content space-y-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]">
              <Archive size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="m-0 text-base font-semibold text-[var(--pc-text)]">
                Backup &amp; Restore
              </h2>
              <p className="m-0 mt-0.5 text-xs text-[var(--pc-text-muted)]">
                Portable <code className="text-[11px]">drop-backup/v1</code> ZIP archives move
                cleanly between PocketContext Drop and local standalone Mail.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Close backup and restore dialog"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        {/* Download Portable Backup */}
        <section className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="m-0 text-sm font-semibold text-[var(--pc-text)]">
              Download Portable Backup
            </h3>
            <p className="m-0 text-xs text-[var(--pc-text-muted)] leading-relaxed">
              Exports your threads, messages, contacts, and capture history as a sanitized{" "}
              <code>.zip</code> archive. Live sign-in secrets, Chrome ingest tokens, and pending
              sync queues are automatically scrubbed.
            </p>
          </div>
          {downloadError && (
            <div className="pc-alert pc-alert--danger text-xs" role="alert">
              {downloadError}
            </div>
          )}
          <div>
            <button
              type="button"
              className="pc-btn pc-btn--secondary pc-btn--sm"
              disabled={busy}
              onClick={() => void handleDownload()}
            >
              {downloading ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Download size={14} aria-hidden="true" />
              )}
              <span>{downloading ? "Preparing backup…" : "Download Backup (.zip)"}</span>
            </button>
          </div>
        </section>

        {/* Restore from Backup */}
        <section className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="m-0 text-sm font-semibold text-[var(--pc-text)]">
              Restore from Backup
            </h3>
            <p className="m-0 text-xs text-[var(--pc-text-muted)] leading-relaxed">
              Upload a PocketContext Mail portable backup <code>.zip</code> archive (up to 256
              MiB) to restore it directly into this workspace.
            </p>
          </div>

          <div className="pc-alert pc-alert--warn text-xs">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Restoring replaces all threads, messages, contacts, and capture runs in this
              workspace with the archive&apos;s contents. Your current sign-in session, Chrome
              ingest tokens, and MCP settings remain active.
            </span>
          </div>

          <div className="space-y-2">
            <label
              htmlFor={fileInputId}
              className="block text-xs font-medium text-[var(--pc-text)]"
            >
              Backup archive (.zip)
            </label>
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".zip,application/zip"
              disabled={busy}
              className="pc-input text-xs file:mr-3 file:rounded-md file:border-0 file:bg-[var(--pc-surface-subtle)] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-[var(--pc-text)]"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedFile(file);
                setRestoreError("");
              }}
            />
            {selectedFile && (
              <p className="m-0 text-xs text-[var(--pc-text-muted)]">
                Selected: <strong className="text-[var(--pc-text)]">{selectedFile.name}</strong> (
                {formatBytes(selectedFile.size)})
              </p>
            )}
          </div>

          {restoreError && (
            <div className="pc-alert pc-alert--danger text-xs" role="alert">
              {restoreError}
            </div>
          )}

          {restoreResult && (
            <div className="pc-alert pc-alert--accent text-xs flex-col items-stretch gap-2" role="status">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
                <span>
                  Restored {restoreResult.total_rows.toLocaleString()} rows from{" "}
                  {restoreResult.app}
                  {restoreResult.version ? ` v${restoreResult.version}` : ""} archive.
                </span>
              </div>
              {tableEntries.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {tableEntries.map(([tbl, count]) => (
                    <span key={tbl} className="pc-chip pc-chip--neutral">
                      {tbl}: {count.toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              className="pc-btn pc-btn--primary pc-btn--sm"
              disabled={!selectedFile || busy}
              onClick={() => void handleRestore()}
            >
              {restoring ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Upload size={14} aria-hidden="true" />
              )}
              <span>{restoring ? "Restoring…" : "Restore Backup"}</span>
            </button>
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--sm"
              disabled={busy}
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
