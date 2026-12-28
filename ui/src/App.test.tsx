import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { validateHelpRegistry } from "./kit";
import { api, type GlobalSearchResponse } from "./api";
import App from "./App";
import Avatar, { unicodeInitials } from "./components/Avatar";
import { MAIL_HELP_REGISTRY, REQUIRED_HELP_TOPICS } from "./helpContent";

const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const SAMPLE_GLOBAL_SEARCH_RESPONSE: GlobalSearchResponse = {
  query: "roadmap",
  took_ms: 3,
  total: 3,
  has_more: false,
  highlight_terms: ["roadmap"],
  hits: [
    {
      type: "message",
      id: "msg_1",
      thread_id: "thr_1",
      subject: "Q4 Planning",
      sender_name: "Alice Example",
      sender_email: "alice@example.com",
      sender_avatar_data: SAMPLE_PNG_DATA_URI,
      snippet: "Let us finalize the roadmap by Friday.",
      timestamp: "2026-12-28T07:00:00Z",
      matched_fields: ["body"],
      has_attachments: true,
      is_from_me: false,
      score: 95,
    },
    {
      type: "thread",
      id: "thr_1",
      subject: "Q4 Planning",
      participants: "Alice Example",
      labels: ["Inbox", "Work"],
      snippet: "Let us finalize the roadmap.",
      timestamp: "2026-12-28T07:00:00Z",
      matched_fields: ["snippet"],
      is_starred: true,
      is_archived: false,
      has_note: true,
      message_count: 3,
      score: 80,
    },
    {
      type: "contact",
      id: "cnt_1",
      display_name: "Alice Example",
      email: "alice@example.com",
      domain: "example.com",
      avatar_data: SAMPLE_PNG_DATA_URI,
      snippet: "Leads roadmap reviews",
      timestamp: "2026-12-28T07:00:00Z",
      matched_fields: ["notes"],
      has_note: true,
      thread_count: 4,
      score: 60,
    },
  ],
  facets: {
    types: [
      { value: "thread", label: "Threads", count: 1 },
      { value: "message", label: "Messages", count: 1 },
      { value: "contact", label: "Contacts", count: 1 },
    ],
    dates: [
      { value: "7d", label: "Last 7 days", count: 3 },
      { value: "30d", label: "Last 30 days", count: 3 },
      { value: "90d", label: "Last 90 days", count: 3 },
      { value: "365d", label: "Last year", count: 3 },
    ],
    labels: [
      { value: "Inbox", label: "Inbox", count: 2 },
      { value: "Work", label: "Work", count: 2 },
    ],
    attributes: {
      starred: 1,
      archived: 0,
      with_attachments: 1,
      with_notes: 2,
      from_me: 0,
    },
  },
};

describe("PocketContext Mail UI invariants", () => {
  beforeEach(() => {
    window.location.hash = "#/";
    window.localStorage.clear();
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "refreshAuth").mockResolvedValue(true);
    vi.spyOn(api, "getOverview").mockResolvedValue({
      threads: 12,
      messages: 48,
      contacts: 9,
      archived: 3,
      active_tokens: 1,
      recent_threads: [
        {
          id: "thr_1",
          natural_key: "gm:abc123",
          thread_key: "abc123",
          subject: "Q4 Planning",
          snippet: "Let us finalize the roadmap.",
          participants: "Alice Example",
          labels_json: '["Work"]',
          is_archived: false,
          is_starred: true,
          list_order: 1,
          message_count: 3,
          last_message_at: "2026-12-28T07:00:00Z",
          gmail_url: "https://mail.google.com/mail/u/0/#all/abc123",
          notes: "",
        },
      ],
      recent_runs: [
        {
          id: "run_1",
          source: "extension",
          surface: "inbox",
          items_received: 5,
          items_upserted: 4,
          items_skipped: 1,
          created: "2026-12-28T07:05:00Z",
        },
      ],
    });
    vi.spyOn(api, "getWorkspaceInfo").mockResolvedValue({
      app: "pocketcontext-mail",
      display_name: "PocketContext Mail",
      version: "0.6.0",
      extension: {
        app_version: "0.6.0",
        download_path: "/api/mail/extension.zip",
        embedded_available: true,
        embedded_sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        embedded_size_bytes: 12345,
        github_repo: "pocketcontext-labs/pocketcontext-mail",
        github_release_tag: "v0.6.0",
        github_zip_url:
          "https://github.com/pocketcontext-labs/pocketcontext-mail/releases/download/v0.6.0/pocketcontext-mail-extension-v0.6.0.zip",
        github_sha256_url:
          "https://github.com/pocketcontext-labs/pocketcontext-mail/releases/download/v0.6.0/pocketcontext-mail-extension-v0.6.0.zip.sha256",
        install_dir: "~/.pocketcontext/extensions/pocketcontext-mail",
        last_seen_version: "0.5.0",
        last_seen_at: "2026-12-28T07:00:00Z",
        last_seen_label: "Work Chrome",
        update_available: true,
      },
    });
    vi.spyOn(api, "listTokens").mockResolvedValue([]);
    vi.spyOn(api, "getSettings").mockResolvedValue({ mcp_redirect_exceptions: [] });
    vi.spyOn(api, "listThreads").mockResolvedValue([]);
    vi.spyOn(api, "listContacts").mockResolvedValue([]);
    vi.spyOn(api, "globalSearch").mockResolvedValue(SAMPLE_GLOBAL_SEARCH_RESPONSE);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("passes validateHelpRegistry for every required view topic", () => {
    const missing = validateHelpRegistry(MAIL_HELP_REGISTRY, REQUIRED_HELP_TOPICS);
    expect(missing).toEqual([]);
  });

  it("converts data:image/png avatars to blob: URLs with zero raw data: URIs in DOM", () => {
    const { container } = render(
      <Avatar src={SAMPLE_PNG_DATA_URI} name="Alice Example" email="alice@example.com" />,
    );
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toMatch(/^blob:/);
    expect(container.querySelectorAll('img[src^="data:"]').length).toBe(0);
  });

  it("renders Unicode-safe initials fallback when no avatar image is provided", () => {
    expect(unicodeInitials("🚀 Rocket Team", "team@example.com")).toBe("🚀T");
    const { container } = render(<Avatar name="🚀 Rocket Team" email="team@example.com" />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "🚀 Rocket Team" }).textContent).toBe("🚀T");
  });

  it("navigates cleanly across hash routes including #/connect and #/search", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Overview/i })).toBeTruthy();
    });
    expect(screen.getByRole("heading", { level: 2, name: /Quick Global Search/i })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: /Recent Capture Batches/i })).toBeTruthy();

    // Verify Search ⌘K topbar button is visible on Overview
    expect(screen.getByTitle(/Open faceted Global Search/i)).toBeTruthy();

    window.location.hash = "#/connect";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Chrome & MCP/i })).toBeTruthy();
    });
    expect(screen.getByText("OAuth 2.1 + PKCE")).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: /Write-Only Chrome Ingest Tokens/i }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Copy Agent Prompt/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Download \.zip/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /or download from this server/i })).toBeTruthy();
    expect(screen.getByText("Terminal one-liner")).toBeTruthy();
    expect(screen.getByText(/Chrome extension update available/i)).toBeTruthy();
    expect(screen.getByTitle(/Chrome extension update available/i)).toBeTruthy();

    window.location.hash = "#/threads";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Threads/i })).toBeTruthy();
    });

    window.location.hash = "#/contacts";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Contacts/i })).toBeTruthy();
    });

    window.location.hash = "#/guide";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Guide/i })).toBeTruthy();
    });
  });

  it("opens faceted SearchView via Cmd+K shortcut and renders facets + highlighted hits", async () => {
    const { container } = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Overview/i })).toBeTruthy();
    });

    // Trigger Cmd+K shortcut
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Search/i })).toBeTruthy();
    });

    // Search ⌘K topbar button should be hidden while on #/search
    expect(screen.queryByTitle(/Open faceted Global Search/i)).toBeNull();

    // Enter query into faceted SearchView
    const input = screen.getByLabelText("Global search");
    fireEvent.change(input, { target: { value: "roadmap" } });

    await waitFor(() => {
      expect(api.globalSearch).toHaveBeenCalledWith(
        expect.objectContaining({ query: "roadmap", limit: 30, offset: 0 }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText(/All \(3\)/)).toBeTruthy();
    });
    expect(screen.getByText(/Threads \(1\)/)).toBeTruthy();
    expect(screen.getByText(/Messages \(1\)/)).toBeTruthy();
    expect(screen.getByText(/Contacts \(1\)/)).toBeTruthy();

    // Verify highlighted <mark> segments and direct jump links
    expect(container.querySelectorAll("mark").length).toBeGreaterThan(0);
    expect(container.querySelector('a[href="#/threads/thr_1?msg=msg_1"]')).not.toBeNull();
    expect(container.querySelector('a[href="#/threads/thr_1"]')).not.toBeNull();
    expect(container.querySelector('a[href="#/contacts/cnt_1"]')).not.toBeNull();

    // Zero raw data: URIs even when search hits include avatars
    expect(container.querySelectorAll('img[src^="data:"]').length).toBe(0);
  });

  it("opens the Backup & Restore modal from the sidebar and supports download and restore", async () => {
    const downloadSpy = vi.spyOn(api, "downloadPortableBackup").mockResolvedValue(undefined);
    const restoreSpy = vi.spyOn(api, "restorePortableBackup").mockResolvedValue({
      ok: true,
      app: "mail",
      version: "0.3.2",
      format: "drop-backup/v1",
      created_at: "2026-12-28T10:00:00Z",
      total_rows: 15,
      tables: { contacts: 3, ingest_runs: 2, messages: 7, threads: 3 },
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Overview/i })).toBeTruthy();
    });
    const initialOverviewCalls = vi.mocked(api.getOverview).mock.calls.length;

    // Click sidebar Backup button
    fireEvent.click(screen.getByRole("button", { name: /^Backup$/i }));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeTruthy();
    });
    expect(screen.getByRole("heading", { level: 2, name: /Backup & Restore/i })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: /Download Portable Backup/i })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: /Restore from Backup/i })).toBeTruthy();

    // Download button works
    fireEvent.click(screen.getByRole("button", { name: /Download Backup/i }));
    await waitFor(() => {
      expect(downloadSpy).toHaveBeenCalledTimes(1);
    });

    // Restore button disabled until a file is chosen
    const restoreBtn = screen.getByRole("button", { name: /Restore Backup/i }) as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(true);

    const fileInput = screen.getByLabelText(/Backup archive/i) as HTMLInputElement;
    const sampleZip = new File(["PK\x03\x04test"], "mail-backup.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [sampleZip] } });
    expect(restoreBtn.disabled).toBe(false);

    fireEvent.click(restoreBtn);
    await waitFor(() => {
      expect(restoreSpy).toHaveBeenCalledWith(sampleZip);
    });

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("Restored 15 rows");
    });

    // Restoring triggers a workspace refresh
    await waitFor(() => {
      expect(vi.mocked(api.getOverview).mock.calls.length).toBeGreaterThan(initialOverviewCalls);
    });
  });
});
