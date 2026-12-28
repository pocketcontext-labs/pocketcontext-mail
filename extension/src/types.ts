import type { TrackedThreadWatermark } from "@pocketcontext/ext-kit";

export interface IngestContact {
  email: string;
  display_name?: string;
  domain?: string;
  avatar_data?: string;
  avatar_url?: string;
  last_seen_at?: string;
}

export interface IngestAttachment {
  filename: string;
  mime_type?: string;
  size_label?: string;
  download_url?: string;
}

export interface IngestRecipient {
  email: string;
  name?: string;
  role?: "to" | "cc" | "bcc";
}

export interface IngestThread {
  thread_key: string;
  subject: string;
  snippet?: string;
  participants?: string;
  labels: string[];
  labels_json?: string;
  is_archived: boolean;
  is_starred: boolean;
  list_order: number;
  message_count?: number;
  last_message_at?: string;
  time_label?: string;
  gmail_url?: string;
}

export interface IngestMessage {
  thread_key: string;
  message_uid: string;
  sender_email: string;
  sender_name?: string;
  recipients: IngestRecipient[];
  recipients_json?: string;
  body: string;
  quoted_body?: string;
  attachments: IngestAttachment[];
  attachments_json?: string;
  sent_at?: string;
  is_from_me: boolean;
  source: "extension";
}

export interface IngestBatchPayload {
  source: "extension";
  surface: string;
  page_url: string;
  refresh_completed_id?: string;
  contacts: IngestContact[];
  threads: IngestThread[];
  messages: IngestMessage[];
}

export interface PendingSyncRequest {
  id: string;
  resource_type: string;
  thread_key?: string;
  gmail_url?: string;
  subject_hash?: string;
  requested_at: string;
  expires_at?: string;
}

export interface PassiveDiagnostics {
  view: string;
  inboxRowsFound: number;
  openThreadKey: string;
  openMessagesFound: number;
  contactsExtracted: number;
  threadsExtracted: number;
  messagesExtracted: number;
  scannedAt: string;
}

export interface ExtensionConfig {
  serverUrl: string;
  ingestToken: string;
  paused: boolean;
}

export interface ExtensionStatus {
  configured: boolean;
  paused: boolean;
  queuedBatches: number;
  queuedItems: number;
  capturedToday: number;
  upsertedToday: number;
  totalSentItems: number;
  lastFlushAt: string;
  lastError: string;
  lastStatusCode: number;
}

export type TrackedThreadsMap = Record<string, TrackedThreadWatermark>;

export interface AutopilotStepRequest {
  visitedKeys: string[];
  trackedThreads: TrackedThreadsMap;
  skipUnchanged: boolean;
  includeAllMail: boolean;
  settleMs: number;
  resetToTop: boolean;
}

export interface AutopilotStepResult {
  ok: boolean;
  visitedThreadKey?: string;
  visitedLabel?: string;
  watermark?: TrackedThreadWatermark;
  skippedUnchangedCount?: number;
  skippedUnchangedKeys?: string[];
  messagesExtracted?: number;
  exhausted?: boolean;
  switchedToAllMail?: boolean;
  blockedReason?: string;
  canceled?: boolean;
  error?: string;
}
