import { UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as ipc from "./ipc";
import { toast } from "./toast";
import type { AccountStatus, DesktopCreditsView, DesktopTeams } from "./types";

const CREDITS_POLL_MS = 3 * 60 * 1000;

function formatCreditUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

const SIGNED_OUT: AccountStatus = { signedIn: false, email: null, plan: null, paid: false, unavailable: false };

/** A null teamId is the personal pot. Pending invites are not membership. */
export function belongsToTeam(teams: DesktopTeams | null): boolean {
  return Boolean(teams?.pots.some((pot) => pot.teamId));
}

/** Titlebar account chip. Icon only — email and plan live in the dropdown.
 *  UserRound keeps the same neutral treatment in every resting state, so the slot
 *  always reads as "account"; only an in-flight sign-in swaps in X to cancel.
 *  Session is in auth.json; the pairing nonce is never persisted.
 *  Notifications, Providers and models and Settings live here (not the top-bar tabs); ⌘8 and
 *  ⌘9 / , still open Notifications and Settings via hotkeys. */
export function AccountMenu({
  onOpenNotifications,
  onOpenProviders,
  onOpenSettings,
  onOpenTeam,
  onTeams,
}: {
  onOpenNotifications: () => void;
  onOpenProviders: () => void;
  onOpenSettings: () => void;
  onOpenTeam?: () => void;
  onTeams?: (teams: DesktopTeams | null) => void;
}) {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [credits, setCredits] = useState<DesktopCreditsView | null>(null);
  const [teams, setTeams] = useState<DesktopTeams | null>(null);
  const [sales, setSales] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const generation = useRef(0);
  const signingIn = useRef(false);

  // Local status first, then one network pass that rotates the token and re-checks the
  // entitlement. Shared by mount and post-sign-in: a fresh pairing gets its plan here
  // instead of inside the sign-in promise, which must stay no longer than Cancel sign-in
  // can act on (see account.rs `finish_sign_in`).
  const pollCredits = (gen: number) => {
    ipc
      .accountCredits()
      .then((next) => {
        if (gen !== generation.current) return;
        setCredits(next);
        if (next.signedOut) setStatus(SIGNED_OUT);
      })
      .catch(() => {});
    // Fetched with the credits, not on open: rows that arrive after the menu is showing
    // push the ones below them down, under a click already on its way.
    ipc
      .accountTeams()
      .then((next) => {
        if (gen !== generation.current) return;
        setTeams(next);
        onTeams?.(next);
      })
      .catch(() => {});
  };

  const hydrate = (gen: number) => {
    ipc
      .accountRefresh()
      .then((updated) => {
        if (gen !== generation.current) return;
        setStatus(updated);
        if (updated.signedIn) pollCredits(gen);
        else setCredits(null);
      })
      .catch(() => {});
  };

  useEffect(() => {
    const gen = generation.current;
    ipc
      .accountStatus()
      .then((s) => {
        if (gen !== generation.current) return;
        setStatus(s);
        if (s.signedIn) hydrate(gen);
      })
      .catch(() => {
        if (gen === generation.current) setStatus(SIGNED_OUT);
      });
    // Bumping the generation retires every in-flight reply, unmount included.
    return () => {
      generation.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!status?.signedIn) return;
    const onFocus = () => pollCredits(generation.current);
    window.addEventListener("focus", onFocus);
    const id = window.setInterval(() => pollCredits(generation.current), CREDITS_POLL_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(id);
    };
  }, [status?.signedIn]);

  useEffect(() => {
    if (!open) return;
    if (status?.signedIn) pollCredits(generation.current);
    menu.current?.querySelector<HTMLElement>("button")?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>("button") ?? []);
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (at + 1 + items.length) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const signIn = () => {
    if (signingIn.current) return;
    signingIn.current = true;
    setBusy(true);
    const gen = generation.current;
    ipc
      .accountSignIn()
      .then((s) => {
        if (gen !== generation.current) return;
        setStatus(s);
        // An answer from before signing in is about no account.
        setTeams(null);
        hydrate(gen);
      })
      .catch((e) => {
        // Same retirement rule as the success path above: an unmounted titlebar has no chip to
        // toast about, and a sign-out has already moved on from this attempt.
        if (gen !== generation.current) return;
        if (!/cancelled/i.test(String(e))) toast.error(`Couldn't sign in: ${String(e)}`);
      })
      .finally(() => {
        signingIn.current = false;
        setBusy(false);
      });
  };

  const cancelSignIn = () => {
    ipc.accountCancelSignIn().catch(() => {});
  };

  const run = (action: () => void) => () => {
    setOpen(false);
    trigger.current?.focus();
    action();
  };

  const signOut = () => {
    generation.current += 1;
    setBusy(true);
    ipc
      .accountSignOut()
      .then((s) => {
        setStatus(s);
        if (!s.signedIn) {
          setCredits(null);
          setTeams(null);
          onTeams?.(null);
        }
        setOpen(false);
        if (s.signedIn) {
          // A newer pairing replaced the session we signed out of. Keep that chip;
          // flashing Sign in would let the user start another pairing over it.
          return;
        }
        if (!s.remoteRevoked) {
          toast.info("Signed out on this device, but the server session may still be active.");
        }
      })
      .catch((e) => toast.error(`Couldn't sign out: ${String(e)}`))
      .finally(() => setBusy(false));
  };

  const joinTeam = (inviteId: string) => {
    setBusy(true);
    ipc
      .accountAcceptInvite(inviteId)
      .then(() => {
        setTeams((current) => current && { ...current, pendingInvites: current.pendingInvites.filter((invite) => invite.id !== inviteId) });
        return ipc
          .accountTeams()
          .then((next) => {
            setTeams(next);
            onTeams?.(next);
          })
          .catch((e) => {
            // A "no teams" answer from before the join is wrong now: Team asks again instead of offering the plan.
            setTeams((current) => (belongsToTeam(current) ? current : null));
            toast.error(`Joined, but couldn't load your teams: ${String(e)}`);
          });
      })
      .catch((e) => toast.error(`Couldn't join: ${String(e)}`))
      .finally(() => setBusy(false));
  };

  const openAccount = () => {
    ipc.accountOpen().catch((e) => toast.error(`Couldn't open the account page: ${String(e)}`));
  };

  const openTeam = () => {
    const go = (next: DesktopTeams) => {
      setOpen(false);
      if (belongsToTeam(next)) openAccount();
      else setSales(true);
    };
    if (teams) {
      go(teams);
      return;
    }
    ipc
      .accountTeams()
      .then((next) => {
        setTeams(next);
        onTeams?.(next);
        go(next);
      })
      .catch((e) => toast.error(`Couldn't load your teams: ${String(e)}`));
  };

  const openAccounts = () => {
    setSales(false);
    ipc.accountOpenPlans().catch((e) => toast.error(`Couldn't open Alinery accounts: ${String(e)}`));
  };

  if (status === null) {
    return (
      <button type="button" className="iconbtn account-chip" aria-label="Checking account" aria-busy={true} data-tauri-drag-region="false" disabled>
        <UserRound size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    );
  }

  // In-flight pairing: Cancel is a one-shot chip, not a menu, so Escape/outside-click do not
  // strand an unfinished browser flow behind a closed dropdown.
  if (!status.signedIn && busy) {
    return (
      <button type="button" className="iconbtn account-chip" title="Cancel sign-in" aria-label="Cancel sign-in" data-tauri-drag-region="false" onClick={cancelSignIn}>
        <X size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    );
  }

  const chipLabel = !status.signedIn ? "Account" : status.unavailable ? "Account unavailable" : "Account";
  const creditsItem =
    status.signedIn && credits?.visible && status.paid && credits.balanceCents != null ? (
      <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(openAccount)}>
        {credits.upsell === "buy-credits" || credits.balanceCents <= 0 || credits.cutoff ? "Buy credits" : `Credits ${formatCreditUsd(credits.balanceCents)}`}
      </button>
    ) : null;
  const teamItem = (
    <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(openTeam)}>
      Team
    </button>
  );
  const navItems = (
    <>
      <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(onOpenNotifications)}>
        Notifications
        <span className="k" aria-hidden="true">
          8
        </span>
      </button>
      <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(onOpenProviders)}>
        Providers and models
      </button>
      <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(onOpenSettings)}>
        Settings
        <span className="k" aria-hidden="true">
          9
        </span>
      </button>
    </>
  );

  return (
    <div className="account-chip-menu" ref={box} data-tauri-drag-region="false">
      <button
        type="button"
        ref={trigger}
        className="iconbtn account-chip"
        // Generic on purpose: a native tooltip would leak the address on hover, and during
        // screen sharing, without the user ever opening the dropdown that owns it.
        title={chipLabel}
        aria-label={chipLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tauri-drag-region="false"
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
      >
        <UserRound size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {open && (
        <div className="repo-menu account-chip-list" role="menu" ref={menu} onKeyDown={onMenuKey}>
          {status.signedIn ? (
            <>
              <button type="button" role="menuitem" className="account-chip-identity" disabled={busy} onClick={run(openAccount)}>
                <span className="account-chip-email">{status.email ?? "Signed in"}</span>
                {status.plan ? <span className="account-chip-plan">{status.plan}</span> : null}
              </button>
              {creditsItem}
              {teams?.pots.map((pot) => (
                <button
                  key={pot.teamId ?? "personal"}
                  type="button"
                  role="menuitem"
                  className="account-chip-action"
                  disabled={busy}
                  onClick={run(pot.teamId && onOpenTeam ? onOpenTeam : openAccount)}
                >
                  {pot.name} {formatCreditUsd(pot.balanceCents)}
                </button>
              ))}
              {teams?.pendingInvites.map((invite) => (
                <button key={invite.id} type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(() => joinTeam(invite.id))}>
                  Join {invite.teamName}
                </button>
              ))}
              <hr />
              {teamItem}
              {navItems}
              <hr />
              <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(signOut)}>
                Sign out
              </button>
            </>
          ) : (
            <>
              {teamItem}
              {navItems}
              <hr />
              <button type="button" role="menuitem" className="account-chip-action" disabled={busy} onClick={run(signIn)}>
                Sign in
              </button>
            </>
          )}
        </div>
      )}
      {sales ? <TeamSalesDialog onClose={() => setSales(false)} onOpenAccounts={openAccounts} /> : null}
    </div>
  );
}

function TeamSalesDialog({ onClose, onOpenAccounts }: { onClose: () => void; onOpenAccounts: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    return () => {
      if (typeof el.close === "function" && el.open) el.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal team-sales-dialog"
      aria-label="Teams"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="mh">
        <span className="mt">Teams</span>
        <button type="button" className="x" aria-label="Close" onClick={onClose}>
          <X size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      <div className="mb">
        <section className="team-sales-card">
          <div>
            <h3>Teams</h3>
            <p>One shared pot. Each occupied seat adds $10 of token credit.</p>
          </div>
          <p className="team-sales-price">
            $30
            <small>per seat / month</small>
          </p>
        </section>
      </div>
      <div className="mfoot">
        <button type="button" className="btn" onClick={onOpenAccounts}>
          Open Alinery accounts
        </button>
      </div>
    </dialog>
  );
}
