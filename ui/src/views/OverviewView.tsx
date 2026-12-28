import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Archive,
  ArrowRight,
  Mail,
  MessageSquare,
  Plug,
  Search,
  Star,
  User,
  Users,
  X,
} from "lucide-react";
import { buildHashRoute, navigateHash } from "../kit";
import {
  api,
  errorMessage,
  formatShortDate,
  parseJsonStringList,
  type GlobalSearchHit,
  type GlobalSearchResponse,
  type MailOverview,
} from "../api";
import Avatar from "../components/Avatar";
import Help, { PageExplainer } from "../Help";
import { HighlightedText } from "./SearchView";

function quickHitHref(hit: GlobalSearchHit): string {
  if (hit.type === "contact") {
    return buildHashRoute(["contacts", hit.id]);
  }
  if (hit.type === "message") {
    return buildHashRoute(["threads", hit.thread_id || hit.id], { msg: hit.id });
  }
  return buildHashRoute(["threads", hit.id]);
}

export default function OverviewView({ refreshTick }: { refreshTick: number }) {
  const [overview, setOverview] = useState<MailOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Quick Global Search state
  const [quickQuery, setQuickQuery] = useState("");
  const [quickType, setQuickType] = useState("");
  const [quickRes, setQuickRes] = useState<GlobalSearchResponse | null>(null);
  const [quickLoading, setQuickLoading] = useState(false);
  const quickSeqRef = useRef(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const ov = await api.getOverview();
        if (!active) return;
        setOverview(ov);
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

  useEffect(() => {
    const q = quickQuery.trim();
    if (!q) {
      setQuickRes(null);
      setQuickLoading(false);
      return;
    }
    const seq = ++quickSeqRef.current;
    setQuickLoading(true);
    const timer = window.setTimeout(() => {
      void api
        .globalSearch({
          query: q,
          types: quickType ? [quickType] : undefined,
          limit: 6,
        })
        .then((res) => {
          if (seq === quickSeqRef.current) setQuickRes(res);
        })
        .catch(() => {
          // non-blocking preview
        })
        .finally(() => {
          if (seq === quickSeqRef.current) setQuickLoading(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [quickQuery, quickType]);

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
      href: buildHashRoute(["search"], { type: "message" }),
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

  const recentRuns = overview?.recent_runs || [];
  const needsSetup = Boolean(overview && (overview.active_tokens ?? 0) === 0);
  const totalQuickTypes = (quickRes?.facets?.types || []).reduce((acc, b) => acc + b.count, 0);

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
        <div role="alert" className="pc-alert pc-alert--danger">
          {error}
        </div>
      )}

      {needsSetup && (
        <div className="pc-alert pc-alert--accent flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Plug size={17} className="shrink-0" aria-hidden="true" />
            <span className="text-xs sm:text-sm">
              Connect the Chrome extension with a write-only ingest token to start passively
              archiving Gmail Web.
            </span>
          </div>
          <a
            href={buildHashRoute(["connect"])}
            className="pc-btn pc-btn--primary pc-btn--sm no-underline shrink-0"
          >
            <span>Set up Chrome &amp; MCP</span>
            <ArrowRight size={13} aria-hidden="true" />
          </a>
        </div>
      )}

      {/* 4 Clickable KPI Cards */}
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

      {/* Quick Global Search Card */}
      <section className="pc-card p-5 space-y-3" aria-label="Quick global search">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-base font-semibold m-0 flex items-center gap-1.5">
            <Search size={16} className="text-[var(--pc-accent)]" aria-hidden="true" />
            <span>Quick Global Search</span>
            <Help topic="search" />
          </h2>
          <a
            href={buildHashRoute(
              ["search"],
              quickQuery.trim() ? { q: quickQuery.trim() } : undefined,
            )}
            className="text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline inline-flex items-center gap-1"
          >
            <span>Open faceted search (⌘K)</span>
            <ArrowRight size={13} aria-hidden="true" />
          </a>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigateHash(
              window,
              ["search"],
              quickQuery.trim() ? { q: quickQuery.trim() } : undefined,
            );
          }}
          className="flex items-center gap-2"
        >
          <div className="relative flex-1">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              placeholder='Search threads, messages, contacts… e.g. from:alice label:Inbox "roadmap"'
              aria-label="Quick global search"
              className="pc-input !pl-9 !pr-8 text-sm"
            />
            {quickQuery && (
              <button
                type="button"
                aria-label="Clear quick search"
                onClick={() => {
                  setQuickQuery("");
                  setQuickType("");
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] cursor-pointer bg-transparent border-0 p-0.5"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <button type="submit" className="pc-btn pc-btn--primary pc-btn--sm h-9 px-4">
            Search
          </button>
        </form>

        {quickQuery.trim() && (
          <div className="space-y-3 pt-1">
            {quickRes && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setQuickType("")}
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border cursor-pointer transition-colors ${
                    quickType === ""
                      ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                      : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                  }`}
                >
                  All ({totalQuickTypes})
                </button>
                {(quickRes.facets?.types || []).map((b) => (
                  <button
                    key={b.value}
                    type="button"
                    onClick={() => setQuickType(quickType === b.value ? "" : b.value)}
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border cursor-pointer transition-colors ${
                      quickType === b.value
                        ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                        : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    {b.label} ({b.count})
                  </button>
                ))}
              </div>
            )}

            {quickLoading && !quickRes ? (
              <p className="text-xs text-[var(--pc-text-muted)] m-0">Searching…</p>
            ) : quickRes && quickRes.hits.length === 0 ? (
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                No matches for &ldquo;{quickQuery.trim()}&rdquo;.
              </p>
            ) : quickRes ? (
              <div className="border border-[var(--pc-border)] rounded-lg divide-y divide-[var(--pc-border)] overflow-hidden">
                {quickRes.hits.map((hit) => {
                  const title =
                    hit.type === "contact"
                      ? hit.display_name || hit.email || "Contact"
                      : hit.subject || "(no subject)";
                  return (
                    <a
                      key={`${hit.type}:${hit.id}`}
                      href={quickHitHref(hit)}
                      className="flex items-start gap-3 p-3 no-underline hover:bg-[var(--pc-surface-subtle)] transition-colors text-inherit"
                    >
                      <div className="shrink-0 pt-0.5">
                        {hit.type === "contact" ? (
                          <Avatar
                            src={hit.avatar_data}
                            name={hit.display_name}
                            email={hit.email}
                            size={30}
                          />
                        ) : hit.type === "message" ? (
                          <Avatar
                            src={hit.sender_avatar_data}
                            name={hit.sender_name}
                            email={hit.sender_email}
                            size={30}
                          />
                        ) : (
                          <span className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]">
                            <Mail size={14} aria-hidden="true" />
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="pc-chip pc-chip--neutral text-[10px] capitalize">
                            {hit.type === "contact" && <User size={10} aria-hidden="true" />}
                            {hit.type === "message" && (
                              <MessageSquare size={10} aria-hidden="true" />
                            )}
                            {hit.type === "thread" && <Mail size={10} aria-hidden="true" />}
                            <span>{hit.type}</span>
                          </span>
                          <span className="text-sm font-medium text-[var(--pc-text)] truncate">
                            <HighlightedText text={title} terms={quickRes.highlight_terms} />
                          </span>
                          {hit.timestamp && (
                            <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] tabular-nums shrink-0">
                              {formatShortDate(hit.timestamp)}
                            </span>
                          )}
                        </div>
                        {hit.snippet && (
                          <p className="text-xs text-[var(--pc-text-muted)] m-0 line-clamp-1">
                            <HighlightedText
                              text={hit.snippet}
                              terms={quickRes.highlight_terms}
                            />
                          </p>
                        )}
                      </div>
                    </a>
                  );
                })}
                {quickRes.total > quickRes.hits.length && (
                  <a
                    href={buildHashRoute(["search"], {
                      q: quickQuery.trim(),
                      ...(quickType ? { type: quickType } : {}),
                    })}
                    className="flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium text-[var(--pc-accent)] hover:bg-[var(--pc-surface-subtle)] no-underline"
                  >
                    <span>See all {quickRes.total.toLocaleString()} results</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </a>
                )}
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Recent Threads */}
      <div className="space-y-5">
        <section className="pc-card p-5 space-y-4" aria-label="Recent threads">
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
              <p className="text-sm font-medium text-[var(--pc-text)] m-0">
                No Gmail threads captured yet
              </p>
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                Configure your Chrome extension in Chrome &amp; MCP and visit Gmail Web to start
                archiving passively.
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
                          {thread.message_count || 1}{" "}
                          {thread.message_count === 1 ? "msg" : "msgs"}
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

        {/* Recent Capture Batches */}
        <section
          className="pc-card p-5 space-y-4"
          aria-label="Recent capture batches"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-base font-semibold m-0 flex items-center gap-1.5">
              <Activity size={16} className="text-[var(--pc-accent)]" aria-hidden="true" />
              <span>Recent Capture Batches</span>
            </h2>
            <a
              href={buildHashRoute(["connect"])}
              className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
            >
              <Plug size={13} aria-hidden="true" />
              <span>Configure Chrome Extension</span>
            </a>
          </div>

          {loading && !overview ? (
            <p className="text-sm text-[var(--pc-text-muted)] m-0 py-4">
              Loading capture batches…
            </p>
          ) : recentRuns.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--pc-border-strong)] p-5 text-center space-y-2">
              <p className="text-sm font-medium text-[var(--pc-text)] m-0">
                No capture batches recorded yet
              </p>
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                Once your Chrome extension is connected, every passive Gmail Web capture batch
                appears here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto border border-[var(--pc-border)] rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] text-[var(--pc-text-muted)]">
                    <th className="py-2 px-3 font-semibold">Surface</th>
                    <th className="py-2 px-3 font-semibold text-right">Upserted</th>
                    <th className="py-2 px-3 font-semibold text-right">Skipped</th>
                    <th className="py-2 px-3 font-semibold text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--pc-border)]">
                  {recentRuns.map((run) => (
                    <tr key={run.id} className="hover:bg-[var(--pc-surface-subtle)]/40">
                      <td className="py-2 px-3">
                        <div className="font-medium text-[var(--pc-text)] capitalize">
                          {run.surface || "inbox"}
                        </div>
                        <div className="text-[11px] text-[var(--pc-text-muted)]">
                          {run.source || "extension"}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-medium text-[var(--pc-text)]">
                        {run.items_upserted}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[var(--pc-text-muted)]">
                        {run.items_skipped}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[var(--pc-text-muted)] whitespace-nowrap">
                        {formatShortDate(run.created)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
