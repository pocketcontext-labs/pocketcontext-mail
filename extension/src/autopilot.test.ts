// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  derivePopupControls,
  SerializedBatchQueue,
  type QueueStorage,
} from "@pocketcontext/ext-kit";
import {
  buildLiveThreadSummary,
  buildThreadWatermark,
  decideThreadSkip,
  detectGmailCircuitBreaker,
  selectNextInboxRow,
} from "./autopilot";
import { inspectInboxRows } from "./dom";

const FIXTURES_DIR = resolve(import.meta.dirname, "__fixtures__");

function loadFixtureDoc(filename: string): Document {
  const html = readFileSync(resolve(FIXTURES_DIR, filename), "utf8");
  return new DOMParser().parseFromString(html, "text/html");
}

function makeMemoryStorage<T>(): QueueStorage<T> {
  let buf: T[] = [];
  return {
    async load() {
      return [...buf];
    },
    async save(items: T[]) {
      buf = [...items];
    },
  };
}

describe("Gmail Autopilot skip engine & DOM-walker selection", () => {
  const NOW_MS = new Date(2026, 11, 27, 15, 0, 0, 0).getTime();

  it("skips unchanged threads with >0 messages and supports midnight rollover", () => {
    const wm = buildThreadWatermark(
      "18f3a1b2c3d4e5f6",
      "Q4 Launch Plan 🚀",
      "Here is the Q4 launch checklist",
      "23:55",
      3,
      NOW_MS - 4 * 3_600_000,
    );

    const exact = decideThreadSkip(
      { key: "18f3a1b2c3d4e5f6", previewHash: wm.previewHash, timeLabel: "23:55" },
      wm,
      true,
      NOW_MS,
    );
    expect(exact).toEqual({ skip: true, reason: "unchanged-exact" });

    const rollover = decideThreadSkip(
      { key: "18f3a1b2c3d4e5f6", previewHash: wm.previewHash, timeLabel: "Yesterday" },
      wm,
      true,
      NOW_MS,
    );
    expect(rollover).toEqual({ skip: true, reason: "unchanged-midnight-rollover" });
  });

  it("never skips previously-empty threads (messageCount === 0) or changed previews", () => {
    const emptyWm = buildThreadWatermark(
      "18f3a1b2c3d4e5f6",
      "Q4 Launch Plan",
      "Snippet",
      "10:42 AM",
      0,
      NOW_MS - 60_000,
    );

    const resEmpty = decideThreadSkip(
      { key: "18f3a1b2c3d4e5f6", previewHash: emptyWm.previewHash, timeLabel: "10:42 AM" },
      emptyWm,
      true,
      NOW_MS,
    );
    expect(resEmpty).toEqual({ skip: false, reason: "previously-empty" });

    const nonEmptyWm = { ...emptyWm, messageCount: 2 };
    const resChanged = decideThreadSkip(
      { key: "18f3a1b2c3d4e5f6", previewHash: "different-hash", timeLabel: "10:42 AM" },
      nonEmptyWm,
      true,
      NOW_MS,
    );
    expect(resChanged).toEqual({ skip: false, reason: "preview-changed" });

    const resDisabled = decideThreadSkip(
      { key: "18f3a1b2c3d4e5f6", previewHash: nonEmptyWm.previewHash, timeLabel: "10:42 AM" },
      nonEmptyWm,
      false,
      NOW_MS,
    );
    expect(resDisabled).toEqual({ skip: false, reason: "not-tracked" });
  });

  it("walks real happy-dom inbox rows and skips unchanged threads while selecting changed/new ones", () => {
    const doc = loadFixtureDoc("gmail_inbox.html");
    const { rows } = inspectInboxRows(
      doc,
      "https://mail.google.com/mail/u/0/#inbox",
      new Date(NOW_MS),
    );
    expect(rows).toHaveLength(3);

    const row1Summary = buildLiveThreadSummary(rows[0]);
    const tracked = {
      [rows[0].thread.thread_key]: {
        fingerprint: `${rows[0].thread.thread_key}:${row1Summary.previewHash}:${row1Summary.timeLabel}`,
        previewHash: row1Summary.previewHash,
        timeLabel: row1Summary.timeLabel,
        messageCount: 4,
        syncedAtMs: NOW_MS - 10_000,
      },
    };

    const visited = new Set<string>();
    const skipped = new Set<string>();
    const next = selectNextInboxRow(rows, visited, skipped, tracked, true, NOW_MS);

    expect(skipped.has(rows[0].thread.thread_key)).toBe(true);
    expect(next?.thread.thread_key).toBe(rows[1].thread.thread_key);
  });

  it("trips circuit breaker on Google login/challenge URLs or sign-in DOM, passes healthy Gmail", () => {
    const healthyDoc = loadFixtureDoc("gmail_inbox.html");
    expect(
      detectGmailCircuitBreaker(healthyDoc, "https://mail.google.com/mail/u/0/#inbox"),
    ).toBeNull();

    expect(
      detectGmailCircuitBreaker(
        healthyDoc,
        "https://accounts.google.com/v3/signin/challenge/pwd?continue=https://mail.google.com",
      ),
    ).toContain("Circuit breaker");

    const loginDoc = new DOMParser().parseFromString(
      `<html><body><form action="https://accounts.google.com/ServiceLogin"><input type="password" name="Passwd" /></form></body></html>`,
      "text/html",
    );
    expect(
      detectGmailCircuitBreaker(loginDoc, "https://mail.google.com/mail/u/0/"),
    ).toContain("Circuit breaker");
  });
});

describe("SerializedBatchQueue & Popup Contract integration", () => {
  it("drains concurrent enqueues cleanly to 0 under a single in-flight lock", async () => {
    const storage = makeMemoryStorage<{ id: number }>();
    const delivered: number[] = [];

    const queue = new SerializedBatchQueue(storage, async (batch) => {
      await new Promise((r) => setTimeout(r, 5));
      delivered.push(batch.id);
      return { ok: true, statusCode: 200 };
    });

    await Promise.all([
      queue.enqueue({ id: 1 }),
      queue.enqueue({ id: 2 }),
      queue.enqueue({ id: 3 }),
    ]);

    expect(await queue.size()).toBe(3);

    // Concurrent drainAll calls share the single lock and drain to 0 with no duplicate sends.
    const [r1, r2] = await Promise.all([queue.drainAll(), queue.drainAll()]);
    expect(r1).toEqual({ ok: true, sent: 3, remaining: 0 });
    expect(r2).toEqual({ ok: true, sent: 3, remaining: 0 });
    expect(delivered).toEqual([1, 2, 3]);
    expect(await queue.size()).toBe(0);
  });

  it("derives standardized popup controls with Sync now disabled at 0", () => {
    const idleEmpty = derivePopupControls({
      active: true,
      autopilotRunning: false,
      skipUnchanged: true,
      queuedCount: 0,
      syncingNow: false,
      lastError: "",
    });
    expect(idleEmpty).toEqual({
      primaryAutopilotLabel: "Start",
      syncButtonLabel: "Synced",
      syncButtonDisabled: true,
      showErrorBanner: false,
    });

    const runningQueued = derivePopupControls({
      active: true,
      autopilotRunning: true,
      skipUnchanged: true,
      queuedCount: 4,
      syncingNow: false,
      lastError: "HTTP 503",
    });
    expect(runningQueued).toEqual({
      primaryAutopilotLabel: "Stop",
      syncButtonLabel: "Sync now",
      syncButtonDisabled: false,
      showErrorBanner: true,
    });
  });
});
