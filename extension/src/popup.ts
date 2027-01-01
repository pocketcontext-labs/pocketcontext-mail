import {
  derivePopupControls,
  normalizeBackendUrl,
  openBackendTab,
  safeRuntimeMessage,
  type StandardPopupState,
} from "./kit";
import type { AutopilotConfig, AutopilotState } from "./autopilot";
import type { ExtensionConfig, ExtensionStatus, PassiveDiagnostics } from "./types";

const enabledToggle = document.getElementById("enabledToggle") as HTMLInputElement;
const enabledLabel = document.getElementById("enabledLabel") as HTMLSpanElement;
const openMailBtn = document.getElementById("openMailBtn") as HTMLButtonElement;
const queueCount = document.getElementById("queueCount") as HTMLSpanElement;
const capturedCount = document.getElementById("capturedCount") as HTMLSpanElement;
const upsertedCount = document.getElementById("upsertedCount") as HTMLSpanElement;
const errorBanner = document.getElementById("errorBanner") as HTMLDivElement;
const statusBox = document.getElementById("statusBox") as HTMLDivElement;
const diagSummary = document.getElementById("diagSummary") as HTMLSpanElement;
const copyDiagBtn = document.getElementById("copyDiagBtn") as HTMLButtonElement;
const serverUrl = document.getElementById("serverUrl") as HTMLInputElement;
const ingestToken = document.getElementById("ingestToken") as HTMLInputElement;
const lastSync = document.getElementById("lastSync") as HTMLSpanElement;
const saveBtn = document.getElementById("saveBtn") as HTMLButtonElement;
const syncBtn = document.getElementById("syncBtn") as HTMLButtonElement;
const testBtn = document.getElementById("testBtn") as HTMLButtonElement;
const settingsToggleBtn = document.getElementById("settingsToggleBtn") as HTMLButtonElement;
const settingsBackBtn = document.getElementById("settingsBackBtn") as HTMLButtonElement;
const settingsTestBtn = document.getElementById("settingsTestBtn") as HTMLButtonElement;
const mainView = document.getElementById("mainView") as HTMLDivElement;
const settingsView = document.getElementById("settingsView") as HTMLDivElement;

// Autopilot controls
const apBadge = document.getElementById("apBadge") as HTMLSpanElement;
const apQuota = document.getElementById("apQuota") as HTMLSpanElement;
const apMessage = document.getElementById("apMessage") as HTMLDivElement;
const apPrimaryBtn = document.getElementById("apPrimaryBtn") as HTMLButtonElement;
const apSkipUnchangedToggle = document.getElementById("apSkipUnchangedToggle") as HTMLInputElement;
const apIncludeAllMailToggle = document.getElementById("apIncludeAllMailToggle") as HTMLInputElement;

let latestApConfig: AutopilotConfig | null = null;
let latestApState: AutopilotState | null = null;
let latestStatus: ExtensionStatus | null = null;
let latestServerUrl = "";
let latestTrackedCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let settingsOpen = false;
let settingsAutoChecked = false;
let syncingNow = false;

function setSettingsOpen(open: boolean) {
  settingsOpen = open;
  mainView.hidden = open;
  settingsView.hidden = !open;
  settingsToggleBtn.classList.toggle("active", open);
  settingsToggleBtn.textContent = open ? "Back" : "Settings";
}

function setStatus(kind: "ok" | "err" | "info", msg: string) {
  statusBox.className = `status ${kind}`;
  statusBox.textContent = msg;
}

async function queryActiveGmailDebug(): Promise<{
  activeTabIsGmail: boolean;
  tabDiag: {
    ok?: boolean;
    diagnostics?: PassiveDiagnostics;
    dedupCacheSize?: number;
    circuitBreaker?: string | null;
    note?: string;
  } | null;
}> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const isGmail = Boolean(tab?.url?.startsWith("https://mail.google.com"));
  if (!isGmail || !tab?.id) {
    return { activeTabIsGmail: false, tabDiag: null };
  }
  try {
    const resp = await chrome.tabs.sendMessage(tab.id, { type: "MAIL_GET_DEBUG" });
    return { activeTabIsGmail: true, tabDiag: resp || { note: "empty response" } };
  } catch {
    return {
      activeTabIsGmail: true,
      tabDiag: { note: "content script not attached (reload tab)" },
    };
  }
}

async function refreshDomFooter() {
  const { activeTabIsGmail, tabDiag } = await queryActiveGmailDebug();
  if (!activeTabIsGmail) {
    diagSummary.textContent = "DOM: open mail.google.com";
    return;
  }
  const d = tabDiag?.diagnostics;
  if (!d) {
    diagSummary.textContent = `DOM: ${tabDiag?.note || "waiting…"}`;
    return;
  }
  diagSummary.textContent = `DOM: view=${d.view} rows=${d.inboxRowsFound} msgs=${d.messagesExtracted}`;
}

function renderState(res: {
  config: ExtensionConfig;
  status: ExtensionStatus;
  autopilotConfig?: AutopilotConfig;
  autopilotState?: AutopilotState;
  trackedCount?: number;
}) {
  latestStatus = res.status;
  latestServerUrl = res.config.serverUrl || "";
  latestApConfig = res.autopilotConfig || null;
  latestApState = res.autopilotState || null;
  latestTrackedCount = typeof res.trackedCount === "number" ? res.trackedCount : 0;

  const active = !res.config.paused;
  const configured = Boolean(res.config.serverUrl && res.config.ingestToken);
  const queued = res.status.queuedItems || 0;
  const isRunning = res.autopilotState?.status === "running";

  const popupState: StandardPopupState = {
    active,
    autopilotRunning: isRunning,
    skipUnchanged: Boolean(res.autopilotConfig?.skipUnchanged ?? true),
    queuedCount: queued,
    syncingNow,
    lastError: res.status.lastError || "",
  };
  const controls = derivePopupControls(popupState);

  enabledToggle.checked = active;
  enabledLabel.textContent = active ? "Active" : "Paused";
  const normalizedBackendUrl = normalizeBackendUrl(latestServerUrl);
  openMailBtn.disabled = !normalizedBackendUrl;
  openMailBtn.title = normalizedBackendUrl
    ? `Open ${normalizedBackendUrl}`
    : "Configure Mail Server URL in Settings first";
  if (document.activeElement !== serverUrl) {
    serverUrl.value = res.config.serverUrl || "";
  }
  if (document.activeElement !== ingestToken) {
    ingestToken.value = res.config.ingestToken || "";
  }

  queueCount.textContent = String(queued);
  capturedCount.textContent = String(res.status.capturedToday || 0);
  upsertedCount.textContent = String(res.status.upsertedToday || 0);
  lastSync.textContent = res.status.lastFlushAt
    ? `Last sync: ${new Date(res.status.lastFlushAt).toLocaleTimeString()}`
    : "Last sync: —";

  if (!settingsAutoChecked) {
    settingsAutoChecked = true;
    if (!configured) setSettingsOpen(true);
  }

  syncBtn.disabled = controls.syncButtonDisabled || !configured || !active;
  syncBtn.textContent =
    controls.syncButtonLabel === "Sync now" ? `Sync now (${queued})` : controls.syncButtonLabel;

  errorBanner.hidden = !controls.showErrorBanner;
  errorBanner.textContent = popupState.lastError;

  if (!configured) {
    setStatus("info", "Paste your Mail Server URL and mail_ing_ token in Settings.");
  } else if (!active) {
    setStatus("info", "Capture paused. Toggle Active to resume.");
  } else {
    setStatus("ok", "Ready. Passive capture active on mail.google.com.");
  }

  // Autopilot card
  if (res.autopilotConfig && res.autopilotState) {
    const st = res.autopilotState;
    apBadge.textContent =
      st.status === "running" ? "Running" : st.status === "blocked" ? "Blocked" : "Idle";
    apBadge.className = `ap-badge ${st.status}`;
    apQuota.textContent =
      st.skippedUnchangedInRun > 0
        ? `${st.visitedToday} visited · ${st.skippedUnchangedInRun} skipped`
        : latestTrackedCount > 0
          ? `${st.visitedToday} visited · ${latestTrackedCount} tracked`
          : `${st.visitedToday} visited`;

    apPrimaryBtn.textContent = controls.primaryAutopilotLabel;
    apPrimaryBtn.className = isRunning ? "btn-danger" : "btn-primary";
    apPrimaryBtn.disabled = !configured && !isRunning;

    apSkipUnchangedToggle.checked = Boolean(res.autopilotConfig.skipUnchanged);
    apIncludeAllMailToggle.checked = Boolean(res.autopilotConfig.includeAllMail);

    apMessage.textContent = st.blockedReason || st.lastMessage || "Idle.";
    apMessage.className = st.status === "blocked" ? "ap-msg err" : "ap-msg";

    if (isRunning && pollTimer === null) {
      pollTimer = setInterval(() => void refresh(), 2000);
    } else if (!isRunning && pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }
}

async function refresh() {
  const res = await safeRuntimeMessage<{
    ok: boolean;
    config: ExtensionConfig;
    status: ExtensionStatus;
    autopilotConfig?: AutopilotConfig;
    autopilotState?: AutopilotState;
    trackedCount?: number;
  } | null>(chrome.runtime, { type: "MAIL_GET_STATE" }, null);

  if (res?.ok && res.config && res.status) {
    renderState(res);
  }
  void refreshDomFooter();
}

enabledToggle.addEventListener("change", () => {
  void (async () => {
    await safeRuntimeMessage(
      chrome.runtime,
      { type: "MAIL_SAVE_CONFIG", config: { paused: !enabledToggle.checked } },
      null,
    );
    await refresh();
  })();
});

openMailBtn.addEventListener("click", (e) => {
  void (async () => {
    const res = await openBackendTab(latestServerUrl, {
      forceNewTab: e.metaKey || e.ctrlKey || e.shiftKey,
    });
    if (!res.ok) setSettingsOpen(true);
  })();
});

settingsToggleBtn.addEventListener("click", () => setSettingsOpen(!settingsOpen));
settingsBackBtn.addEventListener("click", () => setSettingsOpen(false));

saveBtn.addEventListener("click", () => {
  void (async () => {
    const url = serverUrl.value.trim().replace(/\/+$/, "");
    const token = ingestToken.value.trim();
    await safeRuntimeMessage(
      chrome.runtime,
      { type: "MAIL_SAVE_CONFIG", config: { serverUrl: url, ingestToken: token } },
      null,
    );
    setStatus("ok", "Settings saved.");
    if (url && token) setSettingsOpen(false);
    await refresh();
  })();
});

async function runConnectionTest() {
  if (settingsOpen) {
    await safeRuntimeMessage(
      chrome.runtime,
      {
        type: "MAIL_SAVE_CONFIG",
        config: {
          serverUrl: serverUrl.value.trim().replace(/\/+$/, ""),
          ingestToken: ingestToken.value.trim(),
        },
      },
      null,
    );
  }
  setStatus("info", "Testing connection to PocketContext Mail…");
  const res = await safeRuntimeMessage<{ ok: boolean; message: string; label?: string } | null>(
    chrome.runtime,
    { type: "MAIL_TEST_CONNECTION" },
    null,
  );
  if (res?.ok) {
    setStatus("ok", `Connected to Mail (${res.label || "OK"}).`);
    await safeRuntimeMessage(chrome.runtime, { type: "MAIL_AUTOPILOT_REFRESH" }, null);
    await refresh();
  } else {
    setStatus("err", res?.message || "Connection failed.");
  }
}

testBtn.addEventListener("click", () => void runConnectionTest());
settingsTestBtn.addEventListener("click", () => void runConnectionTest());

syncBtn.addEventListener("click", () => {
  void (async () => {
    if (syncingNow) return;
    syncingNow = true;
    syncBtn.disabled = true;
    syncBtn.textContent = "Syncing…";
    setStatus("info", "Flushing queued items to PocketContext Mail…");

    const flush = await safeRuntimeMessage<{
      ok: boolean;
      sent: number;
      upserted: number;
      remaining: number;
      error?: string;
    } | null>(chrome.runtime, { type: "MAIL_FLUSH_NOW" }, null);

    syncingNow = false;
    if (flush?.ok) {
      setStatus("ok", `Synced! Upserted ${flush.upserted} records (${flush.remaining} queued).`);
    } else {
      setStatus("err", flush?.error || "Sync failed.");
    }
    await refresh();
  })();
});

copyDiagBtn.addEventListener("click", () => {
  void (async () => {
    const { activeTabIsGmail, tabDiag } = await queryActiveGmailDebug();
    // Zero-PII diagnostic snapshot: counts and status only.
    const snapshot = {
      app: "pocketcontext-mail-extension",
      status: latestStatus,
      autopilot: latestApState
        ? {
            status: latestApState.status,
            visitedToday: latestApState.visitedToday,
            skippedUnchangedInRun: latestApState.skippedUnchangedInRun,
            trackedThreadsCount: latestTrackedCount,
            serverMissingCount: latestApState.serverMissingCount,
            blockedReason: latestApState.blockedReason,
            skipUnchanged: latestApConfig?.skipUnchanged,
            includeAllMail: latestApConfig?.includeAllMail,
          }
        : null,
      activeTabIsGmail,
      tabDiagnostics: tabDiag,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      copyDiagBtn.textContent = "Copied!";
      setTimeout(() => {
        copyDiagBtn.textContent = "Copy debug";
      }, 1500);
    } catch {
      setStatus("err", "Clipboard write failed.");
    }
  })();
});

apPrimaryBtn.addEventListener("click", () => {
  void (async () => {
    const isRunning = latestApState?.status === "running";
    if (isRunning) {
      await safeRuntimeMessage(chrome.runtime, { type: "MAIL_AUTOPILOT_STOP" }, null);
    } else {
      apMessage.textContent = "Starting Autopilot…";
      apMessage.className = "ap-msg";
      const res = await safeRuntimeMessage<{ ok: boolean; error?: string } | null>(
        chrome.runtime,
        { type: "MAIL_AUTOPILOT_START" },
        null,
      );
      if (!res?.ok && res?.error) {
        apMessage.textContent = res.error;
        apMessage.className = "ap-msg err";
      }
    }
    await refresh();
  })();
});

apSkipUnchangedToggle.addEventListener("change", () => {
  void (async () => {
    await safeRuntimeMessage(
      chrome.runtime,
      {
        type: "MAIL_AUTOPILOT_SET_CONFIG",
        config: { skipUnchanged: apSkipUnchangedToggle.checked },
      },
      null,
    );
    await refresh();
  })();
});

apIncludeAllMailToggle.addEventListener("change", () => {
  void (async () => {
    await safeRuntimeMessage(
      chrome.runtime,
      {
        type: "MAIL_AUTOPILOT_SET_CONFIG",
        config: { includeAllMail: apIncludeAllMailToggle.checked },
      },
      null,
    );
    await refresh();
  })();
});

window.addEventListener("unload", () => {
  if (pollTimer !== null) clearInterval(pollTimer);
});

void refresh();
