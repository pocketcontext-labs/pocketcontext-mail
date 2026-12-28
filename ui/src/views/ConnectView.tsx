import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, Plug, Plus, Shield, Trash2, X } from "lucide-react";
import { api, errorMessage, formatFullTimestamp, type MailTokenMeta } from "../api";
import Help, { PageExplainer } from "../Help";

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="pc-btn pc-btn--secondary pc-btn--sm"
      onClick={() => {
        void navigator.clipboard
          .writeText(value)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          })
          .catch(() => {});
      }}
    >
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

export default function ConnectView({ refreshTick }: { refreshTick: number }) {
  const [tokens, setTokens] = useState<MailTokenMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [newTokenLabel, setNewTokenLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [mintedToken, setMintedToken] = useState<{ label: string; value: string } | null>(null);
  const [redirectText, setRedirectText] = useState("");
  const [savingRedirects, setSavingRedirects] = useState(false);
  const [savedRedirects, setSavedRedirects] = useState(false);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8111";

  const loadData = useCallback(async () => {
    try {
      const [tokList, settings] = await Promise.all([
        api.listTokens(),
        api.getSettings(),
      ]);
      setTokens(tokList);
      setRedirectText((settings.mcp_redirect_exceptions || []).join("\n"));
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const onSaveRedirects = async (e: FormEvent) => {
    e.preventDefault();
    setSavingRedirects(true);
    setSavedRedirects(false);
    setError("");
    try {
      const list = redirectText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const res = await api.setMcpRedirectExceptions(list);
      setRedirectText((res.mcp_redirect_exceptions || []).join("\n"));
      setSavedRedirects(true);
      window.setTimeout(() => setSavedRedirects(false), 2400);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingRedirects(false);
    }
  };

  const onCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError("");
    try {
      const label = newTokenLabel.trim() || "Chrome Extension";
      const res = await api.createToken(label);
      setMintedToken({ label, value: res.token || "" });
      setNewTokenLabel("");
      const updated = await api.listTokens().catch(() => tokens);
      setTokens(updated);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const onRevokeToken = async (id: string) => {
    setError("");
    try {
      await api.revokeToken(id);
      setTokens((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, active: false, revoked_at: new Date().toISOString() } : t,
        ),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const activeCount = tokens.filter((t) => t.active && !t.revoked_at).length;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-2">
          <Plug size={20} className="text-[var(--pc-accent)]" aria-hidden="true" />
          <span>Chrome &amp; MCP</span>
          <Help topic="connect" />
        </h1>
      </div>

      <PageExplainer id="page.connect" topic="connect" />

      {error && (
        <div role="alert" className="pc-alert pc-alert--danger">
          {error}
        </div>
      )}

      {/* Remote MCP Server */}
      <section className="pc-card p-6 space-y-4" aria-label="Remote MCP Server">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1">
              <span>Remote MCP Server</span>
              <Help topic="connect" />
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
              Connect Claude, Cursor, ChatGPT, or any MCP-compatible assistant to search, query,
              and annotate your Gmail archive over OAuth.
            </p>
          </div>
          <span className="pc-chip pc-chip--accent">
            <Shield size={11} aria-hidden="true" />
            <span>OAuth 2.1 + PKCE</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-xs truncate">
            {origin}/mcp
          </code>
          <CopyButton value={`${origin}/mcp`} label="Copy MCP URL" />
        </div>

        <p className="text-xs text-[var(--pc-text-muted)] m-0">
          Available tools: <code>mail_read</code>, <code>mail_write</code>,{" "}
          <code>mail_search</code>, <code>mail_schema</code>, <code>mail_query</code>.
        </p>

        <form
          onSubmit={onSaveRedirects}
          className="space-y-2 pt-3 border-t border-[var(--pc-border)]"
        >
          <label
            htmlFor="mcp-redirect-exceptions"
            className="block text-xs font-medium text-[var(--pc-text-muted)]"
          >
            MCP OAuth Redirect URI Exceptions (one URL per line, optional)
          </label>
          <textarea
            id="mcp-redirect-exceptions"
            rows={2}
            value={redirectText}
            onChange={(e) => setRedirectText(e.target.value)}
            placeholder="https://claude.ai/api/mcp/auth_callback"
            className="pc-textarea font-mono text-xs"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={savingRedirects}
              className="pc-btn pc-btn--secondary pc-btn--sm"
            >
              {savingRedirects ? "Saving…" : "Save redirect exceptions"}
            </button>
            {savedRedirects && (
              <span role="status" className="text-xs text-[var(--pc-accent)] font-medium">
                Saved
              </span>
            )}
          </div>
        </form>
      </section>

      {/* Write-Only Chrome Ingest Tokens */}
      <section className="pc-card p-6 space-y-4" aria-label="Write-Only Chrome Ingest Tokens">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1.5">
              <KeyRound size={16} className="text-[var(--pc-accent)]" aria-hidden="true" />
              <span>Write-Only Chrome Ingest Tokens</span>
              <Help topic="tokens" />
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
              Tokens (<code>mail_ing_…</code>) can only push passive Gmail captures to{" "}
              <code>/api/ingest/batch</code>, check <code>/api/ingest/ping</code>, and poll
              PII-free watermarks and sync requests. They cannot read your archive, run SQL, or
              appear in portable backups.
            </p>
          </div>
          <span className="pc-chip pc-chip--neutral">
            {activeCount} active
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[var(--pc-text-muted)]">
            Server URL (for Chrome Extension)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-xs text-[var(--pc-accent)] font-mono truncate">
              {origin}
            </code>
            <CopyButton value={origin} label="Copy URL" />
          </div>
        </div>

        <form onSubmit={onCreateToken} className="flex flex-wrap gap-2">
          <input
            type="text"
            value={newTokenLabel}
            onChange={(e) => setNewTokenLabel(e.target.value)}
            placeholder="Token label (e.g. Work Chrome)"
            aria-label="Token label"
            className="pc-input flex-1 min-w-[200px]"
          />
          <button type="submit" disabled={creating} className="pc-btn pc-btn--primary">
            <Plus size={15} aria-hidden="true" />
            <span>{creating ? "Generating…" : "Generate Ingest Token"}</span>
          </button>
        </form>

        {mintedToken && (
          <div
            role="status"
            className="rounded-lg border border-[var(--pc-accent)]/40 bg-[var(--pc-accent-soft)] p-4 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <strong className="text-xs text-[var(--pc-accent)]">
                New token for &ldquo;{mintedToken.label}&rdquo; — copy now, shown once!
              </strong>
              <button
                type="button"
                className="pc-btn pc-btn--ghost pc-btn--icon"
                onClick={() => setMintedToken(null)}
                aria-label="Dismiss token reveal"
              >
                <X size={14} />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[220px] px-3 py-2 rounded-md bg-[var(--pc-surface)] border border-[var(--pc-border)] text-xs break-all">
                {mintedToken.value}
              </code>
              <CopyButton value={mintedToken.value} label="Copy token" />
            </div>
          </div>
        )}

        {loading && tokens.length === 0 ? (
          <p className="text-sm text-[var(--pc-text-muted)] m-0">Loading tokens…</p>
        ) : tokens.length === 0 ? (
          <p className="text-sm text-[var(--pc-text-muted)] m-0">
            No ingest tokens yet. Generate one above for the Chrome extension.
          </p>
        ) : (
          <div className="divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-lg overflow-hidden">
            {tokens.map((tok) => {
              const isActive = tok.active && !tok.revoked_at;
              return (
                <div
                  key={tok.id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-[var(--pc-surface)]"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-[var(--pc-text)]">
                        {tok.label || "Chrome Extension"}
                      </span>
                      <span
                        className={`pc-chip ${
                          isActive ? "pc-chip--accent" : "pc-chip--danger"
                        }`}
                      >
                        {isActive ? "Active" : "Revoked"}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0">
                      {tok.token_prefix}… ·{" "}
                      {tok.last_used_at
                        ? `Last used ${formatFullTimestamp(tok.last_used_at)}`
                        : "Never used"}
                    </p>
                  </div>
                  {isActive && (
                    <button
                      type="button"
                      className="pc-btn pc-btn--danger-soft pc-btn--sm"
                      onClick={() => void onRevokeToken(tok.id)}
                      aria-label={`Revoke ${tok.label || tok.token_prefix}`}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Revoke</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Chrome Extension Unpacked Setup */}
      <section className="pc-card p-6 space-y-3" aria-label="Chrome Extension Setup">
        <h2 className="text-base font-semibold m-0">Passive Chrome Extension Setup</h2>
        <ol className="text-sm text-[var(--pc-text-muted)] space-y-2 pl-5 m-0 leading-relaxed">
          <li>
            Build the extension (<code>cd extension &amp;&amp; pnpm build</code>) and open{" "}
            <code>chrome://extensions</code> with <strong>Developer mode</strong> enabled.
          </li>
          <li>
            Click <strong>Load unpacked</strong> and select the <code>extension/dist</code> folder.
          </li>
          <li>
            Click the PocketContext Mail extension icon, paste your Server URL (<code>{origin}</code>
            ) and an active <code>mail_ing_…</code> token, then click{" "}
            <strong>Test connection</strong>.
          </li>
          <li>
            Use <code>https://mail.google.com</code> normally for 100% passive, read-only capture
            of threads, messages, labels, attachments, and contacts.
          </li>
        </ol>
      </section>
    </div>
  );
}
