import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Download,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Moon,
  PanelLeft,
  Search,
  Sun,
  Users,
  X,
} from "lucide-react";
import { buildHashRoute, parseHashRoute } from "@pocketcontext/ui-kit";
import { api } from "./api";
import Brand from "./Brand";
import Help from "./Help";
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
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [backupError, setBackupError] = useState("");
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
    const onHashChange = () => {
      setMobileMenu(false);
      setHash(readCurrentHash());
    };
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

  const currentLabel = NAV_ITEMS.find((n) => n.id === section)?.label || "Overview";

  const sidebarContent = (isDrawer: boolean) => (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3.5 border-b border-[var(--pc-border)] flex items-center justify-between gap-2">
        <Brand href={buildHashRoute([])} />
        {isDrawer && (
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Close navigation"
            onClick={() => setMobileMenu(false)}
          >
            <X size={16} />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5" aria-label="Primary navigation">
        {NAV_ITEMS.map(({ id, label, href, icon: Icon }) => {
          const active = section === id;
          return (
            <a
              key={id}
              href={href}
              aria-current={active ? "page" : undefined}
              onClick={() => setMobileMenu(false)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors no-underline ${
                active
                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                  : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)] hover:text-[var(--pc-text)] font-medium"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </a>
          );
        })}
      </nav>

      <div className="px-3 py-2.5 border-t border-[var(--pc-border)] flex items-center justify-between gap-1">
        <button
          type="button"
          className="pc-btn pc-btn--ghost pc-btn--sm text-xs min-w-0 truncate"
          title="Download sanitized portable backup ZIP"
          onClick={() => {
            setBackupError("");
            void api.downloadPortableBackup().catch((err) => {
              setBackupError(err instanceof Error ? err.message : "Backup download failed.");
            });
          }}
        >
          <Download size={14} />
          <span className="truncate">Backup</span>
        </button>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Toggle color theme"
            title="Toggle color theme"
            onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
          >
            {scheme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => api.signOut()}
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-[var(--pc-bg)] text-[var(--pc-text)]">
      {/* Desktop sticky left sidebar (Stock Apps standard) */}
      <aside
        hidden={navCollapsed}
        className="hidden md:block shrink-0 w-[252px] border-r border-[var(--pc-border)] bg-[var(--pc-surface)] sticky top-0 h-dvh"
      >
        {sidebarContent(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenu && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
            onClick={() => setMobileMenu(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[min(280px,85vw)] bg-[var(--pc-surface)] h-full shadow-2xl border-r border-[var(--pc-border)]">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 px-4 md:px-6 py-3 border-b border-[var(--pc-border)] bg-[var(--pc-surface)]/95 backdrop-blur-sm">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              className="md:hidden pc-btn pc-btn--ghost pc-btn--icon"
              aria-label="Open navigation"
              onClick={() => setMobileMenu(true)}
            >
              <Menu size={18} />
            </button>
            <button
              type="button"
              className="hidden md:inline-flex pc-btn pc-btn--ghost pc-btn--icon"
              aria-label={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              title={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              onClick={() => setNavCollapsed((v) => !v)}
            >
              <PanelLeft size={16} />
            </button>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-1.5 text-sm text-[var(--pc-text-muted)] min-w-0"
            >
              <a
                href={buildHashRoute([])}
                className="hidden sm:inline shrink-0 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] no-underline"
              >
                Mail
              </a>
              <span className="hidden sm:inline opacity-45" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-[var(--pc-text)] truncate">{currentLabel}</span>
            </nav>
            <Help topic={section} />
          </div>
        </header>

        {backupError && (
          <div className="mx-4 md:mx-6 mt-4 pc-alert pc-alert--danger" role="alert">
            {backupError}
          </div>
        )}

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 md:px-6 py-5">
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
    </div>
  );
}
