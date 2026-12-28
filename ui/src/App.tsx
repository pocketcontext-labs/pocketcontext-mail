import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  LayoutDashboard,
  LogOut,
  Mail,
  Moon,
  Search,
  Sun,
  Users,
} from "lucide-react";
import { buildHashRoute, parseHashRoute } from "@pocketcontext/ui-kit";
import { api } from "./api";
import Brand from "./Brand";
import SignIn from "./SignIn";
import { useColorScheme } from "./theme";
import ContactsView from "./views/ContactsView";
import GuideView from "./views/GuideView";
import OverviewView from "./views/OverviewView";
import SearchView from "./views/SearchView";
import ThreadsView, { type ThreadFilter } from "./views/ThreadsView";

type TopSection = "overview" | "threads" | "contacts" | "search" | "guide";

const NAV_ITEMS: Array<{
  id: TopSection;
  label: string;
  href: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: "overview", label: "Overview", href: buildHashRoute([]), icon: LayoutDashboard },
  { id: "threads", label: "Threads", href: buildHashRoute(["threads"]), icon: Mail },
  { id: "contacts", label: "Contacts", href: buildHashRoute(["contacts"]), icon: Users },
  { id: "search", label: "Search", href: buildHashRoute(["search"]), icon: Search },
  { id: "guide", label: "Guide", href: buildHashRoute(["guide"]), icon: BookOpen },
];

function parseThreadFilter(raw?: string): ThreadFilter {
  if (raw === "inbox" || raw === "starred" || raw === "archived") return raw;
  return "all";
}

function readCurrentHash(): string {
  return typeof window !== "undefined" ? window.location.hash || "#/" : "#/";
}

export default function App() {
  const [scheme, setScheme] = useColorScheme();
  const [signedIn, setSignedIn] = useState<boolean>(() => api.isSignedIn());
  const [hash, setHash] = useState<string>(readCurrentHash);
  const [refreshTick, setRefreshTick] = useState(0);
  const lastSilentRefreshRef = useRef(0);

  useEffect(() => {
    const unsub = api.onAuthChange(() => setSignedIn(api.isSignedIn()));
    if (api.isSignedIn()) {
      void api.refreshAuth().then((ok) => setSignedIn(ok));
    }
    return unsub;
  }, []);

  useEffect(() => {
    const onHashChange = () => setHash(readCurrentHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Silent background refresh whenever the user returns to this browser tab.
  useEffect(() => {
    if (!signedIn) return;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastSilentRefreshRef.current < 1500) return;
      lastSilentRefreshRef.current = now;
      setRefreshTick((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [signedIn]);

  const handleHashRestored = useCallback((restored: string) => {
    if (restored) setHash(restored);
  }, []);

  if (!signedIn) {
    return <SignIn onHashRestored={handleHashRestored} />;
  }

  const route = parseHashRoute(hash);
  const first = route.segments[0] || "";
  const second = route.segments[1];

  const section: TopSection =
    first === "threads"
      ? "threads"
      : first === "contacts"
        ? "contacts"
        : first === "search"
          ? "search"
          : first === "guide"
            ? "guide"
            : "overview";

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--pc-bg)] text-[var(--pc-text)]">
      <header className="sticky top-0 z-30 border-b border-[var(--pc-border)] bg-[var(--pc-surface)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-4 min-w-0">
            <Brand href={buildHashRoute([])} />
            <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <a
                    key={item.id}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium no-underline transition-colors ${
                      active
                        ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]"
                        : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)] hover:text-[var(--pc-text)]"
                    }`}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{item.label}</span>
                  </a>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--icon"
              aria-label="Toggle color theme"
              title="Toggle color theme"
              onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
            >
              {scheme === "light" ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--sm"
              onClick={() => api.signOut()}
              aria-label="Sign out"
            >
              <LogOut size={15} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>

        <nav
          aria-label="Mobile navigation"
          className="md:hidden flex items-center gap-1 overflow-x-auto px-3 pb-2"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <a
                key={item.id}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium no-underline shrink-0 ${
                  active
                    ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]"
                    : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)]"
                }`}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{item.label}</span>
              </a>
            );
          })}
        </nav>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6">
        {section === "overview" && <OverviewView refreshTick={refreshTick} />}
        {section === "threads" && (
          <ThreadsView
            selectedThreadId={second}
            filter={parseThreadFilter(route.query.filter)}
            highlightedMsgId={route.query.msg}
            refreshTick={refreshTick}
          />
        )}
        {section === "contacts" && (
          <ContactsView selectedContactId={second} refreshTick={refreshTick} />
        )}
        {section === "search" && (
          <SearchView initialQuery={route.query.q || ""} refreshTick={refreshTick} />
        )}
        {section === "guide" && <GuideView highlightedTopic={route.query.topic} />}
      </main>
    </div>
  );
}
