import { useState } from "react";
import { SyncLinks } from "./SyncLinks";
import type { DaemonStatus } from "./types";
import { commandKeyLabel } from "./useHotkeys";

type Hint = [string, string];

// Context-sensitive hint sets, declarative and kept in sync with the real hotkey map (§6.2).
const HINTS: Record<string, Hint[]> = {
  home: [
    ["⌘K", "Search"],
    ["⌘N", "Create"],
    ["j / k", "Down/up"],
    ["tab", "Work"],
    ["space", "Quick look"],
    ["↵", "Open"],
  ],
  grid: [
    ["⌘K", "Search"],
    ["⌘N", "Create"],
    ["⌘E", "Archive"],
    ["j / k", "Down/up"],
    ["h / l", "Tasks"],
    ["↵", "Open"],
  ],
  list: [
    ["⌘K", "Search"],
    ["⌘N", "Create"],
    ["⌘E", "Archive"],
    ["⌘D", "Duplicate"],
    ["j / k", "Down/up"],
    ["↵", "Open"],
    ["⌘1–6, 8–9", "Views"],
    ["⌘G", "Appearance"],
  ],
  settings: [
    ["⌘K", "Search"],
    ["⌘1–6, 8–9", "Views"],
    ["⌘G", "Appearance"],
    ["esc", "Back"],
  ],
  create: [
    ["⌘↵", "Create"],
    ["esc", "Back"],
    ["⌘K", "Search"],
  ],
  task: [
    ["⌘K", "Search"],
    ["⌘E", "Archive"],
    ["⌘D", "Duplicate"],
    ["esc", "Back"],
  ],
  session: [
    ["⌘K", "Search"],
    ["esc", "Back"],
  ],
};

export function HotkeyBar({
  view,
  daemon,
  showHints = true,
  version = "",
  gridViewName,
  gridViewShortcut,
  onOpenRepo,
}: {
  view: string;
  daemon: DaemonStatus;
  showHints?: boolean;
  version?: string;
  gridViewName?: string;
  gridViewShortcut?: string;
  /** Selects a repository, so its daemon-conflict banner can be acted on. */
  onOpenRepo?: (repo: string) => void;
}) {
  // The sets above name ⌘; the platform's own key goes in here, so a Windows bar advertises Ctrl and not a key it has not got.
  const command = commandKeyLabel();
  const baseHints = (HINTS[view] ?? HINTS.list).map(([keys, label]) => [keys.startsWith("⌘") ? `${command}${keys.slice(1)}` : keys, label] as Hint);
  const hints = view === "grid" && gridViewName && gridViewShortcut ? [...baseHints, [gridViewShortcut, gridViewName] satisfies Hint] : baseHints;
  const duplicateHint = view === "list" || view === "task";
  // Dot severity mirrors the visible text: accent while work runs, calm green when
  // idle-but-alive, red if unreachable (§6.2a). The label always carries the state.
  const dotClass = !daemon.reachable ? "down" : daemon.busy > 0 || daemon.waiting_for_input > 0 || daemon.waiting_for_approval > 0 ? "busy" : "ok";
  const daemonStatus = !daemon.reachable ? "Offline" : `${daemon.alive} live session${daemon.alive === 1 ? "" : "s"}`;
  // The sync links sample the shell once a second, so they mount only while the popover is open.
  const [open, setOpen] = useState(false);

  return (
    <footer className="app-status-footer">
      <div className="fstat" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
        <span className={`live ${dotClass}`} aria-hidden="true" />
        <span className={`footer-brand ${dotClass}`}>
          <span>Alinery</span>
          <span className="footer-status-tooltip" id="footer-status-tooltip" role="tooltip">
            <span>
              <b>Daemon</b>
              {daemonStatus}
            </span>
            {open && <SyncLinks appVersion={version} onOpenRepo={onOpenRepo} />}
          </span>
        </span>
        {version && <span className="footer-version">v{version}</span>}
      </div>
      {showHints && (
        <div className="keys">
          {hints.map(([key, label]) =>
            // By label, not by key: the key has been given this platform's command prefix above.
            label === "Duplicate" && !duplicateHint ? null : (
              <span className="keyhint" key={key + label}>
                <b>{key}</b>
                {label}
              </span>
            ),
          )}
        </div>
      )}
    </footer>
  );
}
