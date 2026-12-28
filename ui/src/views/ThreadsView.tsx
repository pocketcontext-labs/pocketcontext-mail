import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  Paperclip,
  Search,
  Star,
  StickyNote,
  X,
} from "lucide-react";
import { attachBottomAnchor, buildHashRoute } from "../kit";
import {
  api,
  buildGmailThreadUrl,
  errorMessage,
  formatFullTimestamp,
  formatShortDate,
  parseAttachments,
  parseJsonStringList,
  type MailMessage,
  type MailThread,
} from "../api";
import Avatar from "../components/Avatar";
import Help, { PageExplainer } from "../Help";

function cleanEmailDisplayText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[ \t]+/, "").replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type ThreadFilter = "all" | "inbox" | "starred" | "archived";

const FILTERS: Array<{ id: ThreadFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "inbox", label: "Inbox" },
  { id: "starred", label: "Starred" },
  { id: "archived", label: "Archived" },
];

export default function ThreadsView({
  selectedThreadId,
  filter,
  highlightedMsgId,
  refreshTick,
  onActiveThreadChange,
}: {
  selectedThreadId?: string;
  filter: ThreadFilter;
  highlightedMsgId?: string;
  refreshTick: number;
  onActiveThreadChange?: (thread: MailThread | null) => void;
}) {
  const [threads, setThreads] = useState<MailThread[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [quickQuery, setQuickQuery] = useState("");
  const [activeThread, setActiveThread] = useState<MailThread | null>(null);
  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [syncNotice, setSyncNotice] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const messagesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    const loadList = async () => {
      try {
        const items = await api.listThreads({ filter, limit: 200 });
        if (!active) return;
        setThreads(items);
        setError("");
      } catch (e) {
        if (active) setError(errorMessage(e));
      } finally {
        if (active) setListLoading(false);
      }
    };
    void loadList();
    return () => {
      active = false;
    };
  }, [filter, refreshTick]);

  useEffect(() => {
    if (!selectedThreadId) {
      setActiveThread(null);
      setMessages([]);
      onActiveThreadChange?.(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    const loadDetail = async () => {
      try {
        const detail = await api.getThread(selectedThreadId);
        if (!active) return;
        setActiveThread(detail.thread);
        setMessages(detail.messages);
        onActiveThreadChange?.(detail.thread);
        setError("");
      } catch (e) {
        if (active) setError(errorMessage(e));
      } finally {
        if (active) setDetailLoading(false);
      }
    };
    void loadDetail();
    return () => {
      active = false;
    };
  }, [selectedThreadId, refreshTick, onActiveThreadChange]);

  useEffect(() => {
    const container = messagesRef.current;
    if (!container || messages.length === 0) return;
    // Email messages can be tall: anchor at the START (top) of the highlighted
    // message or the latest message in the thread instead of the footer.
    const targetId = highlightedMsgId || messages[messages.length - 1]?.id;
    return attachBottomAnchor(container, {
      settleMs: 900,
      targetMessageId: targetId,
      align: "message-start",
    });
  }, [selectedThreadId, messages, highlightedMsgId]);

  const filteredThreads = useMemo(() => {
    const q = quickQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (filter === "inbox" && t.is_archived) return false;
      if (filter === "archived" && !t.is_archived) return false;
      if (filter === "starred" && !t.is_starred) return false;
      if (!q) return true;
      return (
        (t.subject || "").toLowerCase().includes(q) ||
        (t.participants || "").toLowerCase().includes(q) ||
        (t.snippet || "").toLowerCase().includes(q) ||
        (t.notes || "").toLowerCase().includes(q)
      );
    });
  }, [threads, filter, quickQuery]);

  const onOpenInGmail = async (thread: MailThread) => {
    const url = buildGmailThreadUrl(thread);
    setSyncNotice("Priority sync requested — opening thread in Gmail…");
    window.setTimeout(() => setSyncNotice(""), 3200);
    void api
      .requestSync({
        resource_type: "thread",
        resource_id: thread.id,
        thread_key: thread.thread_key,
        gmail_url: url,
      })
      .catch(() => {
        // Non-blocking: still open Gmail even if offline
      });
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const openNoteModal = () => {
    if (!activeThread) return;
    setNoteDraft(activeThread.notes || "");
    setNoteOpen(true);
  };

  const onSaveNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeThread) return;
    setSavingNote(true);
    try {
      const updated = await api.saveThreadNote(activeThread.id, noteDraft.trim());
      const nextNotes = updated?.notes ?? noteDraft.trim();
      setActiveThread((prev) => (prev ? { ...prev, notes: nextNotes } : prev));
      setThreads((prev) =>
        prev.map((t) => (t.id === activeThread.id ? { ...t, notes: nextNotes } : t)),
      );
      setNoteOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingNote(false);
    }
  };

  const filterHref = (nextFilter: ThreadFilter) =>
    buildHashRoute(["threads"], nextFilter === "all" ? undefined : { filter: nextFilter });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-1">
          <span>Threads</span>
          <Help topic="threads" />
        </h1>
        <div className="pc-seg" role="tablist" aria-label="Filter threads">
          {FILTERS.map((f) => (
            <a
              key={f.id}
              href={filterHref(f.id)}
              role="tab"
              aria-selected={filter === f.id}
              className="pc-seg-item no-underline"
            >
              {f.label}
            </a>
          ))}
        </div>
      </div>

      <PageExplainer id="page.threads" topic="threads" />

      {error && (
        <p
          role="alert"
          className="rounded-lg px-3.5 py-2.5 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] m-0"
        >
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <section
          aria-label="Thread list"
          className={`pc-card overflow-hidden lg:col-span-5 flex flex-col ${
            selectedThreadId ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="p-3 border-b border-[var(--pc-border)]">
            <div className="relative">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                placeholder="Filter threads by subject, sender, snippet…"
                className="pc-input pl-8 text-xs"
              />
            </div>
          </div>

          <div className="max-h-[calc(100dvh-16rem)] overflow-y-auto divide-y divide-[var(--pc-border)]">
            {listLoading && threads.length === 0 ? (
              <p className="p-4 text-sm text-[var(--pc-text-muted)] m-0">Loading threads…</p>
            ) : filteredThreads.length === 0 ? (
              <p className="p-6 text-sm text-[var(--pc-text-muted)] text-center m-0">
                No matching threads in this view.
              </p>
            ) : (
              filteredThreads.map((thread) => {
                const isSelected = thread.id === selectedThreadId;
                const labels = parseJsonStringList(thread.labels_json);
                const href = buildHashRoute(
                  ["threads", thread.id],
                  filter === "all" ? undefined : { filter },
                );
                return (
                  <a
                    key={thread.id}
                    href={href}
                    className={`block p-3.5 no-underline transition-colors ${
                      isSelected
                        ? "bg-[var(--pc-accent-soft)]"
                        : "hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-sm font-medium text-[var(--pc-text)] truncate flex items-center gap-1.5">
                        {thread.is_starred && (
                          <Star
                            size={13}
                            className="text-[var(--pc-warn)] fill-current shrink-0"
                            aria-label="Starred"
                          />
                        )}
                        <span className="truncate">{thread.subject || "(no subject)"}</span>
                      </div>
                      <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0 tabular-nums">
                        {formatShortDate(thread.last_message_at)}
                      </span>
                    </div>

                    <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)]">
                      <span className="truncate">{thread.participants || "Unknown sender"}</span>
                      <span className="pc-chip pc-chip--neutral shrink-0">
                        {thread.message_count || 1} {thread.message_count === 1 ? "msg" : "msgs"}
                      </span>
                    </div>

                    {thread.snippet && (
                      <p className="mt-1 mb-0 text-xs text-[var(--pc-text-muted)] line-clamp-2">
                        {thread.snippet}
                      </p>
                    )}

                    {(labels.length > 0 || thread.is_archived || thread.notes) && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {thread.is_archived && (
                          <span className="pc-chip pc-chip--neutral">
                            <Archive size={10} /> Archived
                          </span>
                        )}
                        {thread.notes && (
                          <span className="pc-chip pc-chip--info">
                            <StickyNote size={10} /> Note
                          </span>
                        )}
                        {labels.slice(0, 3).map((lbl) => (
                          <span key={lbl} className="pc-chip pc-chip--accent">
                            {lbl}
                          </span>
                        ))}
                      </div>
                    )}
                  </a>
                );
              })
            )}
          </div>
        </section>

        <section
          aria-label="Thread detail"
          className={`pc-card lg:col-span-7 flex flex-col overflow-hidden min-h-[26rem] max-h-[calc(100dvh-13rem)] ${
            selectedThreadId ? "flex" : "hidden lg:flex"
          }`}
        >
          {!selectedThreadId ? (
            <div className="flex-1 grid place-items-center p-8 text-center text-sm text-[var(--pc-text-muted)]">
              Select a thread on the left to read its chronological messages.
            </div>
          ) : detailLoading && !activeThread ? (
            <div className="flex-1 grid place-items-center p-8 text-sm text-[var(--pc-text-muted)]">
              Loading thread…
            </div>
          ) : !activeThread ? (
            <div className="flex-1 grid place-items-center p-8 text-sm text-[var(--pc-text-muted)]">
              Thread not found.
            </div>
          ) : (
            <>
              <header className="p-4 border-b border-[var(--pc-border)] space-y-2.5 shrink-0">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <a
                      href={filterHref(filter)}
                      className="pc-btn pc-btn--ghost pc-btn--icon lg:hidden"
                      aria-label="Back to thread list"
                    >
                      <ArrowLeft size={16} />
                    </a>
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold text-[var(--pc-text)] m-0 break-words">
                        {activeThread.subject || "(no subject)"}
                      </h2>
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5 truncate">
                        {activeThread.participants}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                      onClick={openNoteModal}
                    >
                      <StickyNote size={14} />
                      <span>{activeThread.notes ? "Edit note" : "Add note"}</span>
                    </button>
                    <button
                      type="button"
                      className="pc-btn pc-btn--primary pc-btn--sm"
                      onClick={() => void onOpenInGmail(activeThread)}
                    >
                      <span>Open in Gmail</span>
                      <ExternalLink size={13} />
                    </button>
                    <Help topic="gmail_sync" />
                  </div>
                </div>

                {syncNotice && (
                  <div
                    role="status"
                    className="rounded-lg px-3 py-1.5 text-xs bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]"
                  >
                    {syncNotice}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="pc-chip pc-chip--neutral">
                    {messages.length} {messages.length === 1 ? "message" : "messages"}
                  </span>
                  {activeThread.is_starred && (
                    <span className="pc-chip pc-chip--warn">
                      <Star size={11} className="fill-current" /> Starred
                    </span>
                  )}
                  {activeThread.is_archived && (
                    <span className="pc-chip pc-chip--neutral">
                      <Archive size={11} /> Archived
                    </span>
                  )}
                  {parseJsonStringList(activeThread.labels_json).map((lbl) => (
                    <span key={lbl} className="pc-chip pc-chip--accent">
                      {lbl}
                    </span>
                  ))}
                </div>

                {activeThread.notes && (
                  <div className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-info-soft)] px-3 py-2 text-xs text-[var(--pc-text)]">
                    <strong className="font-semibold text-[var(--pc-info)]">Private note:</strong>{" "}
                    {activeThread.notes}
                  </div>
                )}
              </header>

              <div ref={messagesRef} className="flex-1 overflow-y-auto p-4 space-y-3.5">
                {messages.length === 0 ? (
                  <p className="text-sm text-[var(--pc-text-muted)] text-center py-6 m-0">
                    No messages stored for this thread yet. Click Open in Gmail to sync full messages.
                  </p>
                ) : (
                  messages.map((msg) => {
                    const recipients = parseJsonStringList(msg.recipients_json);
                    const attachments = parseAttachments(msg.attachments_json);
                    const isHighlighted = Boolean(highlightedMsgId && msg.id === highlightedMsgId);
                    return (
                      <article
                        key={msg.id}
                        data-message-id={msg.id}
                        className={`rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3 ${
                          isHighlighted ? "mail-msg-highlight" : ""
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Avatar
                              src={msg.sender_avatar_data}
                              name={msg.sender_name}
                              email={msg.sender_email}
                              size={34}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-sm font-semibold text-[var(--pc-text)] truncate">
                                  {msg.sender_name || msg.sender_email || "Unknown sender"}
                                </span>
                                {msg.is_from_me && (
                                  <span className="pc-chip pc-chip--accent">You</span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--pc-text-muted)] truncate">
                                {msg.sender_email}
                                {recipients.length > 0 ? ` → ${recipients.join(", ")}` : ""}
                              </div>
                            </div>
                          </div>
                          <time className="text-[11px] text-[var(--pc-text-muted)] shrink-0 tabular-nums">
                            {formatFullTimestamp(msg.sent_at)}
                          </time>
                        </div>

                        <div className="text-sm leading-relaxed text-[var(--pc-text)] whitespace-pre-wrap break-words">
                          {cleanEmailDisplayText(msg.body) || "(empty message body)"}
                        </div>

                        {msg.quoted_body?.trim() && (
                          <details className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] px-3 py-2 text-xs">
                            <summary className="cursor-pointer font-medium text-[var(--pc-text-muted)] flex items-center gap-1 select-none">
                              <ChevronDown size={13} aria-hidden="true" />
                              <span>Quoted reply</span>
                            </summary>
                            <pre className="mt-2 mb-0 whitespace-pre-wrap break-words font-sans text-[var(--pc-text-muted)] leading-relaxed">
                              {cleanEmailDisplayText(msg.quoted_body)}
                            </pre>
                          </details>
                        )}

                        {attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {attachments.map((att, idx) => (
                              <span key={`${att.name}-${idx}`} className="pc-chip pc-chip--neutral">
                                <Paperclip size={11} aria-hidden="true" />
                                <span>{att.name}</span>
                                {att.size && (
                                  <span className="opacity-75">({att.size})</span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {noteOpen && activeThread && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="thread-note-title"
          onClick={() => setNoteOpen(false)}
        >
          <div className="pc-dialog-content space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2">
              <h3 id="thread-note-title" className="text-base font-semibold m-0">
                Private Thread Note
              </h3>
              <button
                type="button"
                className="pc-btn pc-btn--ghost pc-btn--icon"
                aria-label="Close note dialog"
                onClick={() => setNoteOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Notes are private to PocketContext Mail and searchable by you and approved AI tools.
            </p>
            <form onSubmit={onSaveNote} className="space-y-3">
              <textarea
                rows={5}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Add context, follow-ups, or links for this thread…"
                className="pc-textarea"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                  onClick={() => setNoteOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingNote}
                  className="pc-btn pc-btn--primary pc-btn--sm"
                >
                  {savingNote ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
