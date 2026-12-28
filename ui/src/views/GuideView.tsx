import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, RotateCcw } from "lucide-react";
import { mailHelpEntries, REQUIRED_HELP_TOPICS, type MailHelpEntry } from "../helpContent";
import { showAllHelp } from "../helpPrefs";

const SECTIONS: Array<{ id: MailHelpEntry["section"]; title: string; subtitle: string }> = [
  {
    id: "workspace",
    title: "Your Archive Workspace",
    subtitle: "Browse, organize, and search everything captured from Gmail Web.",
  },
  {
    id: "gmail",
    title: "Gmail Web Mirror & Sync",
    subtitle: "How threads, archived mail, and priority refreshes stay accurate.",
  },
  {
    id: "setup",
    title: "Setup & Privacy",
    subtitle: "Connecting your Chrome extension safely with write-only tokens.",
  },
];

export default function GuideView({ highlightedTopic }: { highlightedTopic?: string }) {
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    if (!highlightedTopic) return;
    const el = document.getElementById(`guide-topic-${highlightedTopic}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightedTopic]);

  const entries = REQUIRED_HELP_TOPICS.map((id) => mailHelpEntries[id]);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight m-0 flex items-center gap-2">
            <BookOpen size={20} className="text-[var(--pc-accent)]" aria-hidden="true" />
            <span>Guide</span>
          </h1>
          <p className="text-sm text-[var(--pc-text-muted)] m-0">
            Plain-language help for using PocketContext Mail day to day.
          </p>
        </div>

        <button
          type="button"
          className="pc-btn pc-btn--secondary pc-btn--sm"
          onClick={() => {
            showAllHelp();
            setRestored(true);
            window.setTimeout(() => setRestored(false), 2400);
          }}
        >
          <RotateCcw size={13} />
          <span>{restored ? "Tips restored!" : "Restore hidden page tips"}</span>
        </button>
      </div>

      {SECTIONS.map((section) => {
        const items = entries.filter((entry) => entry.section === section.id);
        return (
          <section key={section.id} className="space-y-3" aria-label={section.title}>
            <div>
              <h2 className="text-base font-semibold m-0 text-[var(--pc-text)]">{section.title}</h2>
              <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5">{section.subtitle}</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {items.map((entry) => {
                const isHighlighted = highlightedTopic === entry.id;
                return (
                  <article
                    key={entry.id}
                    id={`guide-topic-${entry.id}`}
                    className={`pc-card p-4 space-y-2.5 flex flex-col justify-between ${
                      isHighlighted ? "mail-msg-highlight" : ""
                    }`}
                  >
                    <div className="space-y-2">
                      <h3 className="text-sm font-semibold m-0 text-[var(--pc-text)]">
                        {entry.title}
                      </h3>
                      <p className="text-xs leading-relaxed text-[var(--pc-text-muted)] m-0">
                        {entry.summary}
                      </p>
                      {entry.steps && entry.steps.length > 0 && (
                        <ol className="m-0 pl-4 space-y-1 text-xs text-[var(--pc-text)]">
                          {entry.steps.map((step, i) => (
                            <li key={i} className="leading-relaxed">
                              {step}
                            </li>
                          ))}
                        </ol>
                      )}
                      {entry.caveat && (
                        <p className="text-xs rounded-lg bg-[var(--pc-surface-subtle)] px-2.5 py-2 text-[var(--pc-text-muted)] m-0">
                          {entry.caveat}
                        </p>
                      )}
                    </div>
                    {entry.href && entry.hrefLabel && (
                      <div className="pt-2 border-t border-[var(--pc-border)]">
                        <a
                          href={entry.href}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline"
                        >
                          <span>{entry.hrefLabel}</span>
                          <ArrowUpRight size={13} aria-hidden="true" />
                        </a>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
