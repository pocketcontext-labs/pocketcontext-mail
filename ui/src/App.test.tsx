import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { validateHelpRegistry } from "@pocketcontext/ui-kit";
import { api } from "./api";
import App from "./App";
import Avatar, { unicodeInitials } from "./components/Avatar";
import { MAIL_HELP_REGISTRY, REQUIRED_HELP_TOPICS } from "./helpContent";

const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("PocketContext Mail UI invariants", () => {
  beforeEach(() => {
    window.location.hash = "#/";
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "refreshAuth").mockResolvedValue(true);
    vi.spyOn(api, "getOverview").mockResolvedValue({
      threads: 12,
      messages: 48,
      contacts: 9,
      archived: 3,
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
    });
    vi.spyOn(api, "listTokens").mockResolvedValue([]);
    vi.spyOn(api, "listThreads").mockResolvedValue([]);
    vi.spyOn(api, "listContacts").mockResolvedValue([]);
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

  it("navigates cleanly across hash routes (#/ -> #/threads -> #/contacts -> #/guide)", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: /Overview/i })).toBeTruthy();
    });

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
});
