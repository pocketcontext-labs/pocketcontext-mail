import {
  buildHashRoute,
  validateHelpRegistry,
  type HelpTopic,
  type MirrorHelpRegistry,
} from "./kit";

export type HelpTopicId =
  | "overview"
  | "threads"
  | "archived"
  | "gmail_sync"
  | "contacts"
  | "search"
  | "connect"
  | "tokens"
  | "guide";

export interface MailHelpEntry extends HelpTopic {
  question: string;
  section: "workspace" | "gmail" | "setup";
  href?: string;
  hrefLabel?: string;
}

export const REQUIRED_HELP_TOPICS: HelpTopicId[] = [
  "overview",
  "threads",
  "archived",
  "gmail_sync",
  "contacts",
  "search",
  "connect",
  "tokens",
  "guide",
];

export const mailHelpEntries: Record<HelpTopicId, MailHelpEntry> = {
  overview: {
    id: "overview",
    title: "Overview",
    question: "What is Overview?",
    summary:
      "Your personal Gmail Web memory archive at a glance: saved threads, messages, contacts, archived conversations, quick global search, and recent capture batches.",
    steps: [
      "Click any summary card to jump straight to that view, or type in Quick Global Search (⌘K).",
      "Inspect Recent Capture Batches to verify passive Gmail Web syncs from your Chrome extension.",
      "Open Chrome & MCP to generate write-only ingest tokens or copy your Remote MCP endpoint.",
    ],
    section: "workspace",
    href: buildHashRoute([]),
    hrefLabel: "Open Overview",
  },
  threads: {
    id: "threads",
    title: "Threads",
    question: "How do Threads work in Mail?",
    summary:
      "A clean, calm mirror of your Gmail conversations with subjects, senders, labels, attachments, collapsible quoted replies, and neutral message counts—never fake unread badges.",
    steps: [
      "Filter by All, Inbox, Starred, or Archived on the left.",
      "Click any thread to read chronological messages, expand quoted replies, or inspect attachment chips.",
      "Use Add note in the top-right to save private, searchable context on any thread.",
    ],
    caveat: "Mail is a read-only passive archive; it never sends, deletes, or modifies emails in Gmail.",
    section: "gmail",
    href: buildHashRoute(["threads"]),
    hrefLabel: "Open Threads",
  },
  archived: {
    id: "archived",
    title: "Archived Mail",
    question: "How does Archived Mail stay organized?",
    summary:
      "Archived Gmail threads stay neatly in the Archived filter so they never crowd your inbox view while remaining fully searchable.",
    steps: [
      "Switch the filter to Archived inside Threads to browse archived conversations.",
      "Visit All Mail in Gmail Web while the Chrome extension is active to capture older archived threads.",
    ],
    section: "gmail",
    href: buildHashRoute(["threads"], { filter: "archived" }),
    hrefLabel: "Open Archived",
  },
  gmail_sync: {
    id: "gmail_sync",
    title: "Open in Gmail (Priority Sync)",
    question: "What happens when I click Open in Gmail?",
    summary:
      "Clicking Open in Gmail queues a priority sync request for that thread and opens it in Gmail Web so the extension immediately refreshes any newer replies.",
    steps: [
      "Click Open in Gmail on any thread header.",
      "As soon as Gmail Web loads that thread, your Chrome extension captures the latest messages into Mail.",
      "Return to this tab—Mail refreshes silently when you switch back.",
    ],
    section: "gmail",
    href: buildHashRoute(["threads"]),
    hrefLabel: "Browse Threads",
  },
  contacts: {
    id: "contacts",
    title: "Contacts & Private Notes",
    question: "How are Contacts organized?",
    summary:
      "Every email sender and correspondent is grouped into one contact profile with their avatar, email address, domain, thread count, linked conversations, and your private notes.",
    steps: [
      "Search by name, email address, or company domain.",
      "Click any contact to see every thread you share with them and keep private notes.",
    ],
    section: "workspace",
    href: buildHashRoute(["contacts"]),
    hrefLabel: "Open Contacts",
  },
  search: {
    id: "search",
    title: "Faceted Global Search",
    question: "How does Faceted Global Search work?",
    summary:
      "Ranks results across Threads, Messages, and Contacts with live date, label, and attribute facets, operators, and highlighted snippets. Press ⌘K (or Ctrl+K) anywhere to jump straight here.",
    steps: [
      'Use operators like "exact phrase", -exclude, from:, label:Inbox, has:attachment, is:starred, or has:note.',
      "Narrow results using the entity type pills or the left Facets sidebar (Date, Labels, Attributes).",
      "Click any match to jump directly to the highlighted message inside its thread, or to the contact profile.",
    ],
    section: "workspace",
    href: buildHashRoute(["search"]),
    hrefLabel: "Open Search",
  },
  connect: {
    id: "connect",
    title: "Chrome & MCP",
    question: "How do I connect Chrome or an AI assistant?",
    summary:
      "Connect your Chrome extension with a write-only ingest token and link MCP-compatible assistants (Claude, Cursor, ChatGPT) via OAuth 2.1 + PKCE.",
    steps: [
      "Copy your Remote MCP URL (/mcp) into your AI client and approve access with OAuth.",
      "Create a write-only mail_ing_… ingest token and paste it with your Server URL into the Chrome extension.",
      "Optionally add custom MCP OAuth redirect URI exceptions if your client uses a custom callback.",
    ],
    caveat: "Ingest tokens can only push Gmail captures; they can never read your archive or run SQL.",
    section: "setup",
    href: buildHashRoute(["connect"]),
    hrefLabel: "Open Chrome & MCP",
  },
  tokens: {
    id: "tokens",
    title: "Write-Only Extension Tokens",
    question: "Why are Extension tokens write-only?",
    summary:
      "An ingest token (mail_ing_...) lets the Chrome extension send Gmail captures and check pending sync requests, but it can never read your emails or access your account.",
    steps: [
      "Create one token per computer or Chrome profile with a clear label.",
      "Copy the token once into the PocketContext Mail extension popup.",
      "Revoke any token immediately if you stop using that browser.",
    ],
    caveat: "Tokens are shown only once at creation time for your security.",
    section: "setup",
    href: buildHashRoute(["connect"]),
    hrefLabel: "Manage Tokens",
  },
  guide: {
    id: "guide",
    title: "Using PocketContext Mail",
    question: "How do I get the most out of PocketContext Mail?",
    summary:
      "PocketContext Mail passively remembers the Gmail conversations you open in Chrome so you and your approved AI assistants can search them anytime.",
    steps: [
      "Create a write-only extension token on Overview and paste it into the Chrome extension.",
      "Use Gmail Web normally—threads, messages, and contacts appear here automatically.",
      "Click any ? icon anywhere in the app for a quick plain-language reminder.",
    ],
    section: "setup",
    href: buildHashRoute(["guide"]),
    hrefLabel: "Open Guide",
  },
};

export const MAIL_HELP_REGISTRY: MirrorHelpRegistry = {
  appName: "PocketContext Mail",
  sourceName: "Gmail Web",
  topics: mailHelpEntries,
};

export function validateMailHelpRegistry(): string[] {
  return validateHelpRegistry(MAIL_HELP_REGISTRY, REQUIRED_HELP_TOPICS);
}

export function guideHash(topic?: HelpTopicId): string {
  return buildHashRoute(["guide"], topic ? { topic } : undefined);
}
