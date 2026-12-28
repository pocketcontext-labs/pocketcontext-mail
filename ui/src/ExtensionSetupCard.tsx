import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Puzzle,
  Sparkles,
  Terminal,
} from "lucide-react";
import { buildExtensionSetupPlan, type ExtensionSetupInfo } from "./kit";
import { api, errorMessage } from "./api";

interface ExtensionSetupCardProps {
  info?: ExtensionSetupInfo | null;
  origin: string;
}

export default function ExtensionSetupCard({ info, origin }: ExtensionSetupCardProps) {
  const [promptCopied, setPromptCopied] = useState(false);
  const [cmdCopied, setCmdCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  const plan = useMemo(
    () =>
      buildExtensionSetupPlan(info, {
        appId: "pocketcontext-mail",
        displayName: "PocketContext Mail",
        sourceName: "Gmail Web",
        tokenPrefix: "mail_ing_",
        serverOrigin: origin,
      }),
    [info, origin],
  );

  const copyText = (text: string, onSuccess: () => void) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        onSuccess();
      })
      .catch(() => {});
  };

  const handleCopyPrompt = () => {
    copyText(plan.agentPrompt, () => {
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2000);
    });
  };

  const handleCopyCommand = () => {
    if (!plan.terminalCommand) return;
    copyText(plan.terminalCommand, () => {
      setCmdCopied(true);
      window.setTimeout(() => setCmdCopied(false), 2000);
    });
  };

  const handleServerDownload = async () => {
    setDownloading(true);
    setDownloadError("");
    try {
      await api.downloadExtensionZip(plan.zipFilename);
    } catch (err) {
      setDownloadError(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const hasBothDownloads = Boolean(plan.githubZipUrl && plan.embeddedAvailable);

  return (
    <section className="pc-card p-6 space-y-4" aria-label="Chrome Extension Setup">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold m-0 inline-flex items-center gap-1.5">
            <Puzzle size={16} className="text-[var(--pc-accent)]" aria-hidden="true" />
            <span>Passive Chrome Extension Setup</span>
          </h2>
          <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
            Install or update the exact matching Chrome MV3 extension in a fixed local folder (
            <code>{plan.installDir}</code>) so your Extension ID, Server URL, and Ingest Token stay
            preserved across upgrades.
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="pc-chip pc-chip--accent" title="Running PocketContext Mail version">
            {plan.versionLabel}
          </span>
          {plan.lastSeenVersion && (
            <span
              className={`pc-chip ${plan.hasUpdate ? "pc-chip--warn" : "pc-chip--neutral"}`}
              title={
                plan.lastSeenLabel
                  ? `Last seen from ${plan.lastSeenLabel}`
                  : "Last connected Chrome extension version"
              }
            >
              Connected: v{plan.lastSeenVersion.replace(/^v/, "")}
            </span>
          )}
        </div>
      </div>

      {plan.hasUpdate && (
        <div role="status" className="pc-alert pc-alert--warn">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5 text-xs">
            <div className="font-semibold">
              Chrome extension update available ({plan.versionLabel})
            </div>
            <p className="m-0">
              Your extension last reported <code>v{plan.lastSeenVersion.replace(/^v/, "")}</code>,
              while this server is running <code>{plan.versionLabel}</code>. Extract the new ZIP
              into <code>{plan.installDir}</code> and click <strong>Reload (↻)</strong> in{" "}
              <code>chrome://extensions</code> — your settings stay intact.
            </p>
          </div>
        </div>
      )}

      {downloadError && (
        <div role="alert" className="pc-alert pc-alert--danger text-xs">
          {downloadError}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          className="pc-btn pc-btn--primary"
          onClick={handleCopyPrompt}
        >
          {promptCopied ? (
            <Check size={15} aria-hidden="true" />
          ) : (
            <Sparkles size={15} aria-hidden="true" />
          )}
          <span>{promptCopied ? "Copied Agent Prompt" : "Copy Agent Prompt"}</span>
        </button>

        {plan.githubZipUrl ? (
          <a
            href={plan.githubZipUrl}
            target="_blank"
            rel="noopener noreferrer"
            download={plan.zipFilename}
            className="pc-btn pc-btn--secondary"
          >
            <Download size={15} aria-hidden="true" />
            <span>Download .zip</span>
          </a>
        ) : plan.embeddedAvailable ? (
          <button
            type="button"
            disabled={downloading}
            className="pc-btn pc-btn--secondary"
            onClick={() => void handleServerDownload()}
          >
            <Download size={15} aria-hidden="true" />
            <span>{downloading ? "Downloading…" : "Download .zip"}</span>
          </button>
        ) : null}

        {hasBothDownloads && (
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleServerDownload()}
            className="text-xs text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] underline underline-offset-2 bg-transparent border-0 p-1 cursor-pointer disabled:opacity-50"
          >
            {downloading ? "Downloading from server…" : "or download from this server"}
          </button>
        )}
      </div>

      <p className="text-xs text-[var(--pc-text-muted)] m-0">
        Paste the Agent Prompt into Claude Code, Cursor, Codex, or Antigravity to download,
        SHA-256 verify, and extract into <code>{plan.installDir}</code> automatically. The prompt
        never includes your <code>mail_ing_…</code> token.
      </p>

      {plan.terminalCommand && (
        <details className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] px-3.5 py-2.5">
          <summary className="cursor-pointer select-none text-xs font-medium text-[var(--pc-text)] flex items-center gap-1.5 list-none">
            <Terminal size={13} className="text-[var(--pc-accent)] shrink-0" aria-hidden="true" />
            <span>Terminal one-liner</span>
          </summary>
          <div className="mt-2.5 space-y-2">
            <pre className="m-0 p-2.5 rounded-md bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[11px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all">
              <code>{plan.terminalCommand}</code>
            </pre>
            <button
              type="button"
              className="pc-btn pc-btn--secondary pc-btn--sm"
              onClick={handleCopyCommand}
            >
              {cmdCopied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{cmdCopied ? "Copied command" : "Copy command"}</span>
            </button>
          </div>
        </details>
      )}

      <ol className="text-sm text-[var(--pc-text-muted)] space-y-1.5 pl-5 m-0 leading-relaxed pt-1">
        <li>
          Download and extract the ZIP into <code>{plan.installDir}</code> (use{" "}
          <strong>Copy Agent Prompt</strong>, <strong>Download .zip</strong>, or the terminal
          one-liner).
        </li>
        <li>
          Open <code>chrome://extensions</code>, enable <strong>Developer mode</strong>, and click{" "}
          <strong>{plan.hasUpdate ? "Reload (↻)" : "Load unpacked"}</strong> on{" "}
          <code>{plan.installDir}</code>.
        </li>
        <li>
          Click the <strong>PocketContext Mail</strong> icon in Chrome, paste Server URL (
          <code>{origin}</code>) and a <code>mail_ing_…</code> token above, click{" "}
          <strong>Test connection</strong>, and browse Gmail Web normally.
        </li>
      </ol>
    </section>
  );
}
