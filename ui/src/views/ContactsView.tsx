import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowLeft, Globe, Mail, Save, Search } from "lucide-react";
import { buildHashRoute } from "../kit";
import {
  api,
  errorMessage,
  formatShortDate,
  type MailContact,
  type MailThread,
} from "../api";
import Avatar from "../components/Avatar";
import Help, { PageExplainer } from "../Help";

export default function ContactsView({
  selectedContactId,
  refreshTick,
  onActiveContactChange,
}: {
  selectedContactId?: string;
  refreshTick: number;
  onActiveContactChange?: (contact: MailContact | null) => void;
}) {
  const [contacts, setContacts] = useState<MailContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedContact, setSelectedContact] = useState<MailContact | null>(null);
  const [linkedThreads, setLinkedThreads] = useState<MailThread[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [savedNotice, setSavedNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const items = await api.listContacts({ limit: 300 });
        if (!active) return;
        setContacts(items);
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
    if (!selectedContactId) {
      setSelectedContact(null);
      setLinkedThreads([]);
      onActiveContactChange?.(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    const loadDetail = async () => {
      try {
        const detail = await api.getContact(selectedContactId);
        if (!active) return;
        setSelectedContact(detail.contact);
        setLinkedThreads(detail.threads);
        setNoteDraft(detail.contact.notes || "");
        onActiveContactChange?.(detail.contact);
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
  }, [selectedContactId, refreshTick, onActiveContactChange]);

  const filteredContacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        (c.display_name || "").toLowerCase().includes(q) ||
        (c.email || "").toLowerCase().includes(q) ||
        (c.domain || "").toLowerCase().includes(q) ||
        (c.notes || "").toLowerCase().includes(q),
    );
  }, [contacts, query]);

  const onSaveNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedContact) return;
    setSavingNote(true);
    setSavedNotice("");
    try {
      const updated = await api.saveContactNote(selectedContact.id, noteDraft.trim());
      const nextNotes = updated?.notes ?? noteDraft.trim();
      setSelectedContact((prev) => (prev ? { ...prev, notes: nextNotes } : prev));
      setContacts((prev) =>
        prev.map((c) => (c.id === selectedContact.id ? { ...c, notes: nextNotes } : c)),
      );
      setSavedNotice("Note saved.");
      window.setTimeout(() => setSavedNotice(""), 2000);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-1">
          <span>Contacts</span>
          <Help topic="contacts" />
        </h1>
        <span className="pc-chip pc-chip--neutral">{contacts.length} contacts</span>
      </div>

      <PageExplainer id="page.contacts" topic="contacts" />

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
          aria-label="Contacts directory"
          className={`pc-card overflow-hidden lg:col-span-5 ${
            selectedContactId ? "hidden lg:block" : "block"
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
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search contacts by name, email, or domain…"
                className="pc-input pl-8 text-xs"
              />
            </div>
          </div>

          <div className="max-h-[calc(100dvh-16rem)] overflow-y-auto divide-y divide-[var(--pc-border)]">
            {loading && contacts.length === 0 ? (
              <p className="p-4 text-sm text-[var(--pc-text-muted)] m-0">Loading contacts…</p>
            ) : filteredContacts.length === 0 ? (
              <p className="p-6 text-sm text-[var(--pc-text-muted)] text-center m-0">
                No matching contacts.
              </p>
            ) : (
              filteredContacts.map((contact) => {
                const isSelected = contact.id === selectedContactId;
                return (
                  <a
                    key={contact.id}
                    href={buildHashRoute(["contacts", contact.id])}
                    className={`flex items-center gap-3 p-3.5 no-underline transition-colors ${
                      isSelected
                        ? "bg-[var(--pc-accent-soft)]"
                        : "hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    <Avatar
                      src={contact.avatar_data}
                      name={contact.display_name}
                      email={contact.email}
                      size={36}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-[var(--pc-text)] truncate">
                        {contact.display_name || contact.email}
                      </div>
                      <div className="text-xs text-[var(--pc-text-muted)] truncate">
                        {contact.email}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="pc-chip pc-chip--neutral">
                        {contact.thread_count || 0}{" "}
                        {contact.thread_count === 1 ? "thread" : "threads"}
                      </span>
                      {contact.domain && (
                        <span className="text-[11px] text-[var(--pc-text-muted)]">
                          {contact.domain}
                        </span>
                      )}
                    </div>
                  </a>
                );
              })
            )}
          </div>
        </section>

        <section
          aria-label="Contact detail"
          className={`pc-card p-5 lg:col-span-7 space-y-5 ${
            selectedContactId ? "block" : "hidden lg:block"
          }`}
        >
          {!selectedContactId ? (
            <p className="text-sm text-[var(--pc-text-muted)] text-center py-10 m-0">
              Select a contact on the left to view threads and private notes.
            </p>
          ) : detailLoading && !selectedContact ? (
            <p className="text-sm text-[var(--pc-text-muted)] text-center py-10 m-0">
              Loading contact…
            </p>
          ) : !selectedContact ? (
            <p className="text-sm text-[var(--pc-text-muted)] text-center py-10 m-0">
              Contact not found.
            </p>
          ) : (
            <>
              <div className="flex items-start gap-3">
                <a
                  href={buildHashRoute(["contacts"])}
                  className="pc-btn pc-btn--ghost pc-btn--icon lg:hidden"
                  aria-label="Back to contacts"
                >
                  <ArrowLeft size={16} />
                </a>
                <Avatar
                  src={selectedContact.avatar_data}
                  name={selectedContact.display_name}
                  email={selectedContact.email}
                  size={52}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 className="text-lg font-semibold text-[var(--pc-text)] m-0 truncate">
                    {selectedContact.display_name || selectedContact.email}
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--pc-text-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <Mail size={12} aria-hidden="true" />
                      {selectedContact.email}
                    </span>
                    {selectedContact.domain && (
                      <span className="pc-chip pc-chip--neutral">
                        <Globe size={11} aria-hidden="true" />
                        {selectedContact.domain}
                      </span>
                    )}
                    <span className="pc-chip pc-chip--accent">
                      {selectedContact.thread_count || linkedThreads.length} threads
                    </span>
                  </div>
                </div>
              </div>

              <form onSubmit={onSaveNote} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="contact-notes"
                    className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)]"
                  >
                    Private Notes
                  </label>
                  {savedNotice && (
                    <span className="text-xs text-[var(--pc-accent)] font-medium">
                      {savedNotice}
                    </span>
                  )}
                </div>
                <textarea
                  id="contact-notes"
                  rows={3}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="Keep private context about this person (searchable in Mail)…"
                  className="pc-textarea text-sm"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingNote}
                    className="pc-btn pc-btn--primary pc-btn--sm"
                  >
                    <Save size={13} />
                    <span>{savingNote ? "Saving…" : "Save notes"}</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)] m-0">
                  Linked Threads ({linkedThreads.length})
                </h3>
                {linkedThreads.length === 0 ? (
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    No threads linked to this contact yet.
                  </p>
                ) : (
                  <ul className="list-none p-0 m-0 divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-xl overflow-hidden">
                    {linkedThreads.map((t) => (
                      <li key={t.id}>
                        <a
                          href={buildHashRoute(["threads", t.id])}
                          className="flex items-center justify-between gap-3 p-3 no-underline hover:bg-[var(--pc-surface-subtle)] transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[var(--pc-text)] truncate">
                              {t.subject || "(no subject)"}
                            </div>
                            <div className="text-xs text-[var(--pc-text-muted)] truncate">
                              {t.snippet}
                            </div>
                          </div>
                          <span className="text-xs text-[var(--pc-text-muted)] shrink-0 tabular-nums">
                            {formatShortDate(t.last_message_at)}
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
