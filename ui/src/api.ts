import PocketBase, { LocalAuthStore } from "pocketbase";
import { retryReadFetch, type ExtensionSetupInfo } from "./kit";

export const STORAGE_KEY = "pocketcontext.mail.reader.auth";
const DEFAULT_ORIGIN = "http://127.0.0.1:8111";
const LOCAL_EMAIL = "account@local.invalid";

export const pb = new PocketBase(
  typeof window !== "undefined" ? window.location.origin : DEFAULT_ORIGIN,
  new LocalAuthStore(STORAGE_KEY),
);
pb.autoCancellation(false);

export type AuthMode = "password" | "email";

export interface AuthModeInfo {
  mode: AuthMode;
  identitySignIn: boolean;
}

export interface MailAttachment {
  name: string;
  size?: string;
  mime_type?: string;
  type?: string;
}

export interface MailThread {
  id: string;
  natural_key: string;
  thread_key: string;
  subject: string;
  snippet: string;
  participants: string;
  labels_json: string;
  is_archived: boolean;
  is_starred: boolean;
  list_order: number;
  message_count: number;
  last_message_at: string;
  gmail_url: string;
  notes: string;
  created?: string;
  updated?: string;
}

export interface MailMessage {
  id: string;
  natural_key: string;
  thread_id: string;
  message_uid: string;
  sender_email: string;
  sender_name: string;
  sender_avatar_data?: string;
  recipients_json: string;
  body: string;
  quoted_body: string;
  attachments_json: string;
  sent_at: string;
  is_from_me: boolean;
  source: string;
  created?: string;
  updated?: string;
}

export interface MailContact {
  id: string;
  natural_key: string;
  email: string;
  display_name: string;
  domain: string;
  avatar_data: string;
  notes: string;
  thread_count: number;
  last_seen_at: string;
  created?: string;
  updated?: string;
}

export interface MailIngestRun {
  id: string;
  source: string;
  surface: string;
  items_received: number;
  items_upserted: number;
  items_skipped: number;
  created: string;
}

export interface MailTokenMeta {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string;
  revoked_at: string;
  created: string;
  active: boolean;
}

export interface MailOverview {
  threads: number;
  messages: number;
  contacts: number;
  archived: number;
  starred?: number;
  ingest_runs?: number;
  active_tokens?: number;
  recent_threads: MailThread[];
  recent_runs?: MailIngestRun[];
}

export interface SearchResult {
  id: string;
  kind: "message" | "thread" | "contact";
  thread_id?: string;
  message_id?: string;
  contact_id?: string;
  subject?: string;
  title?: string;
  sender_name?: string;
  sender_email?: string;
  snippet?: string;
  timestamp?: string;
  score?: number;
}

export interface GlobalSearchFacetBucket {
  value: string;
  label: string;
  count: number;
}

export interface GlobalSearchAttributeFacets {
  starred: number;
  archived: number;
  with_attachments: number;
  with_notes: number;
  from_me: number;
}

export interface GlobalSearchFacets {
  types: GlobalSearchFacetBucket[];
  dates: GlobalSearchFacetBucket[];
  labels: GlobalSearchFacetBucket[];
  attributes: GlobalSearchAttributeFacets;
}

export interface GlobalSearchHit {
  type: "thread" | "message" | "contact";
  id: string;
  score: number;
  snippet: string;
  timestamp: string;
  matched_fields: string[];

  thread_id?: string;
  subject?: string;
  participants?: string;
  labels?: string[];
  gmail_url?: string;
  is_starred?: boolean;
  is_archived?: boolean;
  message_count?: number;

  sender_name?: string;
  sender_email?: string;
  sender_avatar_data?: string;
  has_attachments?: boolean;
  is_from_me?: boolean;

  display_name?: string;
  email?: string;
  domain?: string;
  avatar_data?: string;
  thread_count?: number;

  has_note?: boolean;
}

export interface GlobalSearchResponse {
  query: string;
  took_ms: number;
  total: number;
  has_more: boolean;
  highlight_terms: string[];
  hits: GlobalSearchHit[];
  facets: GlobalSearchFacets;
}

export interface GlobalSearchParams {
  query?: string;
  types?: string[];
  date?: "7d" | "30d" | "90d" | "365d" | "all" | "";
  label?: string;
  starred?: boolean;
  archived?: boolean;
  with_attachments?: boolean;
  with_notes?: boolean;
  from_me?: boolean;
  sort?: "relevance" | "newest";
  limit?: number;
  offset?: number;
}

export interface ThreadDetailResponse {
  thread: MailThread;
  messages: MailMessage[];
}

export interface ContactDetailResponse {
  contact: MailContact;
  threads: MailThread[];
  messages?: MailMessage[];
}

export interface TokenCreateResponse {
  token: string;
  item?: MailTokenMeta;
  id?: string;
  token_prefix?: string;
}

export interface SyncRequestResponse {
  ok: boolean;
  gmail_url?: string;
}

export interface PortableRestoreResult {
  ok: boolean;
  app: string;
  version?: string;
  format: string;
  created_at?: string;
  total_rows: number;
  tables: Record<string, number>;
}

export interface WorkspaceInfo {
  app: string;
  display_name: string;
  version: string;
  commit?: string;
  extension?: ExtensionSetupInfo;
  portable_backup?: {
    format: string;
    backup_path: string;
    restore_path: string;
    max_bytes: number;
  };
}

export function errorMessage(err: unknown): string {
  if (!err) return "Something went wrong.";
  if (typeof err === "string") return err;
  if (typeof err === "object") {
    const anyErr = err as { response?: { message?: string }; message?: string };
    if (anyErr.response?.message) return anyErr.response.message;
    if (anyErr.message) return anyErr.message;
  }
  return "Request failed.";
}

async function authedJSON<T>(
  path: string,
  body?: unknown,
  opts: { idempotentRead?: boolean; keepalive?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (pb.authStore.token) {
    headers["Authorization"] = pb.authStore.token;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (opts.idempotentRead) {
    headers["X-PC-Idempotent-Read"] = "1";
  }

  const resp = await retryReadFetch(path, {
    method: "POST",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
    keepalive: opts.keepalive,
    maxAttempts: opts.idempotentRead ? 3 : 1,
    baseDelayMs: 300,
  });

  const text = await resp.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { message: text };
  }

  if (!resp.ok) {
    if (resp.status === 401) {
      pb.authStore.clear();
    }
    const msg =
      (parsed &&
      typeof parsed === "object" &&
      "message" in parsed &&
      typeof (parsed as { message: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : "") || `HTTP ${resp.status}`;
    throw new Error(msg);
  }
  return parsed as T;
}

export function parseJsonStringList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => {
          if (typeof item === "string") return item.trim();
          if (item && typeof item === "object") {
            const obj = item as { name?: string; email?: string };
            return (obj.name || obj.email || "").trim();
          }
          return "";
        })
        .filter(Boolean);
    }
  } catch {
    // Fallback for comma-separated values
    return trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function parseAttachments(raw: string | null | undefined): MailAttachment[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item): MailAttachment | null => {
        if (typeof item === "string" && item.trim()) {
          return { name: item.trim() };
        }
        if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          const name = String(obj.name || obj.filename || obj.title || "").trim();
          if (!name) return null;
          return {
            name,
            size: obj.size ? String(obj.size) : undefined,
            mime_type: obj.mime_type ? String(obj.mime_type) : undefined,
            type: obj.type ? String(obj.type) : undefined,
          };
        }
        return null;
      })
      .filter((x): x is MailAttachment => x !== null);
  } catch {
    return [];
  }
}

export function formatShortDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], sameYear
    ? { month: "short", day: "numeric" }
    : { year: "numeric", month: "short", day: "numeric" });
}

export function formatFullTimestamp(raw: string | null | undefined): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function buildGmailThreadUrl(thread: Pick<MailThread, "gmail_url" | "thread_key">): string {
  if (thread.gmail_url && /^https:\/\/mail\.google\.com\//i.test(thread.gmail_url)) {
    return thread.gmail_url;
  }
  if (thread.thread_key) {
    return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(thread.thread_key)}`;
  }
  return "https://mail.google.com/mail/u/0/#inbox";
}

export const api = {
  isSignedIn(): boolean {
    return pb.authStore.isValid;
  },

  onAuthChange(cb: () => void): () => void {
    return pb.authStore.onChange(() => cb());
  },

  signOut(): void {
    pb.authStore.clear();
  },

  async refreshAuth(): Promise<boolean> {
    if (!pb.authStore.token) return false;
    try {
      await pb.collection("users").authRefresh();
      return pb.authStore.isValid;
    } catch {
      pb.authStore.clear();
      return false;
    }
  },

  async loginMode(): Promise<AuthModeInfo> {
    const resp = await retryReadFetch("/api/bundle/auth-mode", {
      method: "GET",
      credentials: "same-origin",
      maxAttempts: 2,
    });
    if (!resp.ok) return { mode: "password", identitySignIn: false };
    const data = (await resp.json()) as {
      mode?: string;
      identitySignIn?: boolean;
      identity_sign_in?: boolean;
    };
    return {
      mode: data.mode === "email" ? "email" : "password",
      identitySignIn: Boolean(data.identitySignIn ?? data.identity_sign_in),
    };
  },

  async loginPassword(password: string): Promise<void> {
    await pb.collection("users").authWithPassword(LOCAL_EMAIL, password);
  },

  async loginCode(code: string): Promise<void> {
    const data = await authedJSON<{ token: string; record: Record<string, unknown> }>(
      "/api/bundle/redeem",
      { code: code.trim() },
    );
    pb.authStore.save(data.token, data.record as never);
  },

  async loginWithDrop(code: string, state: string): Promise<void> {
    const data = await authedJSON<{ token: string; record: Record<string, unknown> }>(
      "/api/drop/sign-in",
      { code, state },
    );
    pb.authStore.save(data.token, data.record as never);
  },

  async requestEmailLogin(email: string): Promise<string> {
    const res = await pb.collection("users").requestOTP(email.trim());
    return res.otpId;
  },

  async loginEmailCode(otpId: string, code: string): Promise<void> {
    await pb.collection("users").authWithOTP(otpId, code.trim());
  },

  async loginEmailLink(otpId: string, token: string): Promise<void> {
    await pb.collection("users").authWithOTP(otpId, token.trim());
  },

  read<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return authedJSON<T>("/api/mail/read", { op, input }, { idempotentRead: true });
  },

  write<T>(op: string, input: Record<string, unknown> = {}, opts?: { keepalive?: boolean }): Promise<T> {
    return authedJSON<T>("/api/mail/write", { op, input }, { keepalive: opts?.keepalive });
  },

  getWorkspaceInfo(): Promise<WorkspaceInfo> {
    return api.read<WorkspaceInfo>("workspace.info");
  },

  async getOverview(): Promise<MailOverview> {
    const raw = await api.read<Record<string, unknown>>("overview");
    return {
      threads: Number(raw.threads ?? raw.total_threads ?? 0),
      messages: Number(raw.messages ?? raw.total_messages ?? 0),
      contacts: Number(raw.contacts ?? raw.total_contacts ?? 0),
      archived: Number(raw.archived ?? raw.archived_threads ?? 0),
      starred: Number(raw.starred ?? raw.starred_threads ?? 0),
      ingest_runs: Number(raw.ingest_runs ?? 0),
      active_tokens: Number(raw.active_tokens ?? 0),
      recent_threads: Array.isArray(raw.recent_threads) ? (raw.recent_threads as MailThread[]) : [],
      recent_runs: Array.isArray(raw.recent_runs) ? (raw.recent_runs as MailIngestRun[]) : [],
    };
  },

  async listThreads(params: {
    filter?: "all" | "inbox" | "starred" | "archived";
    query?: string;
    limit?: number;
  } = {}): Promise<MailThread[]> {
    const raw = await api.read<Record<string, unknown> | MailThread[]>("thread.list", params);
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw.items)) return raw.items as MailThread[];
    if (Array.isArray(raw.threads)) return raw.threads as MailThread[];
    return [];
  },

  async getThread(id: string): Promise<ThreadDetailResponse> {
    const raw = await api.read<Record<string, unknown>>("thread.get", { id });
    const thread = (raw.thread ?? raw.item ?? raw) as MailThread;
    const messages = Array.isArray(raw.messages) ? (raw.messages as MailMessage[]) : [];
    return { thread, messages };
  },

  async saveThreadNote(id: string, notes: string): Promise<MailThread | null> {
    const raw = await api.write<Record<string, unknown>>("thread.note", { id, notes });
    return (raw.thread ?? raw.item ?? null) as MailThread | null;
  },

  async listContacts(params: { query?: string; limit?: number } = {}): Promise<MailContact[]> {
    const raw = await api.read<Record<string, unknown> | MailContact[]>("contact.list", params);
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw.items)) return raw.items as MailContact[];
    if (Array.isArray(raw.contacts)) return raw.contacts as MailContact[];
    return [];
  },

  async getContact(id: string): Promise<ContactDetailResponse> {
    const raw = await api.read<Record<string, unknown>>("contact.get", { id });
    const contact = (raw.contact ?? raw.item ?? raw) as MailContact;
    const threads = Array.isArray(raw.threads) ? (raw.threads as MailThread[]) : [];
    const messages = Array.isArray(raw.messages) ? (raw.messages as MailMessage[]) : [];
    return { contact, threads, messages };
  },

  async saveContactNote(id: string, notes: string): Promise<MailContact | null> {
    const raw = await api.write<Record<string, unknown>>("contact.note", { id, notes });
    return (raw.contact ?? raw.item ?? null) as MailContact | null;
  },

  async search(query: string, scope: "all" | "messages" | "threads" | "contacts" = "all", limit = 40): Promise<SearchResult[]> {
    const raw = await api.read<Record<string, unknown> | SearchResult[]>("search", {
      query,
      scope,
      limit,
    });
    if (Array.isArray(raw)) return raw;
    const list = (raw.results ?? raw.items ?? raw.hits ?? []) as SearchResult[];
    return Array.isArray(list) ? list : [];
  },

  globalSearch(params: GlobalSearchParams): Promise<GlobalSearchResponse> {
    const payload: Record<string, unknown> = {};
    if (params.query) payload.query = params.query;
    if (params.types && params.types.length > 0) payload.types = params.types;
    if (params.date && params.date !== "all") payload.date = params.date;
    if (params.label) payload.label = params.label;
    if (params.starred) payload.starred = true;
    if (params.archived) payload.archived = true;
    if (params.with_attachments) payload.with_attachments = true;
    if (params.with_notes) payload.with_notes = true;
    if (params.from_me) payload.from_me = true;
    if (params.sort) payload.sort = params.sort;
    if (typeof params.limit === "number") payload.limit = params.limit;
    if (typeof params.offset === "number") payload.offset = params.offset;
    return api.read<GlobalSearchResponse>("search.global", payload);
  },

  async getSettings(): Promise<{ mcp_redirect_exceptions: string[] }> {
    const raw = await api.read<{ mcp_redirect_exceptions?: string[] }>("settings.get");
    return {
      mcp_redirect_exceptions: Array.isArray(raw.mcp_redirect_exceptions)
        ? raw.mcp_redirect_exceptions
        : [],
    };
  },

  setMcpRedirectExceptions(exceptions: string[]): Promise<{ mcp_redirect_exceptions: string[] }> {
    return api.write<{ mcp_redirect_exceptions: string[] }>("settings.mcp_redirects.set", {
      exceptions,
    });
  },

  async listTokens(): Promise<MailTokenMeta[]> {
    const raw = await api.read<Record<string, unknown> | MailTokenMeta[]>("token.list");
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw.items)) return raw.items as MailTokenMeta[];
    if (Array.isArray(raw.tokens)) return raw.tokens as MailTokenMeta[];
    return [];
  },

  createToken(label: string): Promise<TokenCreateResponse> {
    return api.write<TokenCreateResponse>("token.create", { label });
  },

  revokeToken(id: string): Promise<{ ok: boolean }> {
    return api.write<{ ok: boolean }>("token.revoke", { id });
  },

  requestSync(input: {
    resource_type: "thread" | "contact" | "inbox";
    resource_id?: string;
    thread_key?: string;
    gmail_url?: string;
  }): Promise<SyncRequestResponse> {
    return api.write<SyncRequestResponse>("sync.request", input, { keepalive: true });
  },

  async downloadExtensionZip(filename?: string): Promise<void> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) {
      headers["Authorization"] = pb.authStore.token;
    }
    const resp = await fetch("/api/mail/extension.zip", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
    if (!resp.ok) {
      throw new Error(`Extension download failed (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename || "pocketcontext-mail-extension.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },

  async downloadPortableBackup(): Promise<void> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) {
      headers["Authorization"] = pb.authStore.token;
    }
    const resp = await fetch("/api/mail/portable-backup", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
    if (!resp.ok) {
      throw new Error(`Backup download failed (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pocketcontext-mail-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },

  async restorePortableBackup(file: File): Promise<PortableRestoreResult> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) {
      headers["Authorization"] = pb.authStore.token;
    }
    const form = new FormData();
    form.append("file", file);
    const resp = await fetch("/api/mail/portable-restore", {
      method: "POST",
      headers,
      body: form,
      credentials: "same-origin",
    });
    const text = await resp.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { message: text };
    }
    if (!resp.ok) {
      if (resp.status === 401) {
        pb.authStore.clear();
      }
      const msg =
        (parsed &&
        typeof parsed === "object" &&
        "message" in parsed &&
        typeof (parsed as { message: unknown }).message === "string"
          ? (parsed as { message: string }).message
          : "") || `Backup restore failed (HTTP ${resp.status})`;
      throw new Error(msg);
    }
    return parsed as PortableRestoreResult;
  },
};
