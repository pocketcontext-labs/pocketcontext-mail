// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractGmailFromDOM,
  extractInboxThreads,
  extractOpenThread,
  extractThreadKeyFromHash,
  parseGmailDateLabel,
} from "./dom";

const FIXTURES_DIR = resolve(import.meta.dirname, "__fixtures__");

function loadFixtureDoc(filename: string): Document {
  const html = readFileSync(resolve(FIXTURES_DIR, filename), "utf8");
  return new DOMParser().parseFromString(html, "text/html");
}

describe("Gmail Web DOM extractors (happy-dom fixtures)", () => {
  const FIXED_NOW = new Date(2026, 11, 27, 15, 0, 0, 0); // Dec 27, 2026 15:00 local

  it("extracts inbox rows with thread keys, emojis, stripped SVG titles, labels, stars, list_order, and dates", () => {
    const doc = loadFixtureDoc("gmail_inbox.html");
    const res = extractInboxThreads(doc, "https://mail.google.com/mail/u/0/#inbox", FIXED_NOW);

    expect(res.view).toBe("inbox");
    expect(res.threads).toHaveLength(3);

    const [t1, t2, t3] = res.threads;

    // Row 1: legacy thread id, emoji preserved, SVG <title> stripped, starred via .T-KT-Jp
    expect(t1.thread_key).toBe("18f3a1b2c3d4e5f6");
    expect(t1.subject).toContain("Q4 Launch Plan");
    expect(t1.subject).toContain("🚀");
    expect(t1.subject).not.toContain("ic-label-work");
    expect(t1.snippet).toBe("Here is the Q4 launch checklist and metrics");
    expect(t1.participants).toBe("Alice Chen, Bob Lee");
    expect(t1.labels).toEqual(["Inbox", "Work"]);
    expect(t1.is_starred).toBe(true);
    expect(t1.is_archived).toBe(false);
    expect(t1.list_order).toBe(1);
    expect(t1.time_label).toBe("10:42 AM");
    expect(t1.last_message_at).toBeTruthy();

    // Row 2: data-thread-id cleaned, "Not starred" must be false, .y6 subject fallback, numeric date parsed
    expect(t2.thread_key).toBe("17987654321000");
    expect(t2.subject).toBe("December Invoice #4821");
    expect(t2.snippet).toBe("Your invoice for $120.00 is ready");
    expect(t2.labels).toEqual(["Inbox", "Finance"]);
    expect(t2.is_starred).toBe(false);
    expect(t2.is_archived).toBe(false); // in #inbox view
    expect(t2.list_order).toBe(2);
    expect(t2.time_label).toBe("12/07/2026");
    expect(t2.last_message_at).toBeTruthy();

    // Row 3: nested data-legacy-thread-id, starred via aria-label="Starred"
    expect(t3.thread_key).toBe("18f3000000000003");
    expect(t3.is_starred).toBe(true);
    expect(t3.list_order).toBe(3);

    // Contacts deduplicated across rows
    const emails = res.contacts.map((c) => c.email).sort();
    expect(emails).toEqual([
      "alice@acme.test",
      "billing@cloud.test",
      "bob@acme.test",
      "carol@partner.test",
    ]);
  });

  it("detects archived threads in #all view when the Inbox label is missing", () => {
    const doc = loadFixtureDoc("gmail_inbox.html");
    const res = extractInboxThreads(doc, "https://mail.google.com/mail/u/0/#all", FIXED_NOW);

    expect(res.view).toBe("all");
    expect(res.threads[0].is_archived).toBe(false); // has "Inbox" label
    expect(res.threads[1].is_archived).toBe(true);  // only "Finance" label -> archived!
    expect(res.threads[2].is_archived).toBe(false); // has "Inbox" label
  });

  it("extracts open thread messages, quoted replies, emojis, stripped SVG icons, attachments, and is_from_me", () => {
    const doc = loadFixtureDoc("gmail_thread.html");
    const res = extractOpenThread(
      doc,
      "#inbox/18f3a1b2c3d4e5f6",
      "https://mail.google.com/mail/u/0/#inbox/18f3a1b2c3d4e5f6",
      FIXED_NOW,
    );

    expect(res.thread).not.toBeNull();
    expect(res.thread!.thread_key).toBe("18f3a1b2c3d4e5f6");
    expect(res.thread!.subject).toBe("Q4 Launch Plan 🚀");
    expect(res.thread!.labels).toEqual(["Inbox", "Work"]);
    expect(res.thread!.is_starred).toBe(true);
    expect(res.thread!.message_count).toBe(2);

    expect(res.messages).toHaveLength(2);
    const [m1, m2] = res.messages;

    // Message 1: incoming from Alice with emoji, stripped SVG <title>, and 2 attachments
    expect(m1.message_uid).toBe("18f3a1b2c3d40001");
    expect(m1.sender_email).toBe("alice@acme.test");
    expect(m1.sender_name).toBe("Alice Chen");
    expect(m1.is_from_me).toBe(false);
    expect(m1.source).toBe("extension");
    expect(m1.recipients.map((r) => r.email)).toEqual(["alex@example.com", "bob@acme.test"]);
    expect(m1.body).toContain("Ready to launch the Q4 release? 🚀");
    expect(m1.body).toContain("Attached the board deck and metrics sheet.");
    expect(m1.body).not.toContain("wds-ic-forward");
    expect(m1.quoted_body).toBeUndefined();
    expect(m1.sent_at).toBeTruthy();

    expect(m1.attachments).toHaveLength(2);
    expect(m1.attachments[0]).toEqual({
      filename: "Q4-Launch-Plan.pdf",
      mime_type: "application/pdf",
      size_label: "420 KB",
      download_url: "https://mail.google.com/mail/u/0?ui=2&attid=0.1",
    });
    expect(m1.attachments[1]).toEqual({
      filename: "metrics.csv",
      size_label: "18 KB",
    });

    // Message 2: outgoing from Alex (is_from_me=true), emoji preserved, SVG title stripped, .gmail_quote separated
    expect(m2.message_uid).toBe("18f3a1b2c3d40002");
    expect(m2.sender_email).toBe("alex@example.com");
    expect(m2.is_from_me).toBe(true);
    expect(m2.body).toBe("Looks great, let's ship it! 🚀");
    expect(m2.body).not.toContain("tail-out");
    expect(m2.body).not.toContain("Alice Chen wrote");
    expect(m2.quoted_body).toContain("On Dec 27, 2026 Alice Chen wrote:");
    expect(m2.quoted_body).toContain("Ready to launch the Q4 release?");

    // Live DOM was never mutated by clone-based quote stripping
    expect(doc.querySelectorAll(".gmail_quote").length).toBeGreaterThan(0);
  });

  it("produces an IngestBatchPayload with source='extension' via extractGmailFromDOM", () => {
    const doc = loadFixtureDoc("gmail_thread.html");
    const { batch, diagnostics } = extractGmailFromDOM(
      doc,
      "https://mail.google.com/mail/u/0/#inbox/18f3a1b2c3d4e5f6",
      FIXED_NOW,
    );

    expect(batch.source).toBe("extension");
    expect(batch.surface).toBe("gmail_thread");
    expect(batch.threads).toHaveLength(1);
    expect(batch.messages).toHaveLength(2);
    expect(batch.contacts.length).toBe(3);
    expect(diagnostics.openThreadKey).toBe("18f3a1b2c3d4e5f6");
    expect(diagnostics.messagesExtracted).toBe(2);
  });

  it("extracts thread keys from Gmail hash routes and parses numeric dates safely", () => {
    expect(extractThreadKeyFromHash("#inbox/FMfcgzQXK123")).toBe("FMfcgzQXK123");
    expect(extractThreadKeyFromHash("#all/18f3a1b2c3d4e5f6")).toBe("18f3a1b2c3d4e5f6");
    expect(extractThreadKeyFromHash("#label/Work/18f3a1b2c3d4e5f6")).toBe("18f3a1b2c3d4e5f6");
    expect(extractThreadKeyFromHash("#inbox/p2")).toBe("");
    expect(extractThreadKeyFromHash("#inbox")).toBe("");

    // Anti-future-date guard via parseLocaleNumericDate: on Dec 27, 2026, "27/12/2026" is Dec 27
    const parsedEu = parseGmailDateLabel("27/12/2026", FIXED_NOW);
    expect(new Date(parsedEu).getMonth()).toBe(11);
    expect(new Date(parsedEu).getDate()).toBe(27);

    // Live Gmail Narrow No-Break Space (\u202f) date titles from real CDP recon
    const parsedNarrowNbsp = parseGmailDateLabel("Mon, Dec 28, 2026, 9:10\u202fAM", FIXED_NOW);
    expect(parsedNarrowNbsp).toBeTruthy();
    expect(new Date(parsedNarrowNbsp).getFullYear()).toBe(2026);
    expect(new Date(parsedNarrowNbsp).getMonth()).toBe(11);
    expect(new Date(parsedNarrowNbsp).getDate()).toBe(28);
  });

  it("prefers h2.hP[data-legacy-thread-id] over opaque FMfcgz hash and extracts img.ajn sender avatar_url", () => {
    const html = `<!doctype html><html><body>
      <div role="main">
        <h2 class="hP" data-thread-perm-id="thread-f:1885718305539493496" data-legacy-thread-id="1a2b6aced4220e78">Live Recon Thread</h2>
        <div class="adn ads" data-message-id="#msg-f:1885718305539493496" data-legacy-message-id="1a2b6aced4220e78">
          <img class="ajn ajo" src="https://lh3.googleusercontent.com/a-/ALV-UjXTestAvatar=s96-c" />
          <span class="gD" email="sender@example.test" name="Sender Example">Sender Example</span>
          <span class="g2" email="me@example.test" name="Me">me</span>
          <span class="g3" title="Dec 27, 2026, 9:45\u202fAM">Sun, Dec 27, 9:45\u202fAM</span>
          <div class="a3s aiL">Hello from live Gmail structure!</div>
        </div>
      </div>
    </body></html>`;
    const doc = new DOMParser().parseFromString(html, "text/html");
    const res = extractOpenThread(
      doc,
      "#inbox/FMfcgzQjhdfNNRNGwRtCtDfXXzXnKbzn",
      "https://mail.google.com/mail/u/0/#inbox/FMfcgzQjhdfNNRNGwRtCtDfXXzXnKbzn",
      FIXED_NOW,
    );
    expect(res.thread?.thread_key).toBe("1a2b6aced4220e78");
    expect(res.messages).toHaveLength(1);
    expect(res.messages[0].message_uid).toBe("1a2b6aced4220e78");
    const sender = res.contacts.find((c) => c.email === "sender@example.test");
    expect(sender?.avatar_url).toBe("https://lh3.googleusercontent.com/a-/ALV-UjXTestAvatar=s96-c");
  });
});
