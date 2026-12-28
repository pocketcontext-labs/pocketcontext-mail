import {
  extractCleanTextWithEmoji,
  parseLocaleNumericDate,
} from "@pocketcontext/ext-kit";
import type {
  IngestAttachment,
  IngestBatchPayload,
  IngestContact,
  IngestMessage,
  IngestRecipient,
  IngestThread,
  PassiveDiagnostics,
} from "./types";

export type GmailViewKind = "inbox" | "sent" | "all" | "starred" | "label" | "search" | "other";

export interface ExtractedInboxResult {
  threads: IngestThread[];
  contacts: IngestContact[];
  view: GmailViewKind;
}

export interface ExtractedInboxRow {
  thread: IngestThread;
  contacts: IngestContact[];
  element: HTMLElement;
}

export interface ExtractedOpenThreadResult {
  thread: IngestThread | null;
  messages: IngestMessage[];
  contacts: IngestContact[];
}

export interface ExtractedGmailDOM {
  batch: IngestBatchPayload;
  diagnostics: PassiveDiagnostics;
}

const HASH_VIEW_PREFIXES = new Set([
  "inbox",
  "all",
  "sent",
  "starred",
  "snoozed",
  "drafts",
  "imp",
  "important",
  "chats",
  "scheduled",
  "spam",
  "trash",
  "archive",
]);

function normalizeSpace(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\ufeff\u200e\u200f]/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function normalizeEmail(raw: string | null | undefined): string {
  const s = normalizeSpace(raw).toLowerCase();
  if (!s || !s.includes("@")) return "";
  return s;
}

function domainFromEmail(email: string): string {
  const idx = email.lastIndexOf("@");
  return idx > 0 ? email.slice(idx + 1).toLowerCase() : "";
}

function cleanGmailId(raw: string | null | undefined): string {
  const s = normalizeSpace(raw);
  if (!s) return "";
  return s.replace(/^#?(?:thread|msg)-[a-z]:/i, "").trim();
}

function extractHashFromHref(href: string): string {
  const idx = href.indexOf("#");
  return idx >= 0 ? href.slice(idx) : "";
}

function mailAccountBaseUrl(locationHref: string): string {
  const m = /^(https:\/\/mail\.google\.com\/mail\/u\/\d+)/i.exec(locationHref);
  return m ? m[1] : "https://mail.google.com/mail/u/0";
}

export function detectGmailViewFromHash(hash: string): GmailViewKind {
  const cleaned = (hash || "").replace(/^#/, "").trim().toLowerCase();
  if (!cleaned) return "inbox";
  const first = cleaned.split("/")[0] || "";
  if (first === "inbox" || first === "category") return "inbox";
  if (first === "sent") return "sent";
  if (first === "all" || first === "archive") return "all";
  if (first === "starred") return "starred";
  if (first === "label") return "label";
  if (first === "search") return "search";
  return "other";
}

/**
 * Extracts the thread key from a Gmail hash route such as:
 *   #inbox/FMfcgzQXK...
 *   #all/18f3a1b2c3d4e5f6
 *   #label/Work/FMfcgzQXK...
 *   #search/invoice/18f3a1b2c3d4e5f6
 */
export function extractThreadKeyFromHash(hash: string): string {
  const cleaned = (hash || "").replace(/^#/, "").split("?")[0].trim();
  if (!cleaned) return "";
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2) return "";

  const first = parts[0].toLowerCase();
  if (first === "label" || first === "search" || first === "category") {
    if (parts.length < 3) return "";
    return decodeURIComponent(parts[parts.length - 1]);
  }
  if (HASH_VIEW_PREFIXES.has(first)) {
    const candidate = decodeURIComponent(parts[parts.length - 1]);
    // Ignore pagination segments like #inbox/p2
    if (/^p\d+$/i.test(candidate)) return "";
    return candidate;
  }
  return "";
}

const CLOCK_ONLY_RE = /^(\d{1,2}):(\d{2})(?:\s*([ap]m))?$/i;
const MONTH_DAY_RE = /^([A-Za-z]{3,9})\s+(\d{1,2})(?:,?\s*(\d{4}))?$/;
const DAY_MONTH_RE = /^(\d{1,2})\s+([A-Za-z]{3,9})(?:,?\s*(\d{4}))?$/;

const MONTH_INDEX: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function applyAmPm(hour: number, ampm?: string): number {
  if (!ampm) return hour;
  const low = ampm.toLowerCase();
  if (low === "pm" && hour < 12) return hour + 12;
  if (low === "am" && hour === 12) return 0;
  return hour;
}

/**
 * Parses Gmail row dates and message timestamp titles into ISO-8601 UTC strings.
 * Uses `parseLocaleNumericDate` from `@pocketcontext/ext-kit` for numeric dates
 * (`12/07/2026`, `27/12/2026`) with anti-future-date protection.
 */
export function parseGmailDateLabel(raw: string | null | undefined, now: Date = new Date()): string {
  const cleaned = normalizeSpace(raw);
  if (!cleaned) return "";

  const lower = cleaned.toLowerCase();
  if (lower === "yesterday" || lower === "ieri") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0);
    return d.toISOString();
  }
  if (lower === "today" || lower === "oggi") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
    return d.toISOString();
  }

  // Clock-only label for today's emails (e.g. "10:42 AM" or "23:15")
  const clockMatch = CLOCK_ONLY_RE.exec(cleaned);
  if (clockMatch) {
    const hour = applyAmPm(Number(clockMatch[1]), clockMatch[3]);
    const minute = Number(clockMatch[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
      return d.toISOString();
    }
  }

  // Numeric slash/dot date (e.g. "12/07/2026" or "27/12/2026")
  const numericOnly = parseLocaleNumericDate(cleaned, "AUTO", now);
  if (numericOnly) {
    return numericOnly.toISOString();
  }

  // Numeric date + time (e.g. "12/07/2026, 2:14 PM" or "27/12/2026 14:14")
  const numWithTime = /^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})[\s,]+(\d{1,2}):(\d{2})(?:\s*([ap]m))?$/i.exec(cleaned);
  if (numWithTime) {
    const base = parseLocaleNumericDate(numWithTime[1], "AUTO", now);
    if (base) {
      const h = applyAmPm(Number(numWithTime[2]), numWithTime[4]);
      const m = Number(numWithTime[3]);
      base.setHours(h, m, 0, 0);
      return base.toISOString();
    }
  }

  // Short month + day (e.g. "Dec 27" or "27 Dec")
  const md = MONTH_DAY_RE.exec(cleaned);
  if (md) {
    const month = MONTH_INDEX[md[1].toLowerCase()];
    const day = Number(md[2]);
    if (month !== undefined && day >= 1 && day <= 31) {
      let year = md[3] ? Number(md[3]) : now.getFullYear();
      let d = new Date(year, month, day, 12, 0, 0, 0);
      if (!md[3] && d.getTime() > now.getTime() + 36 * 3_600_000) {
        year -= 1;
        d = new Date(year, month, day, 12, 0, 0, 0);
      }
      return d.toISOString();
    }
  }

  const dm = DAY_MONTH_RE.exec(cleaned);
  if (dm) {
    const day = Number(dm[1]);
    const month = MONTH_INDEX[dm[2].toLowerCase()];
    if (month !== undefined && day >= 1 && day <= 31) {
      let year = dm[3] ? Number(dm[3]) : now.getFullYear();
      let d = new Date(year, month, day, 12, 0, 0, 0);
      if (!dm[3] && d.getTime() > now.getTime() + 36 * 3_600_000) {
        year -= 1;
        d = new Date(year, month, day, 12, 0, 0, 0);
      }
      return d.toISOString();
    }
  }

  // Full Gmail timestamp titles such as "Dec 27, 2026, 2:14 PM" or "Sat, Dec 27, 2026 at 2:14 PM"
  const normalizedForNative = cleaned.replace(/\s+at\s+/i, ", ");
  const nativeMs = Date.parse(normalizedForNative);
  if (!Number.isNaN(nativeMs)) {
    return new Date(nativeMs).toISOString();
  }

  return "";
}

/**
 * Attempts to detect the signed-in Gmail user's email address from standard
 * Gmail account chrome (`aria-label="Google Account: ... (user@example.com)"` or title).
 */
export function detectSelfEmail(doc: Document): string {
  const emailRe = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/;
  const accountEl = doc.querySelector(
    'a[aria-label*="Google Account" i], button[aria-label*="Google Account" i], [data-ogsr-up] a[aria-label*="@"]',
  );
  if (accountEl) {
    const label = accountEl.getAttribute("aria-label") || "";
    const m = emailRe.exec(label);
    if (m) return m[1].toLowerCase();
  }
  const title = doc.title || "";
  const titleMatch = emailRe.exec(title);
  if (titleMatch) return titleMatch[1].toLowerCase();
  return "";
}

function isStarredWithin(root: Element): boolean {
  if (root.querySelector(".T-KT-Jp")) return true;
  const starCandidates = root.querySelectorAll('[aria-label], [data-tooltip], [title]');
  for (let i = 0; i < starCandidates.length; i++) {
    const el = starCandidates[i];
    const attrs = [
      el.getAttribute("aria-label") || "",
      el.getAttribute("data-tooltip") || "",
      el.getAttribute("title") || "",
    ];
    for (const val of attrs) {
      if (!val) continue;
      if (/\bnot\s+starred\b/i.test(val) || /\bunstar/i.test(val)) continue;
      if (/\bstarred\b/i.test(val)) return true;
    }
  }
  return false;
}

function extractLabels(root: Element, selector: string): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  const nodes = root.querySelectorAll(selector);
  for (let i = 0; i < nodes.length; i++) {
    const text = normalizeSpace(extractCleanTextWithEmoji(nodes[i]));
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(text);
  }
  return labels;
}

function extractThreadKeyFromRow(row: Element): string {
  const directLegacy = row.getAttribute("data-legacy-thread-id");
  if (directLegacy) return cleanGmailId(directLegacy);

  const nestedLegacy = row.querySelector("[data-legacy-thread-id]");
  if (nestedLegacy) {
    const v = cleanGmailId(nestedLegacy.getAttribute("data-legacy-thread-id"));
    if (v) return v;
  }

  const directThread = row.getAttribute("data-thread-id");
  if (directThread) return cleanGmailId(directThread);

  const nestedThread = row.querySelector("[data-thread-id]");
  if (nestedThread) {
    const v = cleanGmailId(nestedThread.getAttribute("data-thread-id"));
    if (v) return v;
  }

  return "";
}

/**
 * Inspects Gmail inbox / All Mail / Sent thread rows (`tr.zA`) and returns
 * both structured thread records and their DOM row elements for Autopilot.
 */
export function inspectInboxRows(
  doc: Document,
  locationHref?: string,
  now: Date = new Date(),
): { rows: ExtractedInboxRow[]; view: GmailViewKind } {
  const href = locationHref ?? doc.location?.href ?? "";
  const hash = extractHashFromHref(href) || doc.location?.hash || "";
  const view = detectGmailViewFromHash(hash);
  const baseUrl = mailAccountBaseUrl(href);

  const rowNodes = Array.from(doc.querySelectorAll("tr.zA"));
  const rows: ExtractedInboxRow[] = [];

  for (let i = 0; i < rowNodes.length; i++) {
    const row = rowNodes[i] as HTMLElement;
    const threadKey = extractThreadKeyFromRow(row);
    if (!threadKey) continue;

    const subjectEl = row.querySelector(".bog") || row.querySelector(".y6");
    const subject = normalizeSpace(extractCleanTextWithEmoji(subjectEl));

    const snippetEl = row.querySelector(".y2");
    const rawSnippet = normalizeSpace(extractCleanTextWithEmoji(snippetEl));
    const snippet = rawSnippet.replace(/^[\-–—]\s*/, "").trim();

    const timeSpan = row.querySelector("td.xW span[title], td.xW span, .xW span[title], .xW span");
    const timeLabel = normalizeSpace(extractCleanTextWithEmoji(timeSpan));
    const timeTitle = normalizeSpace(timeSpan?.getAttribute("title") || "");
    const lastMessageAt = parseGmailDateLabel(timeTitle || timeLabel, now);

    const senderNodes = Array.from(row.querySelectorAll(".yW [email], .yX [email], [email]"));
    const senderSeen = new Set<string>();
    const participantNames: string[] = [];
    const contacts: IngestContact[] = [];

    for (const sEl of senderNodes) {
      const email = normalizeEmail(sEl.getAttribute("email"));
      if (!email || senderSeen.has(email)) continue;
      senderSeen.add(email);

      const rawName = normalizeSpace(
        sEl.getAttribute("name") || extractCleanTextWithEmoji(sEl),
      );
      const displayName =
        rawName && rawName.toLowerCase() !== "me" && rawName.toLowerCase() !== email
          ? rawName
          : "";
      participantNames.push(displayName || email);
      contacts.push({
        email,
        display_name: displayName || undefined,
        domain: domainFromEmail(email) || undefined,
        last_seen_at: lastMessageAt || undefined,
      });
    }

    const labels = extractLabels(row, ".av, .at");
    if (view === "inbox" && !labels.some((l) => l.toLowerCase() === "inbox")) {
      labels.unshift("Inbox");
    } else if (view === "sent" && !labels.some((l) => l.toLowerCase() === "sent")) {
      labels.unshift("Sent");
    }
    const hasInboxLabel = labels.some((l) => l.toLowerCase() === "inbox");
    const isArchived = view === "all" && !hasInboxLabel;
    const isStarred = isStarredWithin(row);

    const thread: IngestThread = {
      thread_key: threadKey,
      subject,
      snippet,
      participants: participantNames.join(", "),
      labels,
      labels_json: JSON.stringify(labels),
      is_archived: isArchived,
      is_starred: isStarred,
      list_order: i + 1,
      last_message_at: lastMessageAt || undefined,
      time_label: timeLabel || undefined,
      gmail_url: `${baseUrl}/#${view === "all" ? "all" : "inbox"}/${threadKey}`,
    };

    rows.push({ thread, contacts, element: row });
  }

  return { rows, view };
}

/**
 * Pure extractor for Gmail inbox / All Mail rows (`tr.zA`).
 */
export function extractInboxThreads(
  doc: Document,
  locationHref?: string,
  now: Date = new Date(),
): ExtractedInboxResult {
  const { rows, view } = inspectInboxRows(doc, locationHref, now);
  const contactMap = new Map<string, IngestContact>();
  for (const r of rows) {
    for (const c of r.contacts) {
      const prev = contactMap.get(c.email);
      if (!prev || (!prev.display_name && c.display_name)) {
        contactMap.set(c.email, { ...prev, ...c });
      }
    }
  }
  return {
    threads: rows.map((r) => r.thread),
    contacts: Array.from(contactMap.values()),
    view,
  };
}

function parseDownloadUrlAttr(raw: string): { mime_type?: string; filename?: string; download_url?: string } {
  const m = /^([^:]+):([^:]+):(https?:\/\/.+)$/i.exec(raw.trim());
  if (!m) return {};
  return {
    mime_type: m[1].trim() || undefined,
    filename: decodeURIComponent(m[2].trim()) || undefined,
    download_url: m[3].trim() || undefined,
  };
}

function extractAttachmentsFromMessage(msgEl: Element): IngestAttachment[] {
  const attachments: IngestAttachment[] = [];
  const seen = new Set<string>();

  const cards = Array.from(
    msgEl.querySelectorAll(".aQH [download_url], .aQH .aZo, [download_url]"),
  );

  for (const card of cards) {
    const dlRaw = card.getAttribute("download_url") || card.querySelector("[download_url]")?.getAttribute("download_url") || "";
    const parsed = dlRaw ? parseDownloadUrlAttr(dlRaw) : {};
    const nameEl = card.querySelector(".aV3") || (card.classList.contains("aV3") ? card : null);
    const filename = normalizeSpace(extractCleanTextWithEmoji(nameEl)) || parsed.filename || "";
    if (!filename) continue;

    const sizeEl = card.querySelector(".SaH2Ve, .aZi");
    const sizeLabel = normalizeSpace(extractCleanTextWithEmoji(sizeEl)) || undefined;
    const dedupKey = `${filename.toLowerCase()}|${parsed.download_url || ""}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    attachments.push({
      filename,
      mime_type: parsed.mime_type,
      size_label: sizeLabel,
      download_url: parsed.download_url,
    });
  }

  // Fallback for `.aQH .aV3` spans not wrapped in a `[download_url]` card
  const bareNames = Array.from(msgEl.querySelectorAll(".aQH .aV3"));
  for (const nameEl of bareNames) {
    const filename = normalizeSpace(extractCleanTextWithEmoji(nameEl));
    if (!filename) continue;
    const alreadyPresent = attachments.some((a) => a.filename.toLowerCase() === filename.toLowerCase());
    if (alreadyPresent) continue;
    const container = nameEl.closest(".aZo, .aQH > span, .aQH > div");
    const sizeEl = container?.querySelector(".SaH2Ve, .aZi") || null;
    const sizeLabel = normalizeSpace(extractCleanTextWithEmoji(sizeEl)) || undefined;
    attachments.push({ filename, size_label: sizeLabel });
  }

  return attachments;
}

function extractBodyAndQuoted(msgEl: Element): { body: string; quoted_body: string } {
  const bodyEl = msgEl.querySelector(".a3s.aiL") || msgEl.querySelector(".a3s");
  if (!bodyEl) return { body: "", quoted_body: "" };

  // Clone so we NEVER mutate live Gmail DOM nodes.
  const clone = bodyEl.cloneNode(true) as Element;
  const quoteCandidates = Array.from(
    clone.querySelectorAll(".gmail_quote, .gmail_extra, blockquote.gmail_quote"),
  );
  // Keep only outermost quote blocks so nested blockquotes are not duplicated.
  const topQuotes = quoteCandidates.filter(
    (q) => !quoteCandidates.some((other) => other !== q && other.contains(q)),
  );

  const quotedParts: string[] = [];
  for (const q of topQuotes) {
    const txt = extractCleanTextWithEmoji(q);
    if (txt) quotedParts.push(txt);
    q.remove();
  }

  // Strip Gmail's collapsed trim toggle button ("...") if left behind.
  const trimToggles = Array.from(clone.querySelectorAll(".ajR, .ajT"));
  for (const t of trimToggles) t.remove();

  const body = extractCleanTextWithEmoji(clone);
  const quoted_body = quotedParts.join("\n\n").trim();
  return { body, quoted_body };
}

function collectMessageContainers(doc: Document): Element[] {
  const byAttr = Array.from(doc.querySelectorAll("[data-message-id]"));
  const byClass = Array.from(doc.querySelectorAll(".adn"));
  const containers: Element[] = [...byAttr];

  for (const el of byClass) {
    const related = byAttr.some((m) => m === el || m.contains(el) || el.contains(m));
    if (!related) containers.push(el);
  }
  return containers;
}

/**
 * Pure extractor for an open Gmail thread view (`h2.hP`, `[data-message-id]` / `.adn`, `.a3s.aiL`).
 */
export function extractOpenThread(
  doc: Document,
  locationHash?: string,
  locationHref?: string,
  now: Date = new Date(),
): ExtractedOpenThreadResult {
  const href = locationHref ?? doc.location?.href ?? "";
  const hash = locationHash ?? (extractHashFromHref(href) || doc.location?.hash || "");
  const view = detectGmailViewFromHash(hash);
  const baseUrl = mailAccountBaseUrl(href);

  const subjectEl = doc.querySelector("h2.hP");
  const subject = normalizeSpace(extractCleanTextWithEmoji(subjectEl));

  const containers = collectMessageContainers(doc);
  const legacyThreadEl =
    subjectEl?.getAttribute("data-legacy-thread-id")
      ? subjectEl
      : doc.querySelector("h2.hP[data-legacy-thread-id], .ha [data-legacy-thread-id], [data-legacy-thread-id]:not(tr.zA):not(tr.zA *)");
  const threadIdEl =
    doc.querySelector("h2.hP[data-thread-id], .ha [data-thread-id], [data-thread-id]:not(tr.zA):not(tr.zA *)");

  const threadKey =
    cleanGmailId(legacyThreadEl?.getAttribute("data-legacy-thread-id")) ||
    cleanGmailId(threadIdEl?.getAttribute("data-thread-id")) ||
    extractThreadKeyFromHash(hash);

  if (!threadKey && !subject && containers.length === 0) {
    return { thread: null, messages: [], contacts: [] };
  }

  const effectiveThreadKey = threadKey || "unknown-thread";
  const selfEmail = detectSelfEmail(doc);
  const contactMap = new Map<string, IngestContact>();
  const participantNames: string[] = [];
  const participantSeen = new Set<string>();
  const messages: IngestMessage[] = [];
  let latestSentAt = "";

  const recordContact = (email: string, name: string, seenAt: string, avatarUrl = "") => {
    if (!email) return;
    const cleanName = name && name.toLowerCase() !== "me" && name.toLowerCase() !== email ? name : "";
    if (!participantSeen.has(email)) {
      participantSeen.add(email);
      participantNames.push(cleanName || email);
    }
    const prev = contactMap.get(email);
    const validAvatar =
      /^https:\/\/[^/]*googleusercontent\.com\//i.test(avatarUrl) &&
      !/profile_mask/i.test(avatarUrl)
        ? avatarUrl
        : "";
    contactMap.set(email, {
      email,
      display_name: cleanName || prev?.display_name || undefined,
      domain: domainFromEmail(email) || prev?.domain || undefined,
      avatar_url: validAvatar || prev?.avatar_url || undefined,
      last_seen_at: seenAt || prev?.last_seen_at || undefined,
    });
  };

  for (let i = 0; i < containers.length; i++) {
    const el = containers[i];
    const messageUid =
      cleanGmailId(el.getAttribute("data-legacy-message-id")) ||
      cleanGmailId(el.querySelector("[data-legacy-message-id]")?.getAttribute("data-legacy-message-id")) ||
      cleanGmailId(el.getAttribute("data-message-id")) ||
      `${effectiveThreadKey}:msg:${i + 1}`;

    const senderEl = el.querySelector("span.gD[email]") || el.querySelector(".gE [email]");
    const senderEmail = normalizeEmail(senderEl?.getAttribute("email"));
    const senderNameAttr = normalizeSpace(senderEl?.getAttribute("name"));
    const senderText = normalizeSpace(extractCleanTextWithEmoji(senderEl));
    const senderName =
      senderNameAttr && senderNameAttr.toLowerCase() !== "me"
        ? senderNameAttr
        : senderText && senderText.toLowerCase() !== "me"
          ? senderText
          : "";

    const isFromMe = Boolean(
      (selfEmail && senderEmail === selfEmail) ||
        senderText.toLowerCase() === "me" ||
        senderNameAttr.toLowerCase() === "me" ||
        el.getAttribute("data-is-me") === "true",
    );

    const timeEl = el.querySelector("span.g3[title]") || el.querySelector("span.g3");
    const rawTime = normalizeSpace(timeEl?.getAttribute("title") || extractCleanTextWithEmoji(timeEl));
    const sentAt = parseGmailDateLabel(rawTime, now);
    if (sentAt && (!latestSentAt || sentAt > latestSentAt)) {
      latestSentAt = sentAt;
    }

    const recipients: IngestRecipient[] = [];
    const recipientSeen = new Set<string>();
    const recipNodes = Array.from(el.querySelectorAll("span.g2[email]"));
    for (const rEl of recipNodes) {
      const rEmail = normalizeEmail(rEl.getAttribute("email"));
      if (!rEmail || recipientSeen.has(rEmail)) continue;
      recipientSeen.add(rEmail);
      const rName = normalizeSpace(rEl.getAttribute("name") || extractCleanTextWithEmoji(rEl));
      const cleanRName = rName && rName.toLowerCase() !== "me" && rName.toLowerCase() !== rEmail ? rName : undefined;
      recipients.push({
        email: rEmail,
        name: cleanRName,
      });
      recordContact(rEmail, cleanRName || "", sentAt);
    }

    if (senderEmail) {
      const avatarImg = el.querySelector<HTMLImageElement>(
        "img.ajn[src*='googleusercontent.com'], img[src*='googleusercontent.com']",
      );
      const senderAvatarUrl = (avatarImg?.getAttribute("src") || "").trim();
      recordContact(senderEmail, senderName, sentAt, senderAvatarUrl);
    }

    const { body, quoted_body } = extractBodyAndQuoted(el);
    const attachments = extractAttachmentsFromMessage(el);

    messages.push({
      thread_key: effectiveThreadKey,
      message_uid: messageUid,
      sender_email: senderEmail,
      sender_name: senderName || undefined,
      recipients,
      recipients_json: JSON.stringify(recipients),
      body,
      quoted_body: quoted_body || undefined,
      attachments,
      attachments_json: JSON.stringify(attachments),
      sent_at: sentAt || undefined,
      is_from_me: isFromMe,
      source: "extension",
    });
  }

  const headerRoot = doc.querySelector(".ha") || doc.body;
  const labels = headerRoot ? extractLabels(headerRoot, ".hN, .av") : [];
  const hasInboxLabel = labels.some((l) => l.toLowerCase() === "inbox");
  const isArchived = view === "all" && !hasInboxLabel;
  const isStarred = headerRoot ? isStarredWithin(headerRoot) : false;

  const lastBody = messages.length > 0 ? messages[messages.length - 1].body : "";
  const snippet = lastBody.replace(/\s+/g, " ").trim().slice(0, 180);

  const thread: IngestThread = {
    thread_key: effectiveThreadKey,
    subject,
    snippet: snippet || undefined,
    participants: participantNames.join(", "),
    labels,
    labels_json: JSON.stringify(labels),
    is_archived: isArchived,
    is_starred: isStarred,
    list_order: 0,
    message_count: messages.length,
    last_message_at: latestSentAt || undefined,
    gmail_url: `${baseUrl}/#all/${effectiveThreadKey}`,
  };

  return {
    thread,
    messages,
    contacts: Array.from(contactMap.values()),
  };
}

/**
 * Combined read-only Gmail Web DOM snapshot for passive capture & Autopilot.
 */
export function extractGmailFromDOM(
  doc: Document,
  locationHref: string,
  now: Date = new Date(),
): ExtractedGmailDOM {
  const hash = extractHashFromHref(locationHref) || doc.location?.hash || "";
  const inbox = extractInboxThreads(doc, locationHref, now);
  const open = extractOpenThread(doc, hash, locationHref, now);

  const threadMap = new Map<string, IngestThread>();
  for (const t of inbox.threads) {
    threadMap.set(t.thread_key, t);
  }
  if (open.thread && open.thread.thread_key && open.thread.thread_key !== "unknown-thread") {
    const prev = threadMap.get(open.thread.thread_key);
    threadMap.set(open.thread.thread_key, {
      ...prev,
      ...open.thread,
      list_order: prev?.list_order ?? open.thread.list_order,
      labels: open.thread.labels.length > 0 ? open.thread.labels : prev?.labels || [],
      labels_json: JSON.stringify(
        open.thread.labels.length > 0 ? open.thread.labels : prev?.labels || [],
      ),
    });
  }

  const contactMap = new Map<string, IngestContact>();
  for (const c of [...inbox.contacts, ...open.contacts]) {
    const prev = contactMap.get(c.email);
    contactMap.set(c.email, {
      email: c.email,
      display_name: c.display_name || prev?.display_name,
      domain: c.domain || prev?.domain,
      last_seen_at: c.last_seen_at || prev?.last_seen_at,
    });
  }

  const threads = Array.from(threadMap.values());
  const contacts = Array.from(contactMap.values());
  const messages = open.messages;

  const surface = open.thread && messages.length > 0 ? "gmail_thread" : `gmail_${inbox.view}`;

  return {
    batch: {
      source: "extension",
      surface,
      page_url: locationHref,
      contacts,
      threads,
      messages,
    },
    diagnostics: {
      view: inbox.view,
      inboxRowsFound: inbox.threads.length,
      openThreadKey: open.thread?.thread_key || "",
      openMessagesFound: messages.length,
      contactsExtracted: contacts.length,
      threadsExtracted: threads.length,
      messagesExtracted: messages.length,
      scannedAt: now.toISOString(),
    },
  };
}
