/**
 * Pure ON/OFF full-speed Gmail Web DOM-walker Autopilot logic.
 *
 * Invariants (pocketcontext-mail.spec.yaml):
 * - NO Safe throttle, NO 25/day daily limit.
 * - Uses `shouldSkipUnchangedThread` from `@pocketcontext/ext-kit`:
 *   respects `skipUnchanged`, handles midnight rollover, and NEVER skips
 *   previously-empty threads (`messageCount === 0`).
 * - Immediately trips circuit breaker on Google login / challenge redirects.
 */
import {
  shouldSkipUnchangedThread,
  type LiveThreadSummary,
  type TrackedThreadWatermark,
} from "@pocketcontext/ext-kit";
import type { ExtractedInboxRow } from "./dom";
import type { TrackedThreadsMap } from "./types";

export type AutopilotStatus = "idle" | "running" | "blocked";

export interface AutopilotConfig {
  settleMs: number;
  skipUnchanged: boolean;
  includeAllMail: boolean;
}

export interface AutopilotState {
  status: AutopilotStatus;
  dayKey: string;
  visitedToday: number;
  skippedUnchangedInRun: number;
  visitedKeys: string[];
  skippedKeys: string[];
  tabId: number | null;
  currentThreadLabel: string;
  lastVisitedLabel: string;
  lastActionAt: string;
  lastMessage: string;
  blockedReason: string;
  serverMissingCount: number;
}

export function defaultAutopilotConfig(): AutopilotConfig {
  return {
    settleMs: 900,
    skipUnchanged: true,
    includeAllMail: true,
  };
}

export function defaultAutopilotState(dayKey: string): AutopilotState {
  return {
    status: "idle",
    dayKey,
    visitedToday: 0,
    skippedUnchangedInRun: 0,
    visitedKeys: [],
    skippedKeys: [],
    tabId: null,
    currentThreadLabel: "",
    lastVisitedLabel: "",
    lastActionAt: "",
    lastMessage: "Idle. Walks Gmail threads newest → oldest at full speed until you Stop.",
    blockedReason: "",
    serverMissingCount: 0,
  };
}

export function sanitizeAutopilotConfig(
  partial: Partial<AutopilotConfig>,
  base: AutopilotConfig,
): AutopilotConfig {
  return {
    settleMs:
      typeof partial.settleMs === "number" && Number.isFinite(partial.settleMs)
        ? Math.min(5_000, Math.max(300, Math.floor(partial.settleMs)))
        : base.settleMs,
    skipUnchanged:
      typeof partial.skipUnchanged === "boolean"
        ? partial.skipUnchanged
        : base.skipUnchanged,
    includeAllMail:
      typeof partial.includeAllMail === "boolean"
        ? partial.includeAllMail
        : base.includeAllMail,
  };
}

/**
 * Deterministic lightweight FNV-1a 64-bit-ish hex hash for thread preview
 * comparison (subject + snippet) used by `shouldSkipUnchangedThread`.
 */
export function computeThreadPreviewHash(subject: string, snippet: string): string {
  const normalized = `${(subject || "").trim().toLowerCase()}|${(snippet || "").trim().toLowerCase()}`
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized || normalized === "|") return "";
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function buildLiveThreadSummary(row: ExtractedInboxRow): LiveThreadSummary {
  return {
    key: row.thread.thread_key,
    previewHash: computeThreadPreviewHash(row.thread.subject, row.thread.snippet || ""),
    timeLabel: row.thread.time_label || row.thread.last_message_at || "",
  };
}

export function buildThreadWatermark(
  threadKey: string,
  subject: string,
  snippet: string,
  timeLabel: string,
  messageCount: number,
  syncedAtMs: number = Date.now(),
): TrackedThreadWatermark {
  const previewHash = computeThreadPreviewHash(subject, snippet);
  return {
    fingerprint: `${threadKey}:${previewHash}:${timeLabel}`,
    previewHash,
    timeLabel,
    messageCount,
    syncedAtMs,
  };
}

/**
 * Wraps `@pocketcontext/ext-kit`'s `shouldSkipUnchangedThread` so Gmail
 * Autopilot never skips previously-empty threads (`messageCount === 0`) and
 * stays midnight-safe across relative time labels.
 */
export function decideThreadSkip(
  live: LiveThreadSummary,
  tracked: TrackedThreadWatermark | undefined,
  skipUnchanged: boolean,
  nowMs: number = Date.now(),
): { skip: boolean; reason: string } {
  return shouldSkipUnchangedThread(live, tracked, {
    skipUnchanged,
    skipUnread: false,
    nowMs,
  });
}

/**
 * Selects the next unvisited, changed/new inbox row in DOM order.
 */
export function selectNextInboxRow(
  rows: ExtractedInboxRow[],
  visitedKeys: Set<string>,
  skippedKeys: Set<string>,
  trackedThreads: TrackedThreadsMap,
  skipUnchanged: boolean,
  nowMs: number = Date.now(),
): ExtractedInboxRow | null {
  for (const row of rows) {
    const key = row.thread.thread_key;
    if (!key || visitedKeys.has(key) || skippedKeys.has(key)) continue;

    const live = buildLiveThreadSummary(row);
    const decision = decideThreadSkip(live, trackedThreads[key], skipUnchanged, nowMs);
    if (decision.skip) {
      skippedKeys.add(key);
      continue;
    }
    return row;
  }
  return null;
}

const LOGIN_OR_CHALLENGE_URL_RE =
  /(?:accounts\.google\.com|\/ServiceLogin|\/signin|\/v3\/signin|\/challenge\/|\/AccountChooser|\/CheckCookie|google\.com\/sorry)/i;

/**
 * Detects Google sign-in redirects, 2FA/verification challenges, or session
 * expiration banners that must immediately halt Gmail Autopilot.
 */
export function detectGmailCircuitBreaker(doc: Document, locationHref: string): string | null {
  const href = (locationHref || doc.location?.href || "").trim();
  if (href && LOGIN_OR_CHALLENGE_URL_RE.test(href)) {
    return "Circuit breaker: Google login or security challenge URL detected.";
  }

  if (doc.querySelector('form[action*="signin" i], form[action*="ServiceLogin" i], input[type="password"]#Passwd, input[name="Passwd"], #captchaimg')) {
    return "Circuit breaker: Google sign-in or verification form detected.";
  }

  const hasGmailShell = Boolean(
    doc.querySelector("tr.zA") ||
      doc.querySelector("h2.hP") ||
      doc.querySelector('[role="main"]') ||
      doc.querySelector('[role="navigation"]'),
  );

  if (!hasGmailShell) {
    const bodyText = (doc.body?.textContent || "").toLowerCase();
    if (
      bodyText.includes("sign in to continue to gmail") ||
      bodyText.includes("verify it's you") ||
      bodyText.includes("verify it’s you") ||
      bodyText.includes("unusual usage") ||
      bodyText.includes("your session has expired") ||
      bodyText.includes("temporarily locked down")
    ) {
      return "Circuit breaker: Gmail session expired or Google security challenge detected.";
    }
  }

  return null;
}
