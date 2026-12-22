import { Brain, Check, ChevronUp, Settings2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { formatContextUsage, formatTokenCount } from "../chat/format";
import { formatHostedModel, type HostedPot, type ProviderCatalog } from "../chat/providers";
import * as ipc from "../ipc";
import { favoriteAlive, favoriteElsewhere } from "../modelFavorites";
import { providerCatalog } from "../sync/providers";

/**
 * The model and thinking level above the chat composer: two joined buttons, each opening a list upward. The model list is
 * the starred models plus Providers, which opens the full dialog; the thinking list is this model's levels.
 */
export function ChatModelBar({
  model,
  icon,
  repoPath,
  title,
  thinkingTitle,
  thinking,
  thinkingLevels,
  disabledReason,
  onPickModel,
  onPickThinking,
  onProviders,
}: {
  model: string;
  /** Shown inside the model button, where nothing else says the button picks a model. */
  icon?: ReactNode;
  /**
   * The session's repository. Stars are stored per app, not per machine, so a model starred while signed in on another
   * machine is listed here but cannot run; its daemon says which ones can.
   */
  repoPath: string;
  /** Shown while enabled: an in-flight turn says the next turn picks the change up. */
  title?: string;
  thinkingTitle?: string;
  thinking: string | undefined;
  thinkingLevels: string[] | undefined;
  /** Set while Ava is not running. The daemon still changes model or level only on a live thread. A send on an exited non-archived thread recovers that thread in place; it does not resume it. A send on an archived thread still resumes through the unchanged successor path. A never-started thread is still started, not recovered. */
  disabledReason: string | null;
  onPickModel: (model: string) => void;
  onPickThinking: (level: string) => void;
  onProviders: () => void;
}) {
  const [open, setOpen] = useState<"model" | "thinking" | null>(null);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [pots, setPots] = useState<HostedPot[]>([]);
  /** The daemon's provider catalog, or null while unknown — and unknown never blocks a pick. */
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const label = formatHostedModel(model, pots);

  useEffect(() => {
    const load = ipc.accountTeams;
    if (!load) return;
    void load()
      .then((teams) => setPots(teams.pots.flatMap((pot) => (pot.teamId ? [{ teamId: pot.teamId, name: pot.name }] : []))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!open) return;
    if (open === "model") {
      // Read on every open: stars change in the Providers dialog, and a provider this machine no longer has (a
      // removed endpoint, a renamed id) must stop offering its models even while its favorites linger in the store.
      // The same catalog says which models this machine can run, so one it cannot is offered as not signed in here.
      void Promise.all([ipc.readModelFavorites("vinculum"), providerCatalog(repoPath).catch(() => null)]).then(
        ([favorites, catalog]) => {
          setFavorites(favorites.filter((favorite) => favoriteAlive(favorite, catalog)));
          setCatalog(catalog);
        },
        () => undefined,
      );
    }
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, repoPath]);

  // The stored level always shows, even one this model's list does not name.
  const levels = thinking && thinkingLevels?.length ? (thinkingLevels.includes(thinking) ? thinkingLevels : [...thinkingLevels, thinking]) : [];
  const toggle = (which: "model" | "thinking") => setOpen((current) => (current === which ? null : which));
  const pick = (fn: () => void) => () => {
    setOpen(null);
    fn();
  };

  return (
    <div className="chat-model-bar" ref={box}>
      <div className="btn-group">
        <button
          type="button"
          className="btn ghost small chat-model-btn"
          aria-haspopup="menu"
          aria-expanded={open === "model"}
          title={disabledReason ?? title ?? "Change model"}
          disabled={disabledReason !== null}
          onClick={() => toggle("model")}
        >
          {icon}
          <span className="chat-model-label">{label}</span>
          <ChevronUp size={14} aria-hidden="true" />
        </button>
        {thinking ? (
          <button
            type="button"
            className="btn ghost small chat-thinking-btn"
            aria-label={`Thinking level: ${thinking}`}
            aria-haspopup="menu"
            aria-expanded={open === "thinking"}
            title={disabledReason ?? thinkingTitle ?? "Change thinking level"}
            disabled={disabledReason !== null || levels.length === 0}
            onClick={() => toggle("thinking")}
          >
            <Brain size={13} aria-hidden="true" />
            {thinking}
            <ChevronUp size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {open === "model" ? (
        <div className="repo-menu account-chip-list chat-dropup" role="menu" aria-label="Model">
          <button type="button" role="menuitem" className="account-chip-action" onClick={pick(onProviders)}>
            <Settings2 size={14} aria-hidden="true" />
            Providers…
          </button>
          {favorites.length === 0 ? <p className="chat-dropup-empty">Star a model under Providers to list it here.</p> : null}
          {favorites.map((row) => {
            // A star that cannot run here says why: a provider this daemon cannot run at all is a
            // sign-in problem, but a provider it runs that lacks this model id is not. Either way
            // the pick that would fail 35ms into a turn stays undone.
            const reason = favoriteElsewhere(row, catalog);
            return (
              <button
                key={row}
                type="button"
                role="menuitemradio"
                aria-checked={row === model}
                className="account-chip-action chat-dropup-model"
                disabled={reason !== null}
                title={
                  reason === "signed-out" ? `${row} is not signed in on this machine` : reason === "not-offered" ? `${row} is not offered by this repository's daemon` : undefined
                }
                onClick={pick(() => onPickModel(row))}
              >
                <span className="chat-model-label">{formatHostedModel(row, pots)}</span>
                {reason === "signed-out" ? <span className="chat-dropup-note">not signed in here</span> : null}
                {reason === "not-offered" ? <span className="chat-dropup-note">not offered here</span> : null}
                {row === model ? <Check size={14} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {open === "thinking" ? (
        <div className="repo-menu account-chip-list chat-dropup" role="menu" aria-label="Thinking level">
          {levels.map((level) => (
            <button key={level} type="button" role="menuitemradio" aria-checked={level === thinking} className="account-chip-action" onClick={pick(() => onPickThinking(level))}>
              {level}
              {level === thinking ? <Check size={14} aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Under the composer, left: how much of the model's context the session has used, as a meter and `20k/120k ctx`, then the event count. */
export function ComposerStats({ usage, events }: { usage: { tokens?: number; contextWindow?: number } | undefined; events: number }) {
  const tokens = usage?.tokens;
  const window = usage?.contextWindow ?? 0;
  return (
    <span className="chat-composer-stats">
      {tokens == null ? null : (
        <span className="chat-composer-ctx" title={`Context used / available: ${formatContextUsage(tokens, window)}`}>
          {/* A provider with no known limit sends 0: the used count still shows, without a meter. */}
          {window > 0 ? <meter min={0} max={window} value={tokens} low={window * 0.6} high={window * 0.85} optimum={0} aria-label="Context used" /> : null}
          {formatTokenCount(tokens)}/{window > 0 ? formatTokenCount(window) : "?"} ctx
        </span>
      )}
      <span>
        {events} event{events === 1 ? "" : "s"}
      </span>
    </span>
  );
}
