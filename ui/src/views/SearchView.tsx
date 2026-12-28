import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Mail, MessageSquare, Search, User } from "lucide-react";
import { buildHashRoute, navigateHash } from "@pocketcontext/ui-kit";
import { api, errorMessage, formatShortDate, type SearchResult } from "../api";
import Help, { PageExplainer } from "../Help";

type SearchScope = "all" | "messages" | "threads" | "contacts";

const SCOPES: Array<{ id: SearchScope; label: string }> = [
  { id: "all", label: "All" },
  { id: "messages", label: "Messages" },
  { id: "threads", label: "Threads" },
  { id: "contacts", label: "Contacts" },
];

function resultHref(hit: SearchResult): string {
  if (hit.kind === "contact") {
    return buildHashRoute(["contacts", hit.contact_id || hit.id]);
  }
  const threadId = hit.thread_id || hit.id;
  if (hit.kind === "message" || hit.message_id) {
    return buildHashRoute(["threads", threadId], { msg: hit.message_id || hit.id });
  }
  return buildHashRoute(["threads", threadId]);
}

export default function SearchView({
  initialQuery = "",
  refreshTick,
}: {
  initialQuery?: string;
  refreshTick: number;
}) {
  const [input, setInput] = useState(initialQuery);
  const [activeQuery, setActiveQuery] = useState(initialQuery);
  const [scope, setScope] = useState<SearchScope>("all");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setInput(initialQuery);
    setActiveQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const q = activeQuery.trim();
    if (!q) {
      setResults([]);
      setHasSearched(false);
      return;
    }
    let active = true;
    setSearching(true);
    setError("");
    api
      .search(q, scope, 50)
      .then((hits) => {
        if (!active) return;
        setResults(hits);
        setHasSearched(true);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      })
      .finally(() => {
        if (active) setSearching(false);
      });
    return () => {
      active = false;
    };
  }, [activeQuery, scope, refreshTick]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    setActiveQuery(q);
    navigateHash(window, ["search"], q ? { q } : undefined);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-1">
          <span>Search</span>
          <Help topic="search" />
        </h1>
      </div>

      <PageExplainer id="page.search" topic="search" />

      <form onSubmit={onSubmit} className="pc-card p-4 space-y-3">
        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
          <div className="relative flex-1 min-w-[200px]">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Search subjects, message bodies, senders, notes…"
              className="pc-input pl-9"
              autoFocus
            />
          </div>
          <button type="submit" disabled={searching} className="pc-btn pc-btn--primary">
            {searching ? "Searching…" : "Search"}
          </button>
        </div>

        <div className="pc-seg" role="tablist" aria-label="Search scope">
          {SCOPES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={scope === s.id}
              onClick={() => setScope(s.id)}
              className="pc-seg-item"
            >
              {s.label}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <p
          role="alert"
          className="rounded-lg px-3.5 py-2.5 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] m-0"
        >
          {error}
        </p>
      )}

      {hasSearched && (
        <section className="pc-card overflow-hidden" aria-label="Search results">
          <div className="px-4 py-2.5 border-b border-[var(--pc-border)] text-xs text-[var(--pc-text-muted)] flex items-center justify-between">
            <span>
              {results.length} {results.length === 1 ? "result" : "results"} for &ldquo;
              {activeQuery}&rdquo;
            </span>
          </div>

          {results.length === 0 ? (
            <p className="p-6 text-sm text-[var(--pc-text-muted)] text-center m-0">
              No archived emails or contacts matched your search.
            </p>
          ) : (
            <ul className="list-none p-0 m-0 divide-y divide-[var(--pc-border)]">
              {results.map((hit) => {
                const Icon =
                  hit.kind === "contact"
                    ? User
                    : hit.kind === "thread"
                      ? Mail
                      : MessageSquare;
                return (
                  <li key={`${hit.kind}-${hit.id}`}>
                    <a
                      href={resultHref(hit)}
                      className="flex items-start justify-between gap-3 p-4 no-underline hover:bg-[var(--pc-surface-subtle)] transition-colors"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <Icon
                          size={16}
                          className="text-[var(--pc-accent)] shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[var(--pc-text)]">
                              {hit.subject || hit.title || hit.sender_name || hit.sender_email || "Match"}
                            </span>
                            <span className="pc-chip pc-chip--neutral capitalize">{hit.kind}</span>
                          </div>
                          {(hit.sender_name || hit.sender_email) && (
                            <div className="text-xs text-[var(--pc-text-muted)]">
                              {hit.sender_name
                                ? `${hit.sender_name}${hit.sender_email ? ` <${hit.sender_email}>` : ""}`
                                : hit.sender_email}
                            </div>
                          )}
                          {hit.snippet && (
                            <p className="text-xs text-[var(--pc-text-muted)] m-0 line-clamp-2">
                              {hit.snippet}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-xs text-[var(--pc-text-muted)]">
                        {hit.timestamp && (
                          <span className="tabular-nums">{formatShortDate(hit.timestamp)}</span>
                        )}
                        <ArrowRight size={14} aria-hidden="true" />
                      </div>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
