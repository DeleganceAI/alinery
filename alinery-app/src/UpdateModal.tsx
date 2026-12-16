import { X } from "lucide-react";
import { Dialog } from "./shared";

export type UpdateModalPhase = "downloading" | "ready" | "failed";

const MB = 1024 * 1024;
const GB = 1024 * MB;

function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(2)} GB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

export function formatProgress(downloaded: number, total: number): string {
  if (total <= 0) return formatBytes(downloaded);
  const pct = Math.min(100, Math.round((downloaded / total) * 100));
  return `${formatBytes(downloaded)} of ${formatBytes(total)} · ${pct}%`;
}

/**
 * The app-update dialog. Two jobs:
 *
 * 1. Show live download progress (the app emits `update_download_progress` while
 *    `download_update` runs) with a determinate bar.
 * 2. Hold the final "replace the app and restart" action behind one more click after
 *    the download completes.
 *
 * Closing (X, Escape, scrim) never cancels: the download keeps running in the background
 * and the top-bar update button turns into a progress ring that reopens this dialog.
 */
export function UpdateModal({
  version,
  phase,
  downloaded,
  total,
  error,
  applying,
  onHide,
  onRestart,
  onRetry,
}: {
  version: string;
  phase: UpdateModalPhase;
  downloaded: number;
  total: number;
  error: string | null;
  /** apply_update is in flight (the app is about to tear itself down). */
  applying: boolean;
  onHide: () => void;
  onRestart: () => void;
  onRetry: () => void;
}) {
  const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
  return (
    <Dialog onClose={onHide} className="update-modal" ariaLabel={`Update Alinery to ${version}`}>
      <div className="mh">
        <span className="mt">{phase === "ready" ? "Update ready" : phase === "failed" ? "Update failed" : `Update to ${version}`}</span>
        <button type="button" className="x" aria-label="Close" title="Close" onClick={onHide}>
          <X size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      {phase === "downloading" && (
        <>
          <div className="mb">
            <div className="update-progress" role="progressbar" aria-label={`Downloading Alinery ${version}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <div className="update-progress-fill" style={{ width: `${pct}%` }} />
            </div>
            <div className="update-progress-meta">
              <span>{formatProgress(downloaded, total)}</span>
              <span>{pct}%</span>
            </div>
            <p className="dsc update-note">You can close this — the download continues in the background and the ring around the update button keeps the progress.</p>
          </div>
          <div className="mfoot">
            <button type="button" className="btn ghost" onClick={onHide}>
              Hide
            </button>
          </div>
        </>
      )}
      {phase === "ready" && (
        <>
          <div className="mb">
            <p>
              Alinery {version} is downloaded and verified. Restarting replaces the app and stops every session daemon — in-flight work is lost; artifacts and scrollback already on
              disk are kept.
            </p>
            <p className="dsc">Remote hosts are not updated by this: they keep running their current runtime until you restart each daemon from Settings → System → Runtime.</p>
          </div>
          <div className="mfoot">
            <button type="button" className="btn ghost" onClick={onHide} disabled={applying}>
              Later
            </button>
            <button type="button" className="btn" onClick={onRestart} disabled={applying}>
              {applying ? "Restarting…" : "Restart & update"}
            </button>
          </div>
        </>
      )}
      {phase === "failed" && (
        <>
          <div className="mb">
            <p>The download could not be completed. Nothing was installed; you are still on the current version.</p>
            <p className="dsc update-error">{error ?? "Unknown error"}</p>
          </div>
          <div className="mfoot">
            <button type="button" className="btn ghost" onClick={onHide}>
              Close
            </button>
            <button type="button" className="btn" onClick={onRetry}>
              Try again
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
