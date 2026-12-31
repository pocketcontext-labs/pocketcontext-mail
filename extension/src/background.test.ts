import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener<T extends unknown[] = unknown[]> = (...args: T) => void;

interface MockChromeEnv {
  storageData: Record<string, unknown>;
  tabs: Array<{ id?: number; url?: string; active?: boolean }>;
  alarms: Map<string, { name: string; periodInMinutes?: number }>;
  onInstalledListeners: Listener[];
  onStartupListeners: Listener[];
  onAlarmListeners: Listener<[{ name: string }]>[];
  createAlarmSpy: ReturnType<typeof vi.fn>;
  fetchSpy: ReturnType<typeof vi.fn>;
}

function setupMockChrome(): MockChromeEnv {
  const storageData: Record<string, unknown> = {
    mail_config: {
      serverUrl: "https://mail.pocketcontext.store",
      ingestToken: "mail_ing_0123456789abcdef0123456789abcdef",
      paused: false,
    },
    mail_queue: [],
  };
  const tabs: Array<{ id?: number; url?: string; active?: boolean }> = [];
  const alarms = new Map<string, { name: string; periodInMinutes?: number }>();
  const onInstalledListeners: Listener[] = [];
  const onStartupListeners: Listener[] = [];
  const onAlarmListeners: Listener<[{ name: string }]>[] = [];

  const createAlarmSpy = vi.fn((name: string, info: { periodInMinutes?: number }) => {
    alarms.set(name, { name, periodInMinutes: info.periodInMinutes });
  });

  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ sync_requests: [], count: 0 }), { status: 200 }));

  const chromeMock = {
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storageData[key] })),
        set: vi.fn(async (patch: Record<string, unknown>) => {
          Object.assign(storageData, patch);
        }),
      },
    },
    tabs: {
      get: vi.fn(async (tabId: number) => {
        const found = tabs.find((t) => t.id === tabId);
        if (!found) throw new Error("Tab not found");
        return found;
      }),
      query: vi.fn(async (queryInfo: { active?: boolean; url?: string }) => {
        return tabs.filter((t) => {
          if (queryInfo.active && !t.active) return false;
          if (queryInfo.url === "https://mail.google.com/*") {
            return typeof t.url === "string" && t.url.startsWith("https://mail.google.com/");
          }
          return true;
        });
      }),
      sendMessage: vi.fn(async () => ({ ok: true })),
    },
    alarms: {
      get: vi.fn(async (name: string) => alarms.get(name)),
      create: createAlarmSpy,
      clear: vi.fn(async (name: string) => alarms.delete(name)),
      onAlarm: {
        addListener: vi.fn((fn: Listener<[{ name: string }]>) => {
          onAlarmListeners.push(fn);
        }),
      },
    },
    runtime: {
      getManifest: vi.fn(() => ({ version: "0.6.1" })),
      onInstalled: {
        addListener: vi.fn((fn: Listener) => {
          onInstalledListeners.push(fn);
        }),
      },
      onStartup: {
        addListener: vi.fn((fn: Listener) => {
          onStartupListeners.push(fn);
        }),
      },
      onMessage: {
        addListener: vi.fn(),
      },
    },
  };

  vi.stubGlobal("chrome", chromeMock);
  vi.stubGlobal("fetch", fetchSpy);

  return {
    storageData,
    tabs,
    alarms,
    onInstalledListeners,
    onStartupListeners,
    onAlarmListeners,
    createAlarmSpy,
    fetchSpy,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("background sync-request gating & idle zero-wake behavior", () => {
  let env: MockChromeEnv;

  beforeEach(async () => {
    vi.resetModules();
    env = setupMockChrome();
    await import("./background");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers missing alarms onStartup without issuing any network requests", async () => {
    expect(env.onStartupListeners).toHaveLength(1);
    env.onStartupListeners[0]();
    await flushMicrotasks();

    expect(env.alarms.has("mail_flush_alarm")).toBe(true);
    expect(env.alarms.has("mail_sync_requests_alarm")).toBe(true);
    expect(env.fetchSpy).not.toHaveBeenCalled();

    // Subsequent onStartup does not recreate already-registered alarms.
    env.createAlarmSpy.mockClear();
    env.onStartupListeners[0]();
    await flushMicrotasks();
    expect(env.createAlarmSpy).not.toHaveBeenCalled();
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("makes zero HTTP requests on FLUSH_ALARM when the queue is empty", async () => {
    env.onAlarmListeners[0]({ name: "mail_flush_alarm" });
    await flushMicrotasks();
    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("skips GET /api/ingest/sync-requests when no Mail UI tab is open (even with Gmail open)", async () => {
    env.tabs.push({ id: 1, url: "https://mail.google.com/mail/u/0/#inbox", active: true });

    env.onAlarmListeners[0]({ name: "mail_sync_requests_alarm" });
    await flushMicrotasks();

    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("skips GET /api/ingest/sync-requests when no Gmail tab is open (even with Mail UI open)", async () => {
    env.tabs.push({ id: 2, url: "https://mail.pocketcontext.store/#/threads", active: true });

    env.onAlarmListeners[0]({ name: "mail_sync_requests_alarm" });
    await flushMicrotasks();

    expect(env.fetchSpy).not.toHaveBeenCalled();
  });

  it("fetches /api/ingest/sync-requests only when BOTH Mail UI tab and Gmail tab are open", async () => {
    env.tabs.push(
      { id: 1, url: "https://mail.google.com/mail/u/0/#inbox", active: false },
      { id: 2, url: "https://mail.pocketcontext.store/#/threads", active: true },
    );

    env.onAlarmListeners[0]({ name: "mail_sync_requests_alarm" });
    await flushMicrotasks();

    expect(env.fetchSpy).toHaveBeenCalledTimes(1);
    expect(env.fetchSpy.mock.calls[0]?.[0]).toBe("https://mail.pocketcontext.store/api/ingest/sync-requests");
  });
});
