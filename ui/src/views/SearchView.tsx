import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Calendar,
  Check,
  Clock,
  Filter,
  Link2,
  Mail,
  MessageSquare,
  Paperclip,
  Search,
  Star,
  StickyNote,
  Tag,
  User,
  X,
} from "lucide-react";
import {
  buildHashRoute,
  clearRecentSearches,
  loadRecentSearches,
  saveRecentSearch,
  splitHighlightSegments,
} from "../kit";
import {
  api,
  errorMessage,
  formatShortDate,
  type GlobalSearchHit,
  type GlobalSearchResponse,
} from "../api";
import Avatar from "../components/Avatar";
import Help, { PageExplainer } from "../Help";

const RECENT_SEARCHES_KEY = "mail_recent_global_searches";

const OPERATOR_CHIPS = [
  { label: '"exact phrase"', insert: '""' },
  { label: "-exclude", insert: "-" },
  { label: "from:", insert: "from:" },
  { label: "label:Inbox", insert: "label:Inbox" },
  { label: "has:attachment", insert: "has:attachment" },
  { label: "is:starred", insert: "is:starred" },
  { label: "has:note", insert: "has:note" },
];

const STARTER_QUERIES = [
  "label:Inbox is:starred",
  "has:attachment",
  "has:note",
  "is:mine type:message",
  "type:contact",
];

type DateOption = "all" | "7d" | "30d" | "90d" | "365d";

interface ParsedSearchState {
  q: string;
  type: string;
  sort: "relevance" | "newest";
  date: DateOption;
  label: string;
  starred: boolean;
  archived: boolean;
  att: boolean;
  notes: boolean;
  mine: boolean;
}

function parseSearchHash(hash: string): ParsedSearchState {
  const idx = hash.indexOf("?");
  const sp = new URLSearchParams(idx >= 0 ? hash.slice(idx + 1) : "");
  const rawDate = sp.get("date") || "all";
  const date: DateOption =
    rawDate === "7d" || rawDate === "30d" || rawDate === "90d" || rawDate === "365d"
      ? rawDate
      : "all";
  return {
    q: sp.get("q") || "",
    type: sp.get("type") || "",
    sort: sp.get("sort") === "newest" ? "newest" : "relevance",
    date,
    label: sp.get("label") || "",
    starred: sp.get("starred") === "1",
    archived: sp.get("archived") === "1",
    att: sp.get("att") === "1",
    notes: sp.get("notes") === "1",
    mine: sp.get("mine") === "1",
  };
}

export function HighlightedText({
  text,
  terms,
  className = "",
}: {
  text?: string;
  terms: string[];
  className?: string;
}) {
  const src = text || "";
  if (!src) return null;
  const segments = splitHighlightSegments(src, terms);
  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.hit ? (
          <mark
            key={idx}
            className="bg-amber-200/80 dark:bg-amber-400/30 text-[var(--pc-text)] rounded px-0.5 font-semibold"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
}

function hitHref(hit: GlobalSearchHit): string {
  if (hit.type === "contact") {
    return buildHashRoute(["contacts", hit.id]);
  }
  if (hit.type === "message") {
    return buildHashRoute(["threads", hit.thread_id || hit.id], { msg: hit.id });
  }
  return buildHashRoute(["threads", hit.id]);
}

function typeLabel(t: string): string {
  switch (t) {
    case "thread":
      return "Thread";
    case "message":
      return "Message";
    case "contact":
      return "Contact";
    default:
      return t;
  }
}

export default function SearchView({
  hash,
  refreshTick,
}: {
  hash: string;
  refreshTick: number;
}) {
  const initial = parseSearchHash(hash);
  const [queryInput, setQueryInput] = useState(initial.q);
  const [typeFilter, setTypeFilter] = useState(initial.type);
  const [sortBy, setSortBy] = useState<"relevance" | "newest">(initial.sort);
  const [dateRange, setDateRange] = useState<DateOption>(initial.date);
  const [labelFilter, setLabelFilter] = useState(initial.label);
  const [starredOnly, setStarredOnly] = useState(initial.starred);
  const [archivedOnly, setArchivedOnly] = useState(initial.archived);
  const [withAttachments, setWithAttachments] = useState(initial.att);
  const [withNotes, setWithNotes] = useState(initial.notes);
  const [fromMe, setFromMe] = useState(initial.mine);

  const [data, setData] = useState<GlobalSearchResponse | null>(null);
  const [hits, setHits] = useState<GlobalSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    loadRecentSearches(RECENT_SEARCHES_KEY),
  );
  const [mobileFacetsOpen, setMobileFacetsOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const p = parseSearchHash(hash);
    setQueryInput(p.q);
    setTypeFilter(p.type);
    setSortBy(p.sort);
    setDateRange(p.date);
    setLabelFilter(p.label);
    setStarredOnly(p.starred);
    setArchivedOnly(p.archived);
    setWithAttachments(p.att);
    setWithNotes(p.notes);
    setFromMe(p.mine);
  }, [hash]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const buildCurrentHash = useCallback(() => {
    const sp = new URLSearchParams();
    if (queryInput.trim()) sp.set("q", queryInput.trim());
    if (typeFilter) sp.set("type", typeFilter);
    if (sortBy && sortBy !== "relevance") sp.set("sort", sortBy);
    if (dateRange && dateRange !== "all") sp.set("date", dateRange);
    if (labelFilter) sp.set("label", labelFilter);
    if (starredOnly) sp.set("starred", "1");
    if (archivedOnly) sp.set("archived", "1");
    if (withAttachments) sp.set("att", "1");
    if (withNotes) sp.set("notes", "1");
    if (fromMe) sp.set("mine", "1");
    const qs = sp.toString();
    return qs ? `#/search?${qs}` : "#/search";
  }, [
    queryInput,
    typeFilter,
    sortBy,
    dateRange,
    labelFilter,
    starredOnly,
    archivedOnly,
    withAttachments,
    withNotes,
    fromMe,
  ]);

  const hasAnyActiveFilter = Boolean(
    queryInput.trim() ||
      typeFilter ||
      (dateRange && dateRange !== "all") ||
      labelFilter ||
      starredOnly ||
      archivedOnly ||
      withAttachments ||
      withNotes ||
      fromMe,
  );

  const executeSearch = useCallback(
    async (offsetVal = 0, append = false) => {
      if (!hasAnyActiveFilter) {
        setData(null);
        setHits([]);
        setLoading(false);
        return;
      }
      const seq = ++seqRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setErr("");
      try {
        const res = await api.globalSearch({
          query: queryInput.trim(),
          types: typeFilter ? [typeFilter] : undefined,
          date: dateRange,
          label: labelFilter || undefined,
          starred: starredOnly,
          archived: archivedOnly,
          with_attachments: withAttachments,
          with_notes: withNotes,
          from_me: fromMe,
          sort: sortBy,
          limit: 30,
          offset: offsetVal,
        });
        if (seq !== seqRef.current) return;
        setData(res);
        setHits((prev) => (append ? [...prev, ...(res.hits || [])] : res.hits || []));
        if (!append && queryInput.trim().length >= 2) {
          setRecentSearches(saveRecentSearch(RECENT_SEARCHES_KEY, queryInput.trim()));
        }
      } catch (e) {
        if (seq !== seqRef.current) return;
        setErr(errorMessage(e));
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      hasAnyActiveFilter,
      queryInput,
      typeFilter,
      dateRange,
      labelFilter,
      starredOnly,
      archivedOnly,
      withAttachments,
      withNotes,
      fromMe,
      sortBy,
    ],
  );

  useEffect(() => {
    const nextHash = buildCurrentHash();
    if (typeof window !== "undefined" && window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
    }
    const timer = window.setTimeout(() => {
      void executeSearch(0, false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [buildCurrentHash, executeSearch, refreshTick]);

  const clearAllFilters = () => {
    setTypeFilter("");
    setDateRange("all");
    setLabelFilter("");
    setStarredOnly(false);
    setArchivedOnly(false);
    setWithAttachments(false);
    setWithNotes(false);
    setFromMe(false);
    setSortBy("relevance");
  };

  const insertOperator = (snippet: string) => {
    const trimmed = queryInput.trim();
    setQueryInput(trimmed ? `${trimmed} ${snippet}` : snippet);
    inputRef.current?.focus();
  };

  const copySearchLink = async () => {
    try {
      const abs = `${window.location.origin}${window.location.pathname}${buildCurrentHash()}`;
      await navigator.clipboard.writeText(abs);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore
    }
  };

  const facets = data?.facets;
  const totalAcrossTypes = (facets?.types || []).reduce((acc, b) => acc + b.count, 0);
  const highlightTerms = data?.highlight_terms || [];

  const dateCountMap: Record<string, number> = {};
  for (const b of facets?.dates || []) {
    dateCountMap[b.value] = b.count;
  }

  const activeChips: Array<{ label: string; onClear: () => void }> = [];
  if (typeFilter) {
    activeChips.push({ label: `Type: ${typeLabel(typeFilter)}`, onClear: () => setTypeFilter("") });
  }
  if (dateRange !== "all") {
    const labels: Record<string, string> = {
      "7d": "Last 7 days",
      "30d": "Last 30 days",
      "90d": "Last 90 days",
      "365d": "Last year",
    };
    activeChips.push({
      label: `Date: ${labels[dateRange] || dateRange}`,
      onClear: () => setDateRange("all"),
    });
  }
  if (labelFilter) {
    activeChips.push({ label: `Label: ${labelFilter}`, onClear: () => setLabelFilter("") });
  }
  if (starredOnly) activeChips.push({ label: "Starred", onClear: () => setStarredOnly(false) });
  if (archivedOnly) activeChips.push({ label: "Archived", onClear: () => setArchivedOnly(false) });
  if (withAttachments) {
    activeChips.push({ label: "With attachments", onClear: () => setWithAttachments(false) });
  }
  if (withNotes) activeChips.push({ label: "With notes", onClear: () => setWithNotes(false) });
  if (fromMe) activeChips.push({ label: "Sent by me", onClear: () => setFromMe(false) });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-1">
          <span>Search</span>
          <Help topic="search" />
        </h1>
      </div>

      <PageExplainer id="page.search" topic="search" />

      {/* Main Search Bar + Operators + Type Pills */}
      <div className="pc-card p-4 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(0, false);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search
              size={15}
              className="text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder='Search emails, threads, contacts… e.g. "Q4 plan" from:alice label:Inbox -newsletter'
              aria-label="Global search"
              className="pc-input !pl-9 !pr-9 w-full text-sm"
            />
            {queryInput && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => setQueryInput("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] cursor-pointer bg-transparent border-0 p-0.5"
              >
                <X size={15} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value === "newest" ? "newest" : "relevance")}
              aria-label="Sort results"
              className="pc-select text-xs h-9 w-auto"
            >
              <option value="relevance">Sort: Relevance</option>
              <option value="newest">Sort: Newest</option>
            </select>
            <button type="submit" className="pc-btn pc-btn--primary pc-btn--sm h-9 px-4">
              Search
            </button>
            <button
              type="button"
              onClick={() => void copySearchLink()}
              title="Copy shareable link for this search"
              className="pc-btn pc-btn--secondary pc-btn--sm h-9"
            >
              {copiedLink ? (
                <Check size={14} className="text-[var(--pc-accent)]" />
              ) : (
                <Link2 size={14} />
              )}
              <span className="hidden md:inline">{copiedLink ? "Copied" : "Link"}</span>
            </button>
          </div>
        </form>

        {/* Operator chips */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--pc-text-muted)]">
          <span className="font-medium mr-0.5">Operators:</span>
          {OPERATOR_CHIPS.map((op) => (
            <button
              key={op.label}
              type="button"
              onClick={() => insertOperator(op.insert)}
              className="font-mono px-2 py-0.5 rounded-md border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 hover:border-[var(--pc-accent)] text-[var(--pc-text)] cursor-pointer transition-colors"
            >
              {op.label}
            </button>
          ))}
          {hasAnyActiveFilter && (
            <button
              type="button"
              onClick={() => setMobileFacetsOpen((v) => !v)}
              className="lg:hidden ml-auto pc-btn pc-btn--secondary pc-btn--sm text-xs"
            >
              <Filter size={13} />
              <span>Facets</span>
            </button>
          )}
        </div>

        {/* Entity-Type Pill Bar */}
        {hasAnyActiveFilter && (
          <div
            className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--pc-border)]"
            role="tablist"
            aria-label="Filter by entity type"
          >
            <button
              type="button"
              role="tab"
              aria-selected={typeFilter === ""}
              onClick={() => setTypeFilter("")}
              className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                typeFilter === ""
                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
              }`}
            >
              All ({totalAcrossTypes.toLocaleString()})
            </button>
            {(facets?.types || [
              { value: "thread", label: "Threads", count: 0 },
              { value: "message", label: "Messages", count: 0 },
              { value: "contact", label: "Contacts", count: 0 },
            ]).map((b) => {
              const active = typeFilter === b.value;
              return (
                <button
                  key={b.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTypeFilter(active ? "" : b.value)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                      : b.count === 0
                        ? "bg-[var(--pc-surface)] text-[var(--pc-text-muted)] border-[var(--pc-border)] opacity-60 hover:opacity-100"
                        : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                  }`}
                >
                  {b.label} ({b.count.toLocaleString()})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Empty Initial State */}
      {!hasAnyActiveFilter && (
        <div className="pc-card p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">
              Search across your entire Gmail archive
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Ranks results across Threads, Messages, and Contacts with live date, label, and
              attribute facets plus centered highlighted snippets.
            </p>
          </div>

          {recentSearches.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-[var(--pc-text-muted)] flex items-center gap-1.5">
                  <Clock size={13} aria-hidden="true" />
                  <span>Recent searches</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearRecentSearches(RECENT_SEARCHES_KEY);
                    setRecentSearches([]);
                  }}
                  className="text-xs text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline cursor-pointer bg-transparent border-0"
                >
                  Clear history
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((rs) => (
                  <button
                    key={rs}
                    type="button"
                    onClick={() => setQueryInput(rs)}
                    className="pc-chip pc-chip--neutral border border-[var(--pc-border)] hover:border-[var(--pc-accent)] cursor-pointer text-xs"
                  >
                    {rs}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--pc-text-muted)]">Try searching</div>
            <div className="flex flex-wrap gap-2">
              {STARTER_QUERIES.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setQueryInput(sample)}
                  className="font-mono text-xs px-2.5 py-1 rounded-lg border border-[var(--pc-border)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/50 text-[var(--pc-text)] cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {err && (
        <div role="alert" className="pc-alert pc-alert--danger">
          {err}
        </div>
      )}

      {/* Faceted Search Workspace */}
      {hasAnyActiveFilter && (
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
          {/* Left Sticky Facets Sidebar */}
          <aside
            aria-label="Search facets"
            className={`${mobileFacetsOpen ? "block" : "hidden"} lg:block pc-card p-4 space-y-5 lg:sticky lg:top-16`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)]">
                Facets
              </span>
              {activeChips.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-xs text-[var(--pc-accent)] hover:underline cursor-pointer bg-transparent border-0"
                >
                  Clear all
                </button>
              )}
            </div>

            {/* Date Facet */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                <Calendar size={13} className="text-[var(--pc-text-muted)]" aria-hidden="true" />
                <span>Date</span>
              </div>
              <div className="space-y-1">
                {(
                  [
                    { id: "all", label: "Any time" },
                    { id: "7d", label: "Last 7 days" },
                    { id: "30d", label: "Last 30 days" },
                    { id: "90d", label: "Last 90 days" },
                    { id: "365d", label: "Last year" },
                  ] as Array<{ id: DateOption; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDateRange(opt.id)}
                    className={`w-full flex items-center justify-between text-xs px-2 py-1 rounded-md cursor-pointer border-0 transition-colors ${
                      dateRange === opt.id
                        ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                        : "bg-transparent text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {opt.id !== "all" && typeof dateCountMap[opt.id] === "number" && (
                      <span className="text-[11px] tabular-nums opacity-75">
                        {dateCountMap[opt.id]}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Labels Facet */}
            {facets && facets.labels.length > 0 && (
              <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
                <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                  <Tag size={13} className="text-[var(--pc-text-muted)]" aria-hidden="true" />
                  <span>Labels</span>
                </div>
                <div className="space-y-0.5 max-h-52 overflow-y-auto">
                  {facets.labels.map((lbl) => {
                    const active = labelFilter.toLowerCase() === lbl.value.toLowerCase();
                    return (
                      <button
                        key={lbl.value}
                        type="button"
                        onClick={() => setLabelFilter(active ? "" : lbl.value)}
                        className={`w-full flex items-center justify-between gap-2 text-xs px-2 py-1 rounded-md cursor-pointer border-0 transition-colors ${
                          active
                            ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                            : "bg-transparent text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                        }`}
                      >
                        <span className="truncate text-left">{lbl.label}</span>
                        <span className="text-[11px] tabular-nums opacity-75 shrink-0">
                          {lbl.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Attributes Facet */}
            <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
              <div className="text-xs font-semibold text-[var(--pc-text)]">Attributes</div>
              {[
                {
                  label: "Starred",
                  checked: starredOnly,
                  toggle: () => setStarredOnly((v) => !v),
                  count: facets?.attributes?.starred,
                },
                {
                  label: "Archived",
                  checked: archivedOnly,
                  toggle: () => setArchivedOnly((v) => !v),
                  count: facets?.attributes?.archived,
                },
                {
                  label: "With attachments",
                  checked: withAttachments,
                  toggle: () => setWithAttachments((v) => !v),
                  count: facets?.attributes?.with_attachments,
                },
                {
                  label: "With notes",
                  checked: withNotes,
                  toggle: () => setWithNotes((v) => !v),
                  count: facets?.attributes?.with_notes,
                },
                {
                  label: "Sent by me",
                  checked: fromMe,
                  toggle: () => setFromMe((v) => !v),
                  count: facets?.attributes?.from_me,
                },
              ].map((attr) => (
                <label
                  key={attr.label}
                  className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text)] py-1 px-1 rounded hover:bg-[var(--pc-surface-subtle)] cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={attr.checked}
                      onChange={attr.toggle}
                      className="accent-[var(--pc-accent)]"
                    />
                    <span className="truncate">{attr.label}</span>
                  </span>
                  {typeof attr.count === "number" && (
                    <span className="text-[11px] text-[var(--pc-text-muted)] tabular-nums">
                      {attr.count}
                    </span>
                  )}
                </label>
              ))}
            </div>
          </aside>

          {/* Right Results Column */}
          <section className="space-y-3 min-w-0" aria-label="Search results">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)] px-1">
              <div>
                {loading ? (
                  <span>Searching archive…</span>
                ) : data ? (
                  <span>
                    Found{" "}
                    <strong className="text-[var(--pc-text)]">
                      {data.total.toLocaleString()}
                    </strong>{" "}
                    result{data.total === 1 ? "" : "s"} in{" "}
                    <strong className="text-[var(--pc-text)]">{data.took_ms} ms</strong>
                  </span>
                ) : null}
              </div>

              {activeChips.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={chip.onClear}
                      className="pc-chip pc-chip--accent text-[11px] inline-flex items-center gap-1 cursor-pointer border-0"
                    >
                      <span>{chip.label}</span>
                      <X size={11} />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="text-[11px] text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline cursor-pointer bg-transparent border-0 ml-1"
                  >
                    Clear all
                  </button>
                </div>
              )}
            </div>

            <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
              {hits.map((hit) => {
                const href = hitHref(hit);
                const title =
                  hit.type === "contact"
                    ? hit.display_name || hit.email || "Contact"
                    : hit.subject || "(no subject)";

                return (
                  <a
                    key={`${hit.type}:${hit.id}`}
                    href={href}
                    className="p-4 hover:bg-[var(--pc-surface-subtle)]/55 transition-colors flex items-start gap-3.5 no-underline text-inherit"
                  >
                    <div className="shrink-0 pt-0.5">
                      {hit.type === "contact" ? (
                        <Avatar
                          src={hit.avatar_data}
                          name={hit.display_name}
                          email={hit.email}
                          size={38}
                        />
                      ) : hit.type === "message" ? (
                        <Avatar
                          src={hit.sender_avatar_data}
                          name={hit.sender_name}
                          email={hit.sender_email}
                          size={38}
                        />
                      ) : (
                        <div className="h-[38px] w-[38px] rounded-full bg-[var(--pc-accent-soft)] border border-[var(--pc-border)] flex items-center justify-center text-[var(--pc-accent)]">
                          <Mail size={16} aria-hidden="true" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="pc-chip pc-chip--neutral text-[10px] uppercase tracking-wider">
                          {hit.type === "message" && (
                            <MessageSquare size={10} aria-hidden="true" />
                          )}
                          {hit.type === "thread" && <Mail size={10} aria-hidden="true" />}
                          {hit.type === "contact" && <User size={10} aria-hidden="true" />}
                          <span>{typeLabel(hit.type)}</span>
                        </span>

                        <span className="font-semibold text-sm text-[var(--pc-text)] break-words">
                          <HighlightedText text={title} terms={highlightTerms} />
                        </span>

                        {hit.is_starred && (
                          <span className="pc-chip pc-chip--warn text-[10px]">
                            <Star size={10} className="fill-current" aria-hidden="true" />
                            <span>Starred</span>
                          </span>
                        )}
                        {hit.is_archived && (
                          <span className="pc-chip pc-chip--neutral text-[10px]">
                            <Archive size={10} aria-hidden="true" />
                            <span>Archived</span>
                          </span>
                        )}
                        {hit.has_attachments && (
                          <span className="pc-chip pc-chip--neutral text-[10px]">
                            <Paperclip size={10} aria-hidden="true" />
                            <span>Attachment</span>
                          </span>
                        )}
                        {hit.is_from_me && (
                          <span className="pc-chip pc-chip--accent text-[10px]">You</span>
                        )}
                        {hit.has_note && (
                          <span className="pc-chip pc-chip--info text-[10px]">
                            <StickyNote size={10} aria-hidden="true" />
                            <span>Note</span>
                          </span>
                        )}
                        {typeof hit.message_count === "number" && hit.type === "thread" && (
                          <span className="pc-chip pc-chip--neutral text-[10px]">
                            {hit.message_count} {hit.message_count === 1 ? "msg" : "msgs"}
                          </span>
                        )}
                        {typeof hit.thread_count === "number" && hit.type === "contact" && (
                          <span className="pc-chip pc-chip--neutral text-[10px]">
                            {hit.thread_count} {hit.thread_count === 1 ? "thread" : "threads"}
                          </span>
                        )}

                        {hit.timestamp && (
                          <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] shrink-0 tabular-nums">
                            {formatShortDate(hit.timestamp)}
                          </span>
                        )}
                      </div>

                      {hit.type === "message" && (hit.sender_name || hit.sender_email) && (
                        <div className="text-xs text-[var(--pc-text-muted)] truncate">
                          <HighlightedText
                            text={
                              hit.sender_name
                                ? `${hit.sender_name}${hit.sender_email ? ` <${hit.sender_email}>` : ""}`
                                : hit.sender_email
                            }
                            terms={highlightTerms}
                          />
                        </div>
                      )}

                      {hit.type === "thread" && hit.participants && (
                        <div className="text-xs text-[var(--pc-text-muted)] truncate">
                          <HighlightedText text={hit.participants} terms={highlightTerms} />
                        </div>
                      )}

                      {hit.type === "contact" && hit.email && (
                        <div className="text-xs text-[var(--pc-text-muted)] truncate">
                          <HighlightedText
                            text={hit.domain ? `${hit.email} · ${hit.domain}` : hit.email}
                            terms={highlightTerms}
                          />
                        </div>
                      )}

                      {hit.snippet && (
                        <p className="text-[13px] text-[var(--pc-text)]/90 leading-relaxed m-0 line-clamp-3">
                          <HighlightedText text={hit.snippet} terms={highlightTerms} />
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-[var(--pc-text-muted)]">
                        {(hit.labels || []).slice(0, 4).map((lbl) => (
                          <span key={lbl} className="pc-chip pc-chip--accent text-[10px]">
                            {lbl}
                          </span>
                        ))}
                        {hit.matched_fields && hit.matched_fields.length > 0 && (
                          <span className="opacity-75">
                            matched: {hit.matched_fields.join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                  </a>
                );
              })}

              {!loading && hits.length === 0 && (
                <div className="p-10 text-center space-y-2">
                  <div className="text-sm font-medium text-[var(--pc-text)]">
                    No matching results
                  </div>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Try broadening your query, clearing a facet filter, or searching across All
                    types.
                  </p>
                  {activeChips.length > 0 && (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="pc-btn pc-btn--secondary pc-btn--sm mt-2"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              )}
            </div>

            {data?.has_more && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void executeSearch(hits.length, true)}
                  className="pc-btn pc-btn--secondary"
                >
                  {loadingMore
                    ? "Loading more…"
                    : `Load more (${Math.max(0, data.total - hits.length).toLocaleString()} remaining)`}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
