import { safeRuntimeMessage } from "@pocketcontext/ext-kit";
import {
  buildThreadWatermark,
  detectGmailCircuitBreaker,
  selectNextInboxRow,
} from "./autopilot";
import {
  detectGmailViewFromHash,
  extractGmailFromDOM,
  extractOpenThread,
  extractThreadKeyFromHash,
  inspectInboxRows,
} from "./dom";
import type {
  AutopilotStepRequest,
  AutopilotStepResult,
  IngestBatchPayload,
  PassiveDiagnostics,
  PendingSyncRequest,
} from "./types";

const MAX_SEEN_KEYS = 5000;
const DEBOUNCE_MS = 1000;
const PERIODIC_MS = 20_000;

const seenFingerprints = new Set<string>();
let lastDiagnostics: PassiveDiagnostics | null = null;
let debounceTimer: number | null = null;
let autopilotCancelEpoch = 0;

function rememberKey(key: string): boolean {
  if (seenFingerprints.has(key)) return false;
  if (seenFingerprints.size >= MAX_SEEN_KEYS) {
    const oldest = seenFingerprints.values().next().value;
    if (oldest !== undefined) seenFingerprints.delete(oldest);
  }
  seenFingerprints.add(key);
  return true;
}

function filterNewItems(batch: IngestBatchPayload): IngestBatchPayload | null {
  const contacts = batch.contacts.filter((c) =>
    rememberKey(`c|${c.email}|${c.display_name || ""}`),
  );
  const threads = batch.threads.filter((t) =>
    rememberKey(
      `t|${t.thread_key}|${t.subject}|${t.snippet || ""}|${t.is_starred ? 1 : 0}|${t.is_archived ? 1 : 0}|${t.labels.join(",")}|${t.last_message_at || ""}|${t.message_count || 0}`,
    ),
  );
  const messages = batch.messages.filter((m) =>
    rememberKey(
      `m|${m.thread_key}|${m.message_uid}|${m.sender_email}|${m.sent_at || ""}|${m.body.length}|${m.quoted_body?.length || 0}|${m.attachments.length}`,
    ),
  );

  if (contacts.length === 0 && threads.length === 0 && messages.length === 0) {
    return null;
  }

  return {
    source: "extension",
    surface: batch.surface,
    page_url: batch.page_url,
    contacts,
    threads,
    messages,
  };
}

function scanAndEnqueue(forceAll = false): PassiveDiagnostics {
  const { batch, diagnostics } = extractGmailFromDOM(document, window.location.href);
  lastDiagnostics = diagnostics;

  const toSend = forceAll ? batch : filterNewItems(batch);
  if (
    toSend &&
    (toSend.contacts.length > 0 || toSend.threads.length > 0 || toSend.messages.length > 0)
  ) {
    void safeRuntimeMessage(chrome.runtime, { type: "MAIL_ENQUEUE_BATCH", batch: toSend }, null);
  }
  return diagnostics;
}

function scheduleScan(): void {
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    scanAndEnqueue(false);
  }, DEBOUNCE_MS);
}

async function sleepCancelable(ms: number, epoch: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return false;
    const chunk = Math.min(150, deadline - Date.now());
    await new Promise((r) => window.setTimeout(r, chunk));
  }
  return autopilotCancelEpoch === epoch;
}

function dispatchReadOnlyClick(target: HTMLElement): void {
  target.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "nearest" });
  const rect = target.getBoundingClientRect();
  const clientX = Math.round(rect.left + rect.width / 2);
  const clientY = Math.round(rect.top + rect.height / 2);
  const common: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    clientX,
    clientY,
  };
  target.dispatchEvent(new MouseEvent("mousedown", { ...common, buttons: 1 }));
  target.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
  target.dispatchEvent(new MouseEvent("click", { ...common, buttons: 0 }));
  if (typeof target.click === "function") {
    target.click();
  }
}

async function waitForThreadRender(
  expectedThreadKey: string,
  timeoutMs: number,
  epoch: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return false;
    const open = extractOpenThread(document, window.location.hash, window.location.href);
    const matchesKey =
      !expectedThreadKey ||
      open.thread?.thread_key === expectedThreadKey ||
      extractThreadKeyFromHash(window.location.hash) === expectedThreadKey;
    if (matchesKey && open.messages.length > 0) {
      return true;
    }
    if (!(await sleepCancelable(180, epoch))) return false;
  }
  return false;
}

async function expandCollapsedMessagesReadOnly(epoch: number): Promise<void> {
  // Click Gmail's "Expand all" button if present (strictly read-only UI toggle).
  const expandAll = document.querySelector<HTMLElement>(
    'button[aria-label*="Expand all" i], [data-tooltip*="Expand all" i]',
  );
  if (expandAll) {
    dispatchReadOnlyClick(expandAll);
    await sleepCancelable(450, epoch);
  }
}

async function navigateBackToList(previousHash: string, epoch: number): Promise<void> {
  const backBtn = document.querySelector<HTMLElement>(
    '[aria-label*="Back to" i], [data-tooltip*="Back to" i]',
  );
  if (backBtn) {
    dispatchReadOnlyClick(backBtn);
  } else if (previousHash) {
    window.location.hash = previousHash;
  } else {
    window.history.back();
  }
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return;
    if (document.querySelector("tr.zA")) return;
    await sleepCancelable(150, epoch);
  }
}

async function runGmailAutopilotStep(
  req: AutopilotStepRequest,
  epoch: number,
): Promise<AutopilotStepResult> {
  const blocked = detectGmailCircuitBreaker(document, window.location.href);
  if (blocked) return { ok: false, blockedReason: blocked };

  if (req.resetToTop) {
    seenFingerprints.clear();
    if (extractThreadKeyFromHash(window.location.hash)) {
      window.location.hash = "#inbox";
      if (!(await sleepCancelable(req.settleMs, epoch))) return { ok: false, canceled: true };
    }
  }

  const listHash = window.location.hash || "#inbox";
  const currentView = detectGmailViewFromHash(listHash);
  const visited = new Set<string>(req.visitedKeys || []);
  const skipped = new Set<string>();

  const { rows } = inspectInboxRows(document, window.location.href);
  if (rows.length === 0) {
    // If currently inside a thread view, navigate back to list first.
    if (extractThreadKeyFromHash(window.location.hash)) {
      await navigateBackToList("#inbox", epoch);
      if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
    }
    const afterBack = inspectInboxRows(document, window.location.href);
    if (afterBack.rows.length === 0) {
      return { ok: true, exhausted: true };
    }
  }

  const latestRows = inspectInboxRows(document, window.location.href).rows;
  const chosen = selectNextInboxRow(
    latestRows,
    visited,
    skipped,
    req.trackedThreads || {},
    req.skipUnchanged,
  );

  const skippedUnchangedKeys = Array.from(skipped);

  if (!chosen) {
    // Try Gmail's "Older" pagination button (`[aria-label="Older"]`) before switching to All Mail.
    const olderBtn = document.querySelector<HTMLElement>(
      '[aria-label="Older" i]:not([aria-disabled="true"]), [data-tooltip="Older" i]:not([aria-disabled="true"])',
    );
    if (olderBtn) {
      dispatchReadOnlyClick(olderBtn);
      if (!(await sleepCancelable(req.settleMs, epoch))) return { ok: false, canceled: true };
      scanAndEnqueue(false);
      return {
        ok: true,
        skippedUnchangedCount: skippedUnchangedKeys.length,
        skippedUnchangedKeys,
      };
    }

    // When Inbox is exhausted and All Mail is enabled, walk `#all` for archived threads.
    if (req.includeAllMail && currentView !== "all") {
      window.location.hash = "#all";
      if (!(await sleepCancelable(req.settleMs, epoch))) return { ok: false, canceled: true };
      scanAndEnqueue(false);
      return {
        ok: true,
        switchedToAllMail: true,
        skippedUnchangedCount: skippedUnchangedKeys.length,
        skippedUnchangedKeys,
      };
    }

    return {
      ok: true,
      exhausted: true,
      skippedUnchangedCount: skippedUnchangedKeys.length,
      skippedUnchangedKeys,
    };
  }

  // Click the chosen thread row to open and capture full message bodies.
  const targetKey = chosen.thread.thread_key;
  const clickTarget =
    chosen.element.querySelector<HTMLElement>(".xT, .bog, .y6") || chosen.element;
  dispatchReadOnlyClick(clickTarget);

  await waitForThreadRender(targetKey, Math.max(2500, req.settleMs * 3), epoch);
  if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };

  const midBlocked = detectGmailCircuitBreaker(document, window.location.href);
  if (midBlocked) return { ok: false, blockedReason: midBlocked };

  await expandCollapsedMessagesReadOnly(epoch);
  if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };

  const diag = scanAndEnqueue(true);
  const open = extractOpenThread(document, window.location.hash, window.location.href);
  const messageCount = open.messages.length;

  const watermark = buildThreadWatermark(
    targetKey,
    chosen.thread.subject,
    chosen.thread.snippet || "",
    chosen.thread.time_label || chosen.thread.last_message_at || "",
    messageCount,
  );

  await navigateBackToList(listHash, epoch);

  return {
    ok: true,
    visitedThreadKey: targetKey,
    visitedLabel: (chosen.thread.subject || targetKey).slice(0, 56),
    watermark,
    skippedUnchangedCount: skippedUnchangedKeys.length,
    skippedUnchangedKeys,
    messagesExtracted: Math.max(messageCount, diag.messagesExtracted),
  };
}

/**
 * Handles `Open in Gmail ↗` priority refresh triggered from the PocketContext Mail UI.
 */
async function runPriorityRefresh(job: PendingSyncRequest): Promise<AutopilotStepResult> {
  const epoch = autopilotCancelEpoch;
  const blocked = detectGmailCircuitBreaker(document, window.location.href);
  if (blocked) return { ok: false, blockedReason: blocked };

  const targetKey = job.thread_key || (job.gmail_url ? extractThreadKeyFromHash(job.gmail_url.split("#")[1] || "") : "");
  if (targetKey) {
    const activeKey = extractThreadKeyFromHash(window.location.hash);
    if (activeKey !== targetKey) {
      window.location.hash = `#all/${encodeURIComponent(targetKey)}`;
    }
    await waitForThreadRender(targetKey, 5000, epoch);
    await expandCollapsedMessagesReadOnly(epoch);
  } else {
    await sleepCancelable(700, epoch);
  }

  seenFingerprints.clear();
  const diag = scanAndEnqueue(true);
  const open = extractOpenThread(document, window.location.hash, window.location.href);

  return {
    ok: true,
    visitedThreadKey: open.thread?.thread_key || targetKey || undefined,
    visitedLabel: (open.thread?.subject || targetKey || "Gmail thread").slice(0, 56),
    messagesExtracted: Math.max(open.messages.length, diag.messagesExtracted),
    watermark:
      open.thread && open.thread.thread_key
        ? buildThreadWatermark(
            open.thread.thread_key,
            open.thread.subject,
            open.thread.snippet || "",
            open.thread.last_message_at || "",
            open.messages.length,
          )
        : undefined,
  };
}

// --- Passive Observer & Message Listeners ---

function initPassiveObserver(): void {
  const observer = new MutationObserver(() => {
    scheduleScan();
  });
  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener("hashchange", () => {
    scheduleScan();
    void safeRuntimeMessage(chrome.runtime, { type: "MAIL_CHECK_SYNC_REQUESTS" }, null);
  });

  // Initial passive scan + sync-request check (catches `Open in Gmail ↗` tab open).
  window.setTimeout(() => {
    scanAndEnqueue(false);
    void safeRuntimeMessage(chrome.runtime, { type: "MAIL_CHECK_SYNC_REQUESTS" }, null);
  }, 1200);

  window.setInterval(() => {
    scanAndEnqueue(false);
  }, PERIODIC_MS);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const msg = message as Record<string, unknown>;
  const type = String(msg?.type || "");

  if (type === "MAIL_GET_DEBUG") {
    const diag = lastDiagnostics || scanAndEnqueue(false);
    sendResponse({
      ok: true,
      diagnostics: diag,
      dedupCacheSize: seenFingerprints.size,
      circuitBreaker: detectGmailCircuitBreaker(document, window.location.href),
    });
    return false;
  }

  if (type === "MAIL_AUTOPILOT_ABORT") {
    autopilotCancelEpoch += 1;
    sendResponse({ ok: true });
    return false;
  }

  if (type === "MAIL_AUTOPILOT_STEP") {
    const req = msg.request as AutopilotStepRequest;
    const epoch = autopilotCancelEpoch;
    void runGmailAutopilotStep(req, epoch).then((res) => sendResponse(res));
    return true;
  }

  if (type === "MAIL_PRIORITY_REFRESH") {
    const job = msg.job as PendingSyncRequest;
    void runPriorityRefresh(job).then((res) => sendResponse(res));
    return true;
  }

  return false;
});

initPassiveObserver();
