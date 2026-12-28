import { useEffect, useState, type FormEvent } from "react";
import {
  Archive,
  Check,
  Copy,
  KeyRound,
  Mail,
  MessageSquare,
  Plus,
  Star,
  Trash2,
  Users,
} from "lucide-react";
import { buildHashRoute } from "@pocketcontext/ui-kit";
import {
  api,
  errorMessage,
  formatShortDate,
  parseJsonStringList,
  type MailOverview,
  type MailTokenMeta,
} from "../api";
import Help, { PageExplainer } from "../Help";

export default function OverviewView({ refreshTick }: { refreshTick: number }) {
  const [overview, setOverview] = useState<MailOverview | null>(null);
  const [tokens, setTokens] = useState<MailTokenMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tokenLabel, setTokenLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [ov, tokList] = await Promise.all([
          api.getOverview(),
          api.listTokens().catch(() => [] as MailTokenMeta[]),
        ]);
        if (!active) return;
        setOverview(ov);
        setTokens(tokList);
        setError("");
      } catch (e) {
        if (active) setError(errorMessage(e));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [refreshTick]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? "" : prev)), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const onCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError("");
    try {
      const label = tokenLabel.trim() || "Chrome Extension";
      const res = await api.createToken(label);
      setCreatedToken(res.token || "");
      setTokenLabel("");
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
        prev.map((t) => (t.id === id ? { ...t, active: false, revoked_at: new Date().toISOString() } : t)),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const serverUrl = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8111";

  const stats = [
    {
      label: "Threads",
      value: overview?.threads ?? 0,
      href: buildHashRoute(["threads"]),
      icon: Mail,
    },
    {
      label: "Messages",
      value: overview?.messages ?? 0,
      href: buildHashRoute(["search"]),
      icon: MessageSquare,
    },
    {
      label: "Contacts",
      value: overview?.contacts ?? 0,
      href: buildHashRoute(["contacts"]),
      icon: Users,
    },
    {
      label: "Archived",
      value: overview?.archived ?? 0,
      href: buildHashRoute(["threads"], { filter: "archived" }),
      icon: Archive,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-1">
          <span>Overview</span>
          <Help topic="overview" />
        </h1>
      </div>

      <PageExplainer id="page.overview" topic="overview" />

      {error && (
        <p
          role="alert"
          className="rounded-lg px-3.5 py-2.5 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] m-0"
        >
          {error}
        </p>
      )}

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5" aria-label="Archive statistics">
        {stats.map((item) => {
          const Icon = item.icon;
          return (
            <a
              key={item.label}
              href={item.href}
              className="pc-card p-4 flex flex-col gap-2 no-underline hover:border-[var(--pc-accent)] transition-colors"
            >
              <div className="flex items-center justify-between text-[var(--pc-text-muted)]">
                <span className="text-xs font-medium uppercase tracking-wider">{item.label}</span>
                <Icon size={16} aria-hidden="true" />
              </div>
              <div className="text-2xl font-semibold tabular-nums text-[var(--pc-text)]">
                {loading && !overview ? "—" : item.value.toLocaleString()}
              </div>
            </a>
          );
        })}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="pc-card p-5 space-y-4 lg:col-span-7" aria-label="Recent threads">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold m-0 flex items-center gap-1">
              <span>Recent Threads</span>
              <Help topic="threads" />
            </h2>
            <a
              href={buildHashRoute(["threads"])}
              className="text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline"
            >
              View all threads
            </a>
          </div>

          {loading && !overview ? (
            <p className="text-sm text-[var(--pc-text-muted)] m-0 py-4">Loading recent threads…</p>
          ) : !overview?.recent_threads.length ? (
            <div className="rounded-lg border border-dashed border-[var(--pc-border-strong)] p-5 text-center space-y-1.5">
              <p className="text-sm font-medium text-[var(--pc-text)] m-0">No Gmail threads captured yet</p>
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                Create an extension token on the right and visit Gmail Web in Chrome to start archiving passively.
              </p>
            </div>
          ) : (
            <ul className="list-none p-0 m-0 divide-y divide-[var(--pc-border)]">
              {overview.recent_threads.map((thread) => {
                const labels = parseJsonStringList(thread.labels_json);
                return (
                  <li key={thread.id}>
                    <a
                      href={buildHashRoute(["threads", thread.id])}
                      className="flex flex-col gap-1 py-3 px-2 -mx-2 rounded-lg no-underline hover:bg-[var(--pc-surface-subtle)] transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-[var(--pc-text)] truncate flex items-center gap-1.5">
                          {thread.is_starred && (
                            <Star
                              size={13}
                              className="text-[var(--pc-warn)] fill-current shrink-0"
                              aria-label="Starred"
                            />
                          )}
                          <span className="truncate">{thread.subject || "(no subject)"}</span>
                        </span>
                        <span className="text-xs text-[var(--pc-text-muted)] shrink-0 tabular-nums">
                          {formatShortDate(thread.last_message_at)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)]">
                        <span className="truncate">
                          {thread.participants || "Unknown sender"}
                          {thread.snippet ? ` — ${thread.snippet}` : ""}
                        </span>
                        <span className="pc-chip pc-chip--neutral shrink-0">
                          {thread.message_count || 1} {thread.message_count === 1 ? "msg" : "msgs"}
                        </span>
                      </div>
                      {labels.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {labels.slice(0, 4).map((lbl) => (
                            <span key={lbl} className="pc-chip pc-chip--accent">
                              {lbl}
                            </span>
                          ))}
                        </div>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="pc-card p-5 space-y-4 lg:col-span-5" aria-label="Chrome extension setup">
          <div className="space-y-1">
            <h2 className="text-base font-semibold m-0 flex items-center gap-1">
              <KeyRound size={16} className="text-[var(--pc-accent)]" aria-hidden="true" />
              <span>Extension Setup</span>
              <Help topic="tokens" />
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Generate a write-only token for the PocketContext Mail Chrome extension.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
              Server URL
            </label>
            <div className="flex items-center gap-2">
              <input type="text" readOnly value={serverUrl} className="pc-input font-mono text-xs" />
              <button
                type="button"
                className="pc-btn pc-btn--secondary pc-btn--sm"
                onClick={() => void copyText("server", serverUrl)}
              >
                {copiedKey === "server" ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedKey === "server" ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>

          <form onSubmit={onCreateToken} className="flex items-center gap-2">
            <input
              type="text"
              value={tokenLabel}
              onChange={(e) => setTokenLabel(e.target.value)}
              placeholder="Token label (e.g. Work Chrome)"
              className="pc-input text-xs"
            />
            <button type="submit" disabled={creating} className="pc-btn pc-btn--primary pc-btn--sm">
              <Plus size={14} />
              <span>{creating ? "Creating…" : "Create"}</span>
            </button>
          </form>

          {createdToken && (
            <div
              role="status"
              className="rounded-lg border border-[var(--pc-accent)] bg-[var(--pc-accent-soft)] p-3 space-y-2"
            >
              <div className="text-xs font-semibold text-[var(--pc-accent)]">
                New ingest token (shown once — copy now):
              </div>
              <div className="flex items-center gap-2">
                <code className="text-xs break-all flex-1 text-[var(--pc-text)]">{createdToken}</code>
                <button
                  type="button"
                  className="pc-btn pc-btn--primary pc-btn--sm"
                  onClick={() => void copyText("new-token", createdToken)}
                >
                  {copiedKey === "new-token" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedKey === "new-token" ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--pc-text-muted)]">
              Ingest Tokens ({tokens.filter((t) => t.active && !t.revoked_at).length} active)
            </div>
            {tokens.length === 0 ? (
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                No tokens created yet.
              </p>
            ) : (
              <ul className="list-none p-0 m-0 space-y-2">
                {tokens.map((tok) => {
                  const revoked = !tok.active || Boolean(tok.revoked_at);
                  return (
                    <li
                      key={tok.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--pc-border)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--pc-text)] truncate">
                          {tok.label || "Chrome Extension"}
                        </div>
                        <div className="text-[var(--pc-text-muted)] font-mono text-[11px] truncate">
                          {tok.token_prefix}…
                          {tok.last_used_at ? ` · used ${formatShortDate(tok.last_used_at)}` : ""}
                        </div>
                      </div>
                      {revoked ? (
                        <span className="pc-chip pc-chip--neutral">Revoked</span>
                      ) : (
                        <button
                          type="button"
                          className="pc-btn pc-btn--danger-soft pc-btn--sm"
                          onClick={() => void onRevokeToken(tok.id)}
                          aria-label={`Revoke ${tok.label || tok.token_prefix}`}
                        >
                          <Trash2 size={13} />
                          <span>Revoke</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
