import {
  buildIngestHeaders,
  SerializedBatchQueue,
  startDevHotReloadPolling,
  type QueueStorage,
  type TrackedThreadWatermark,
} from "./kit";
import {
  defaultAutopilotConfig,
  defaultAutopilotState,
  sanitizeAutopilotConfig,
  type AutopilotConfig,
  type AutopilotState,
} from "./autopilot";
import type {
  AutopilotStepRequest,
  AutopilotStepResult,
  ExtensionConfig,
  ExtensionStatus,
  IngestBatchPayload,
  PendingSyncRequest,
  TrackedThreadsMap,
} from "./types";

const CONFIG_KEY = "mail_config";
const QUEUE_KEY = "mail_queue";
const STATS_KEY = "mail_stats";
const AUTOPILOT_CFG_KEY = "mail_autopilot_config";
const AUTOPILOT_STATE_KEY = "mail_autopilot_state";
const AUTOPILOT_TRACKED_KEY = "mail_autopilot_tracked";

const MAX_QUEUED_BATCHES = 80;
const MAX_TRACKED_THREADS = 3000;
const FLUSH_ALARM = "mail_flush_alarm";
const SYNC_REQ_ALARM = "mail_sync_requests_alarm";
const AUTOPILOT_STEP_ALARM = "mail_autopilot_step";
const INGEST_TOKEN_HEADER = "X-Mail-Ingest-Token";

// Dev-only hot-reload polling — tree-shaken out of production builds where DEV_HOT_RELOAD="0".
if (process.env.DEV_HOT_RELOAD === "1") {
  startDevHotReloadPolling(
    { bridgeUrl: "http://127.0.0.1:18999", pollIntervalMs: 1500 },
    { reloadExtension: () => chrome.runtime.reload() },
  );
}

interface StoredStats {
  dayKey: string;
  capturedToday: number;
  upsertedToday: number;
  totalSentItems: number;
  lastFlushAt: string;
  lastError: string;
  lastStatusCode: number;
}

const DEFAULT_CONFIG: ExtensionConfig = {
  serverUrl: "",
  ingestToken: "",
  paused: false,
};

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultStats(): StoredStats {
  return {
    dayKey: todayKey(),
    capturedToday: 0,
    upsertedToday: 0,
    totalSentItems: 0,
    lastFlushAt: "",
    lastError: "",
    lastStatusCode: 0,
  };
}

function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" || u.protocol === "http:") {
      return u.origin;
    }
  } catch {
    // Allow partial input while typing.
  }
  return trimmed;
}

function batchItemCount(b: IngestBatchPayload): number {
  return (b.contacts?.length || 0) + (b.threads?.length || 0) + (b.messages?.length || 0);
}

function describeHttpError(status: number, bodyText: string): string {
  if (status === 401) {
    return "Unauthorized (401): invalid or revoked X-Mail-Ingest-Token. Generate a new mail_ing_ token in PocketContext Mail.";
  }
  if (status === 403) {
    return "Forbidden (403): server rejected extension Origin or route. Check Server URL.";
  }
  const snippet = bodyText.trim().slice(0, 140);
  return `Server returned HTTP ${status}${snippet ? `: ${snippet}` : ""}`;
}

async function getConfig(): Promise<ExtensionConfig> {
  const data = await chrome.storage.local.get(CONFIG_KEY);
  return { ...DEFAULT_CONFIG, ...(data[CONFIG_KEY] || {}) };
}

async function setConfig(cfg: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  const prev = await getConfig();
  const next: ExtensionConfig = {
    serverUrl: cfg.serverUrl !== undefined ? normalizeServerUrl(cfg.serverUrl) : prev.serverUrl,
    ingestToken: cfg.ingestToken !== undefined ? cfg.ingestToken.trim() : prev.ingestToken,
    paused: cfg.paused !== undefined ? Boolean(cfg.paused) : prev.paused,
  };
  await chrome.storage.local.set({ [CONFIG_KEY]: next });
  if (next.paused) {
    const apState = await getAutopilotState();
    if (apState.status === "running") {
      await stopAutopilot();
    }
  }
  return next;
}

async function getStats(): Promise<StoredStats> {
  const data = await chrome.storage.local.get(STATS_KEY);
  const s: StoredStats = { ...defaultStats(), ...(data[STATS_KEY] || {}) };
  if (s.dayKey !== todayKey()) {
    s.dayKey = todayKey();
    s.capturedToday = 0;
    s.upsertedToday = 0;
  }
  return s;
}

async function setStats(patch: Partial<StoredStats>): Promise<StoredStats> {
  const next = { ...(await getStats()), ...patch };
  await chrome.storage.local.set({ [STATS_KEY]: next });
  return next;
}

const chromeQueueStorage: QueueStorage<IngestBatchPayload> = {
  async load(): Promise<IngestBatchPayload[]> {
    const data = await chrome.storage.local.get(QUEUE_KEY);
    return Array.isArray(data[QUEUE_KEY]) ? (data[QUEUE_KEY] as IngestBatchPayload[]) : [];
  },
  async save(items: IngestBatchPayload[]): Promise<void> {
    await chrome.storage.local.set({ [QUEUE_KEY]: items.slice(-MAX_QUEUED_BATCHES) });
  },
};

let lastFlushUpserted = 0;
let lastFlushSentItems = 0;
const avatarDataCache = new Map<string, string>();
const MAX_AVATAR_CACHE = 400;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function fetchAndShrinkGmailAvatar(rawUrl: string): Promise<string> {
  const url = (rawUrl || "").trim();
  if (/^data:image\/(webp|jpeg|png);base64,/i.test(url)) {
    return url.length <= 44_000 ? url : "";
  }
  if (!/^https:\/\/[^/]*googleusercontent\.com\//i.test(url)) return "";
  const cached = avatarDataCache.get(url);
  if (cached !== undefined) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const resp = await fetch(url, { signal: controller.signal, credentials: "omit" });
    if (!resp.ok) {
      avatarDataCache.set(url, "");
      return "";
    }
    const blob = await resp.blob();
    if (!blob.size || blob.size > 4_000_000) {
      avatarDataCache.set(url, "");
      return "";
    }
    let outBlob: Blob = blob;
    let mime = blob.type || "image/jpeg";
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
      const bitmap = await createImageBitmap(blob);
      try {
        const size = 96;
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const side = Math.min(bitmap.width, bitmap.height);
          const sx = Math.floor((bitmap.width - side) / 2);
          const sy = Math.floor((bitmap.height - side) / 2);
          ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
          try {
            outBlob = await canvas.convertToBlob({ type: "image/webp", quality: 0.78 });
            mime = "image/webp";
          } catch {
            outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
            mime = "image/jpeg";
          }
        }
      } finally {
        bitmap.close();
      }
    }
    if (mime !== "image/webp" && mime !== "image/jpeg" && mime !== "image/png") {
      avatarDataCache.set(url, "");
      return "";
    }
    const buf = new Uint8Array(await outBlob.arrayBuffer());
    if (buf.length < 24 || buf.length > 34_000) {
      avatarDataCache.set(url, "");
      return "";
    }
    const dataUri = `data:${mime};base64,${bytesToBase64(buf)}`;
    if (avatarDataCache.size >= MAX_AVATAR_CACHE) {
      const oldest = avatarDataCache.keys().next().value;
      if (oldest) avatarDataCache.delete(oldest);
    }
    avatarDataCache.set(url, dataUri);
    return dataUri;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function hydrateBatchAvatars(batch: IngestBatchPayload): Promise<IngestBatchPayload> {
  const contacts = batch.contacts;
  if (!contacts || contacts.length === 0) return batch;
  const targets = contacts.filter((c) => c.avatar_url && !c.avatar_data).slice(0, 12);
  if (targets.length === 0) return batch;
  await Promise.all(
    targets.map(async (c) => {
      if (!c.avatar_url) return;
      const dataUri = await fetchAndShrinkGmailAvatar(c.avatar_url);
      if (dataUri) c.avatar_data = dataUri;
      delete c.avatar_url;
    }),
  );
  return batch;
}

async function postBatchToServer(
  batch: IngestBatchPayload,
): Promise<{ ok: boolean; statusCode: number; error?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, statusCode: 0, error: "Server URL and mail_ing_ token are required." };
  }
  if (cfg.paused) {
    return { ok: false, statusCode: 0, error: "Capture is paused." };
  }

  const hydrated = await hydrateBatchAvatars(batch);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
      method: "POST",
      headers: buildIngestHeaders(INGEST_TOKEN_HEADER, cfg.ingestToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify(hydrated),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      const errMsg = describeHttpError(resp.status, text);
      await setStats({ lastError: errMsg, lastStatusCode: resp.status });
      return { ok: false, statusCode: resp.status, error: errMsg };
    }
    let parsed: { items_upserted?: number } = {};
    try {
      parsed = JSON.parse(text) as { items_upserted?: number };
    } catch {
      // ignore non-JSON body
    }
    const itemsInBatch = batchItemCount(batch);
    const upserted = Number(parsed.items_upserted || 0);
    lastFlushSentItems += itemsInBatch;
    lastFlushUpserted += upserted;

    const prev = await getStats();
    await setStats({
      upsertedToday: prev.upsertedToday + upserted,
      totalSentItems: prev.totalSentItems + itemsInBatch,
      lastFlushAt: new Date().toISOString(),
      lastError: "",
      lastStatusCode: resp.status,
    });
    return { ok: true, statusCode: resp.status };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Network error flushing ingest queue.";
    await setStats({ lastError: errMsg, lastStatusCode: 0 });
    return { ok: false, statusCode: 0, error: errMsg };
  } finally {
    clearTimeout(timer);
  }
}

const batchQueue = new SerializedBatchQueue<IngestBatchPayload>(
  chromeQueueStorage,
  postBatchToServer,
  { maxQueued: MAX_QUEUED_BATCHES },
);

async function enqueueBatch(batch: IngestBatchPayload): Promise<number> {
  const count = await batchQueue.enqueue(batch);
  const stats = await getStats();
  await setStats({ capturedToday: stats.capturedToday + batchItemCount(batch) });
  return count;
}

async function flushQueueNow(): Promise<{
  ok: boolean;
  sent: number;
  upserted: number;
  remaining: number;
  error?: string;
}> {
  const cfg = await getConfig();
  const initialSize = await batchQueue.size();
  if (!cfg.serverUrl || !cfg.ingestToken || cfg.paused || initialSize === 0) {
    return { ok: true, sent: 0, upserted: 0, remaining: initialSize };
  }

  lastFlushUpserted = 0;
  lastFlushSentItems = 0;
  const res = await batchQueue.drainAll();
  return {
    ok: res.ok,
    sent: lastFlushSentItems,
    upserted: lastFlushUpserted,
    remaining: res.remaining,
    error: res.error,
  };
}

async function testConnection(): Promise<{ ok: boolean; status: number; message: string; label?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, status: 0, message: "Enter your Mail Server URL and mail_ing_ token first." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/ping`, {
      method: "GET",
      headers: buildIngestHeaders(INGEST_TOKEN_HEADER, cfg.ingestToken),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      const message = describeHttpError(resp.status, text);
      await setStats({ lastError: message, lastStatusCode: resp.status });
      return { ok: false, status: resp.status, message };
    }
    let parsed: { token_label?: string } = {};
    try {
      parsed = JSON.parse(text) as { token_label?: string };
    } catch {
      // ignore
    }
    await setStats({ lastError: "", lastStatusCode: resp.status });
    return {
      ok: true,
      status: resp.status,
      label: parsed.token_label,
      message: `Connected${parsed.token_label ? ` (${parsed.token_label})` : ""}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error reaching Mail server.";
    await setStats({ lastError: message, lastStatusCode: 0 });
    return { ok: false, status: 0, message };
  } finally {
    clearTimeout(timer);
  }
}

async function getStatus(): Promise<ExtensionStatus> {
  const [cfg, queue, stats] = await Promise.all([
    getConfig(),
    chromeQueueStorage.load(),
    getStats(),
  ]);
  const queuedItems = queue.reduce((sum, b) => sum + batchItemCount(b), 0);
  return {
    configured: Boolean(cfg.serverUrl && cfg.ingestToken),
    paused: cfg.paused,
    queuedBatches: queue.length,
    queuedItems,
    capturedToday: stats.capturedToday,
    upsertedToday: stats.upsertedToday,
    totalSentItems: stats.totalSentItems,
    lastFlushAt: stats.lastFlushAt,
    lastError: stats.lastError,
    lastStatusCode: stats.lastStatusCode,
  };
}

// --- Opt-in Full-Speed Read-Only Gmail Autopilot ---

let autopilotStateChain: Promise<unknown> = Promise.resolve();
let autopilotStepPromise: Promise<void> | null = null;
let syncRequestsPromise: Promise<void> | null = null;
let autopilotCancelEpoch = 0;

async function getAutopilotConfig(): Promise<AutopilotConfig> {
  const res = await chrome.storage.local.get(AUTOPILOT_CFG_KEY);
  return sanitizeAutopilotConfig(
    (res[AUTOPILOT_CFG_KEY] || {}) as Partial<AutopilotConfig>,
    defaultAutopilotConfig(),
  );
}

async function setAutopilotConfig(partial: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
  const cur = await getAutopilotConfig();
  const next = sanitizeAutopilotConfig(partial, cur);
  await chrome.storage.local.set({ [AUTOPILOT_CFG_KEY]: next });
  return next;
}

async function getAutopilotState(): Promise<AutopilotState> {
  const res = await chrome.storage.local.get(AUTOPILOT_STATE_KEY);
  const today = todayKey();
  const s: AutopilotState = {
    ...defaultAutopilotState(today),
    ...(res[AUTOPILOT_STATE_KEY] || {}),
  };
  if (!Array.isArray(s.visitedKeys)) s.visitedKeys = [];
  if (!Array.isArray(s.skippedKeys)) s.skippedKeys = [];
  if (s.dayKey !== today) {
    s.dayKey = today;
    s.visitedToday = 0;
  }
  return s;
}

async function saveAutopilotState(state: AutopilotState): Promise<void> {
  await chrome.storage.local.set({ [AUTOPILOT_STATE_KEY]: state });
}

function mutateAutopilotState(mutator: (state: AutopilotState) => void): Promise<AutopilotState> {
  const next = autopilotStateChain.then(async () => {
    const state = await getAutopilotState();
    mutator(state);
    await saveAutopilotState(state);
    return state;
  });
  autopilotStateChain = next.catch(() => {});
  return next;
}

async function getTrackedThreads(): Promise<TrackedThreadsMap> {
  const res = await chrome.storage.local.get(AUTOPILOT_TRACKED_KEY);
  const raw = res[AUTOPILOT_TRACKED_KEY];
  if (!raw || typeof raw !== "object") return {};
  return raw as TrackedThreadsMap;
}

async function saveTrackedThread(threadKey: string, watermark: TrackedThreadWatermark): Promise<void> {
  if (!threadKey) return;
  const map = await getTrackedThreads();
  map[threadKey] = watermark;
  const keys = Object.keys(map);
  if (keys.length > MAX_TRACKED_THREADS) {
    keys.sort((a, b) => (map[b]?.syncedAtMs || 0) - (map[a]?.syncedAtMs || 0));
    const pruned: TrackedThreadsMap = {};
    for (const k of keys.slice(0, MAX_TRACKED_THREADS)) {
      pruned[k] = map[k];
    }
    await chrome.storage.local.set({ [AUTOPILOT_TRACKED_KEY]: pruned });
    return;
  }
  await chrome.storage.local.set({ [AUTOPILOT_TRACKED_KEY]: map });
}

async function fetchEnrichmentQueue(): Promise<{ ok: boolean; missingCount: number; error?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, missingCount: 0, error: "Configure Mail Server URL and Ingest Token first." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/enrichment-queue`, {
      method: "GET",
      headers: buildIngestHeaders(INGEST_TOKEN_HEADER, cfg.ingestToken),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: false, missingCount: 0, error: describeHttpError(resp.status, await resp.text()) };
    }
    const data = (await resp.json()) as { items?: unknown[]; count?: number; counts?: Record<string, number> };
    const missingCount =
      typeof data.count === "number"
        ? data.count
        : Array.isArray(data.items)
          ? data.items.length
          : Object.values(data.counts || {}).reduce((acc, v) => acc + Number(v || 0), 0);
    await mutateAutopilotState((s) => {
      s.serverMissingCount = missingCount;
    });
    return { ok: true, missingCount };
  } catch (err) {
    return {
      ok: false,
      missingCount: 0,
      error: err instanceof Error ? err.message : "Failed to fetch enrichment queue.",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSyncRequests(): Promise<PendingSyncRequest[]> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken || cfg.paused) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/sync-requests`, {
      method: "GET",
      headers: buildIngestHeaders(INGEST_TOKEN_HEADER, cfg.ingestToken),
      signal: controller.signal,
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      requests?: PendingSyncRequest[];
      items?: PendingSyncRequest[];
      pending_refreshes?: PendingSyncRequest[];
    };
    const list = data.requests || data.items || data.pending_refreshes || [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function markSyncRequestCompleted(jobId: string): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken || !jobId) return;
  try {
    await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
      method: "POST",
      headers: buildIngestHeaders(INGEST_TOKEN_HEADER, cfg.ingestToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        source: "extension",
        surface: "priority_refresh",
        page_url: "https://mail.google.com/mail/u/0/#inbox",
        refresh_completed_id: jobId,
        contacts: [],
        threads: [],
        messages: [],
      }),
    });
  } catch {
    // Non-fatal: sync request expires automatically.
  }
}

async function sendTabMessageSafe<TResp>(tabId: number, payload: unknown, fallback: TResp): Promise<TResp> {
  try {
    const res = await chrome.tabs.sendMessage(tabId, payload);
    return (res === undefined ? fallback : res) as TResp;
  } catch {
    return fallback;
  }
}

async function hasOpenMailServerTab(serverUrl: string): Promise<boolean> {
  if (!serverUrl) return false;
  let targetOrigin: string;
  try {
    targetOrigin = new URL(serverUrl).origin;
  } catch {
    return false;
  }
  try {
    const tabs = await chrome.tabs.query({});
    return tabs.some((tab) => {
      if (typeof tab.url !== "string" || !tab.url) return false;
      try {
        return new URL(tab.url).origin === targetOrigin;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

async function findGmailTab(preferredTabId: number | null): Promise<number | null> {
  if (preferredTabId !== null) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab.id !== undefined && typeof tab.url === "string" && /^https:\/\/mail\.google\.com\//i.test(tab.url)) {
        return tab.id;
      }
    } catch {
      // Tab closed; fall back to querying open Gmail tabs.
    }
  }
  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const cur = activeTabs[0];
  if (cur?.id !== undefined && typeof cur.url === "string" && /^https:\/\/mail\.google\.com\//i.test(cur.url)) {
    return cur.id;
  }
  const gmailTabs = await chrome.tabs.query({ url: "https://mail.google.com/*" });
  const first = gmailTabs.find((t) => t.id !== undefined);
  return first?.id ?? null;
}

function checkAndRunSyncRequests(preferredTabId?: number | null): Promise<void> {
  if (syncRequestsPromise) return syncRequestsPromise;
  const p = (async () => {
    const [cfg, apState] = await Promise.all([getConfig(), getAutopilotState()]);
    if (cfg.paused || !cfg.serverUrl || !cfg.ingestToken) return;
    if (apState.status === "running") return;

    const [hasMailTab, tabId] = await Promise.all([
      hasOpenMailServerTab(cfg.serverUrl),
      findGmailTab(preferredTabId ?? null),
    ]);
    if (!hasMailTab || tabId === null) return;

    const requests = await fetchSyncRequests();
    if (requests.length === 0) return;

    for (const job of requests.slice(-3).reverse()) {
      const latestAp = await getAutopilotState();
      if (latestAp.status === "running") break;

      const res = await sendTabMessageSafe<AutopilotStepResult>(
        tabId,
        { type: "MAIL_PRIORITY_REFRESH", job },
        { ok: false, error: "Gmail tab not ready." },
      );
      if (res.blockedReason) {
        await tripAutopilotCircuitBreaker(res.blockedReason);
        return;
      }
      if (!res.ok) continue;

      await flushQueueNow();
      await markSyncRequestCompleted(job.id);
      if (res.visitedThreadKey && res.watermark) {
        await saveTrackedThread(res.visitedThreadKey, res.watermark);
      }
    }
  })()
    .catch(() => {})
    .finally(() => {
      if (syncRequestsPromise === p) syncRequestsPromise = null;
    });
  syncRequestsPromise = p;
  return p;
}

async function tripAutopilotCircuitBreaker(reason: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  let prevTabId: number | null = null;
  const state = await mutateAutopilotState((s) => {
    prevTabId = s.tabId;
    s.status = "blocked";
    s.tabId = null;
    s.currentThreadLabel = "";
    s.blockedReason = reason;
    s.lastMessage = reason;
    s.lastActionAt = new Date().toISOString();
  });
  if (prevTabId !== null) {
    await sendTabMessageSafe(prevTabId, { type: "MAIL_AUTOPILOT_ABORT" }, null);
  }
  return state;
}

async function finishAutopilot(message: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  let prevTabId: number | null = null;
  const state = await mutateAutopilotState((s) => {
    prevTabId = s.tabId;
    s.status = "idle";
    s.tabId = null;
    s.currentThreadLabel = "";
    s.lastMessage = message;
    s.lastActionAt = new Date().toISOString();
  });
  if (prevTabId !== null) {
    await sendTabMessageSafe(prevTabId, { type: "MAIL_AUTOPILOT_ABORT" }, null);
  }
  return state;
}

async function startAutopilot(): Promise<{ ok: boolean; error?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, error: "Configure Mail Server URL and Ingest Token first." };
  }
  if (cfg.paused) {
    return { ok: false, error: "Unpause capture (toggle Active) before starting Autopilot." };
  }

  const tabId = await findGmailTab(null);
  if (tabId === null) {
    return { ok: false, error: "Open https://mail.google.com in a Chrome tab first." };
  }

  autopilotCancelEpoch += 1;
  await mutateAutopilotState((s) => {
    s.status = "running";
    s.tabId = tabId;
    s.visitedKeys = [];
    s.skippedKeys = [];
    s.skippedUnchangedInRun = 0;
    s.blockedReason = "";
    s.lastMessage = "Walking Gmail threads newest → oldest…";
    s.lastActionAt = new Date().toISOString();
  });

  void runAutopilotStep(true);
  return { ok: true };
}

async function stopAutopilot(): Promise<AutopilotState> {
  return finishAutopilot("Stopped by user.");
}

function runAutopilotStep(resetToTop = false): Promise<void> {
  if (autopilotStepPromise) return autopilotStepPromise;
  const myEpoch = autopilotCancelEpoch;

  const p = (async () => {
    const [cfg, apCfg, apState, trackedThreads] = await Promise.all([
      getConfig(),
      getAutopilotConfig(),
      getAutopilotState(),
      getTrackedThreads(),
    ]);

    if (apState.status !== "running" || cfg.paused || myEpoch !== autopilotCancelEpoch) {
      return;
    }

    const tabId = await findGmailTab(apState.tabId);
    if (tabId === null) {
      await finishAutopilot("Gmail tab closed. Autopilot stopped.");
      return;
    }

    const request: AutopilotStepRequest = {
      visitedKeys: apState.visitedKeys,
      trackedThreads,
      skipUnchanged: apCfg.skipUnchanged,
      includeAllMail: apCfg.includeAllMail,
      settleMs: apCfg.settleMs,
      resetToTop,
    };

    const res = await sendTabMessageSafe<AutopilotStepResult>(
      tabId,
      { type: "MAIL_AUTOPILOT_STEP", request },
      { ok: false, error: "Gmail tab needs a reload so the Mail extension can attach." },
    );

    if (myEpoch !== autopilotCancelEpoch) return;

    if (res.canceled) return;
    if (res.blockedReason) {
      await tripAutopilotCircuitBreaker(res.blockedReason);
      return;
    }
    if (!res.ok) {
      await finishAutopilot(res.error || "Autopilot paused due to tab error.");
      return;
    }

    if (res.visitedThreadKey && res.watermark) {
      await saveTrackedThread(res.visitedThreadKey, res.watermark);
    }

    await flushQueueNow();

    const updated = await mutateAutopilotState((s) => {
      s.tabId = tabId;
      if (res.visitedThreadKey && !s.visitedKeys.includes(res.visitedThreadKey)) {
        s.visitedKeys.push(res.visitedThreadKey);
        s.visitedToday += 1;
      }
      if (Array.isArray(res.skippedUnchangedKeys)) {
        for (const k of res.skippedUnchangedKeys) {
          if (!s.skippedKeys.includes(k)) s.skippedKeys.push(k);
        }
        s.skippedUnchangedInRun = s.skippedKeys.length;
      }
      if (res.visitedLabel) {
        s.lastVisitedLabel = res.visitedLabel;
      }
      s.lastActionAt = new Date().toISOString();
      if (res.exhausted) {
        s.lastMessage = `Done! Visited ${s.visitedKeys.length} threads (${s.skippedUnchangedInRun} unchanged skipped).`;
      } else if (res.switchedToAllMail) {
        s.lastMessage = "Switched to All Mail (#all) to capture archived threads…";
      } else {
        const msgSuffix = typeof res.messagesExtracted === "number" ? ` (${res.messagesExtracted} msgs)` : "";
        s.lastMessage = `Captured: ${res.visitedLabel || res.visitedThreadKey || "thread"}${msgSuffix}`;
      }
    });

    if (res.exhausted) {
      await finishAutopilot(updated.lastMessage);
      return;
    }

    // Full-speed ON/OFF: schedule next step immediately with minimal settle pause.
    setTimeout(() => {
      if (myEpoch === autopilotCancelEpoch) {
        void runAutopilotStep(false);
      }
    }, 250);
  })()
    .catch(async (err) => {
      await finishAutopilot(err instanceof Error ? err.message : "Unexpected Autopilot error.");
    })
    .finally(() => {
      if (autopilotStepPromise === p) autopilotStepPromise = null;
    });

  autopilotStepPromise = p;
  return p;
}

// --- Chrome Lifecycle & Message Routing ---

async function ensureAlarms(): Promise<void> {
  const [flushAlarm, syncReqAlarm] = await Promise.all([
    chrome.alarms.get(FLUSH_ALARM),
    chrome.alarms.get(SYNC_REQ_ALARM),
  ]);
  if (!flushAlarm) {
    chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 0.5 });
  }
  if (!syncReqAlarm) {
    chrome.alarms.create(SYNC_REQ_ALARM, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.create(SYNC_REQ_ALARM, { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  void ensureAlarms();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void flushQueueNow();
  } else if (alarm.name === SYNC_REQ_ALARM) {
    void checkAndRunSyncRequests();
  } else if (alarm.name === AUTOPILOT_STEP_ALARM) {
    void runAutopilotStep(false);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const msg = message as Record<string, unknown>;
  const type = String(msg?.type || "");

  void (async () => {
    switch (type) {
      case "MAIL_GET_STATE": {
        const [config, status, autopilotConfig, autopilotState, tracked] = await Promise.all([
          getConfig(),
          getStatus(),
          getAutopilotConfig(),
          getAutopilotState(),
          getTrackedThreads(),
        ]);
        sendResponse({
          ok: true,
          config,
          status,
          autopilotConfig,
          autopilotState,
          trackedCount: Object.keys(tracked).length,
        });
        break;
      }
      case "MAIL_SAVE_CONFIG": {
        const config = await setConfig((msg.config || {}) as Partial<ExtensionConfig>);
        sendResponse({ ok: true, config });
        break;
      }
      case "MAIL_TEST_CONNECTION": {
        const result = await testConnection();
        sendResponse(result);
        break;
      }
      case "MAIL_ENQUEUE_BATCH": {
        const cfg = await getConfig();
        const batch = msg.batch as IngestBatchPayload | undefined;
        if (!cfg.paused && batch) {
          await enqueueBatch(batch);
          if (cfg.serverUrl && cfg.ingestToken) {
            void flushQueueNow();
          }
        }
        sendResponse({ ok: true });
        break;
      }
      case "MAIL_FLUSH_NOW": {
        const res = await flushQueueNow();
        sendResponse(res);
        break;
      }
      case "MAIL_AUTOPILOT_START": {
        const res = await startAutopilot();
        sendResponse(res);
        break;
      }
      case "MAIL_AUTOPILOT_STOP": {
        const state = await stopAutopilot();
        sendResponse({ ok: true, state });
        break;
      }
      case "MAIL_AUTOPILOT_SET_CONFIG": {
        const autopilotConfig = await setAutopilotConfig(
          (msg.config || {}) as Partial<AutopilotConfig>,
        );
        sendResponse({ ok: true, autopilotConfig });
        break;
      }
      case "MAIL_AUTOPILOT_REFRESH": {
        const res = await fetchEnrichmentQueue();
        sendResponse(res);
        break;
      }
      case "MAIL_CHECK_SYNC_REQUESTS": {
        void checkAndRunSyncRequests(sender.tab?.id ?? null);
        sendResponse({ ok: true });
        break;
      }
      default:
        sendResponse({ ok: false, error: `Unknown message type: ${type}` });
    }
  })();

  return true;
});
