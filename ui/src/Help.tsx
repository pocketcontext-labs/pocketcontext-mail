import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Lightbulb } from "lucide-react";
import { guideHash, mailHelpEntries, type HelpTopicId } from "./helpContent";
import { isHelpHidden, setHelpHidden, useHelpPrefs } from "./helpPrefs";

const edge = 8;
const gap = 6;

export default function Help({ topic }: { topic: HelpTopicId }) {
  const entry = mailHelpEntries[topic];
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = button.current?.getBoundingClientRect();
      const box = popover.current?.getBoundingClientRect();
      if (!anchor || !box || !popover.current) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(
        edge,
        Math.min(anchor.left + anchor.width / 2 - box.width / 2, vw - box.width - edge),
      );
      const below = anchor.bottom + gap;
      const above = anchor.top - box.height - gap;
      const preferredTop =
        below + box.height <= vh - edge
          ? below
          : above >= edge
            ? above
            : vh - box.height - edge;
      const top = Math.max(edge, Math.min(preferredTop, vh - box.height - edge));
      popover.current.style.left = `${left}px`;
      popover.current.style.top = `${top}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (root.current?.contains(target) || popover.current?.contains(target))) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const portalTarget = typeof document !== "undefined" ? document.body : null;

  return (
    <span className="pc-help" ref={root}>
      <button
        ref={button}
        type="button"
        className="pc-help-button"
        aria-label={entry.question}
        title={entry.question}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <span aria-hidden="true">?</span>
      </button>
      {open &&
        portalTarget &&
        createPortal(
          <div
            id={id}
            ref={popover}
            className="pc-help-popover"
            role="group"
            aria-label={entry.title}
          >
            <div className="font-semibold text-[var(--pc-text)]">{entry.title}</div>
            <p>{entry.summary}</p>
            {entry.steps?.[0] && (
              <p className="text-[var(--pc-text-muted)]">{entry.steps[0]}</p>
            )}
            <a href={guideHash(topic)} onClick={() => setOpen(false)}>
              Learn more in Guide
            </a>
          </div>,
          portalTarget,
        )}
    </span>
  );
}

export function HideHelp({ id, className }: { id: string; className?: string }) {
  const prefs = useHelpPrefs();
  return (
    <label className={`pc-hide-help${className ? ` ${className}` : ""}`}>
      <input
        type="checkbox"
        checked={isHelpHidden(prefs, id)}
        onChange={(e) => setHelpHidden(id, e.target.checked)}
      />
      <span>Don&apos;t show this again</span>
    </label>
  );
}

export function useHelpShown(id: string): boolean {
  const prefs = useHelpPrefs();
  const decided = useRef<boolean | null>(null);
  const lastReset = useRef(prefs.resetVersion);
  if (lastReset.current !== prefs.resetVersion) {
    lastReset.current = prefs.resetVersion;
    decided.current = !isHelpHidden(prefs, id);
  } else if (decided.current === null && prefs.loaded) {
    decided.current = !isHelpHidden(prefs, id);
  }
  return decided.current ?? false;
}

export function PageExplainer({
  id,
  topic,
  title,
  summary,
}: {
  id: string;
  topic: HelpTopicId;
  title?: string;
  summary?: string;
}) {
  const shown = useHelpShown(id);
  if (!shown) return null;
  const entry = mailHelpEntries[topic];

  return (
    <aside
      className="rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] p-3.5 sm:p-4 flex flex-col gap-2.5"
      aria-label={`About ${title || entry.title}`}
    >
      <div className="flex items-start gap-2.5">
        <Lightbulb size={16} className="text-[var(--pc-accent)] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex flex-col gap-1 min-w-0 text-xs sm:text-sm">
          <strong className="text-[var(--pc-text)] font-semibold">
            {title || `How ${entry.title} works`}
          </strong>
          <p className="m-0 text-[var(--pc-text-muted)] leading-relaxed">
            {summary || entry.summary}
          </p>
          {entry.steps?.[0] && (
            <p className="m-0 text-[var(--pc-text-muted)] leading-relaxed">{entry.steps[0]}</p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-[var(--pc-border)]">
        <HideHelp id={id} />
        <a
          href={guideHash(topic)}
          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline"
        >
          Read in Guide
          <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      </div>
    </aside>
  );
}
