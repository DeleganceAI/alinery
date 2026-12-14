import { useState } from "react";
import { copyTextToClipboard } from "../chat/CopyMessage";
import { askConfirm, confirmDanger } from "../confirm";
import * as ipc from "../ipc";
import * as agent from "../sync/agent";
import { toast } from "../toast";
import type { VinculumCustomizations as Inventory, SkillSummary, VinculumCustomization, VinculumDaemonCustomizations } from "../types";
import { InventoryNotices, useCustomizationsInventory } from "./useCustomizationsInventory";

type Row = { name: string; detail: string; path?: string | null };

/** Skills, tools and extensions of the agent directory, in the Providers panel. The custom
 *  MCP servers list lives in the MCP settings section instead (CustomMcpServers). */
export function VinculumCustomizations() {
  const { inventory, live, daemonDown, pending, error, local, currentRepo, prompt, refresh } = useCustomizationsInventory();
  const [copying, setCopying] = useState(false);
  const [opening, setOpening] = useState(false);
  const [uploading, setUploading] = useState(false);

  const upload = async () => {
    setUploading(true);
    try {
      const path = await ipc.pickVinculumSkillDialog();
      if (!path) return;
      let result = await agent.installSkill(path, false, currentRepo.current);
      if (result.exists) {
        const replace = await askConfirm({
          title: `Replace ${result.name}?`,
          body: "The installed skill will be replaced. Nothing else in the agent directory changes.",
          choices: [
            { key: "replace", label: "Replace", tone: "danger" },
            { key: "cancel", label: "Cancel", tone: "ghost" },
          ],
          defaultKey: "cancel",
        });
        if (replace !== "replace") return;
        result = await agent.installSkill(path, true, currentRepo.current);
      }
      toast.success(`Installed ${result.name}`, "short");
      await refresh();
    } catch {
      toast.error("Couldn't install that skill.");
    } finally {
      setUploading(false);
    }
  };

  return (
    <section aria-labelledby="vinculum-customizations-title">
      <h4 id="vinculum-customizations-title">Customizations</h4>
      <p className="hint">Customize this installation's Vinculum harness, or ask an outside coding AI to help.</p>
      <div className="vinculum-customization-actions">
        {local && (
          <button
            type="button"
            className="btn ghost small"
            disabled={opening}
            onClick={async () => {
              setOpening(true);
              try {
                await ipc.openVinculumAgentDir();
              } catch {
                toast.error("Couldn't open the Vinculum agent folder.");
              } finally {
                setOpening(false);
              }
            }}
          >
            {opening ? "Opening…" : "Open configuration folder"}
          </button>
        )}
        <button
          type="button"
          className="btn ghost small"
          disabled={copying}
          onClick={async () => {
            setCopying(true);
            try {
              await copyTextToClipboard(prompt.current ?? (await agent.customizationPrompt()));
              toast.success("Instructions copied", "short");
            } catch {
              toast.error("Couldn't copy the customization instructions. Try again.");
            } finally {
              setCopying(false);
            }
          }}
        >
          {copying ? "Copying…" : "Copy instructions for an AI"}
        </button>
        <button type="button" className="btn ghost small" disabled={uploading} onClick={() => void upload()}>
          {uploading ? "Uploading…" : "Upload skill"}
        </button>
      </div>
      <div className="vinculum-inventory-heading">
        <h5>Installed customizations</h5>
        <button type="button" className="btn ghost small" disabled={pending} onClick={() => void refresh(currentRepo.current || undefined)}>
          {pending ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <p className="vinculum-inventory-scope dim">These files live in this installation's Vinculum agent directory, the only place Vinculum reads them from.</p>
      <div aria-live="polite" aria-busy={pending}>
        {pending && !inventory && <p className="dim">Reading installed customizations…</p>}
        <InventoryNotices error={error} inventory={inventory} />
        {inventory && (
          <div className="vinculum-customization-groups">
            <Group title="Built-in tools" empty={daemonDown ? "The session daemon is not running." : "No built-in tools were reported."} rows={daemonDown ? [] : toolRows(live)} />
            <SkillsGroup inventory={inventory} onChange={() => refresh(currentRepo.current)} local={local} repo={currentRepo.current} />
            <Group title="Extensions" empty="No extensions. They are listed and not loaded." rows={extensionRows(inventory.items)} local={local} />
          </div>
        )}
      </div>
    </section>
  );
}

/** The counter over the skills: how many are on against the limit, and roughly what the list costs every prompt. */
export function skillCounter(skills: SkillSummary): string {
  const tokens = Math.round(skills.catalogChars / 4);
  const cost = tokens > 0 ? ` · about ${tokens.toLocaleString("en-US")} tokens in every prompt` : "";
  const over = skills.on > skills.limit ? ` · only the first ${skills.limit} are offered` : "";
  return `${skills.on} of ${skills.limit} on${cost}${over}`;
}

function SkillsGroup({ inventory, onChange, local, repo }: { inventory: Inventory; onChange: () => Promise<unknown>; local: boolean; repo: string }) {
  const skills = inventory.items.filter((item) => item.kind === "Skill");
  const summary = inventory.skills;
  const full = !!summary && summary.on >= summary.limit;
  const act = (run: () => Promise<void>, failure: string) =>
    void run().then(onChange, (cause: unknown) => toast.error(cause instanceof Error && cause.message ? cause.message : failure));
  return (
    <section aria-label="Skills">
      <h5>Skills</h5>
      {summary && <p className="dim skill-counter">{skillCounter(summary)}</p>}
      {skills.length === 0 ? null : (
        <ul aria-label="Skills" className="vinculum-customization-list">
          {skills.map((item) => {
            const dir = item.included ? undefined : skillDir(item.path);
            const on = item.enabled !== false;
            const blocked = !on && full;
            const detail = item.included ? item.source : `Skill · ${item.source}`;
            return (
              <li key={`skill:${item.name}:${item.path ?? ""}`}>
                <label className="skill-switch" title={blocked ? `At most ${summary?.limit} skills can be on at once. Turn one off first.` : undefined}>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`${item.name} on`}
                    checked={on}
                    aria-checked={on}
                    disabled={blocked}
                    onChange={() => act(() => agent.setSkillEnabled(item.name, !on, repo), "Couldn't change that skill.")}
                  />
                </label>
                <div className="vinculum-customization-details">
                  <strong>{item.name}</strong>
                  {item.included && <span className="badge skill-included">Included</span>}
                  <div className="vinculum-customization-source dim">
                    {detail}
                    {item.offered === false && !item.included ? " · Not offered to the model" : ""}
                  </div>
                </div>
                {item.path && local && <Reveal name={item.name} path={item.path} />}
                {item.included ? (
                  <button
                    type="button"
                    className="btn ghost small"
                    aria-label={`Remove ${item.name}`}
                    onClick={() =>
                      void confirmDanger(`Remove ${item.name}?`, "It stays hidden, even after Alinery updates, until you restore the included skills.").then((accepted) => {
                        if (accepted) act(() => agent.deleteSkill(item.name, repo, true), "Couldn't remove that skill.");
                      })
                    }
                  >
                    Remove
                  </button>
                ) : (
                  dir && (
                    <button
                      type="button"
                      className="btn ghost small"
                      aria-label={`Delete ${item.name}`}
                      onClick={() =>
                        void confirmDanger(`Delete ${item.name}?`, "This removes that skill directory. A linked skill removes only the link.").then((accepted) => {
                          if (accepted) act(() => agent.deleteSkill(dir, repo), "Couldn't delete that skill.");
                        })
                      }
                    >
                      Delete
                    </button>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
      {summary && summary.removed.length > 0 && (
        <button type="button" className="btn ghost small" onClick={() => act(() => agent.restoreIncludedSkills(repo), "Couldn't restore the included skills.")}>
          Restore {summary.removed.length} removed included skill{summary.removed.length === 1 ? "" : "s"}
        </button>
      )}
    </section>
  );
}

function Reveal({ name, path }: { name: string; path: string }) {
  return (
    <button
      type="button"
      className="btn ghost small"
      aria-label={`Show ${name} in file manager`}
      title={path}
      onClick={() => void ipc.revealItemInDir(path).catch(() => toast.error("Couldn't show the customization in the file manager."))}
    >
      Show in file manager
    </button>
  );
}

function Group({ title, rows, empty, local = true }: { title: string; rows: Row[]; empty?: string; local?: boolean }) {
  return (
    <section aria-label={title}>
      <h5>{title}</h5>
      {rows.length === 0 ? (
        <p className="dim">{empty}</p>
      ) : (
        <ul aria-label={title} className="vinculum-customization-list">
          {rows.map((row) => (
            <li key={`${title}:${row.name}:${row.path ?? ""}`}>
              <div className="vinculum-customization-details">
                <strong>{row.name}</strong>
                <div className="vinculum-customization-source dim">{row.detail}</div>
              </div>
              {row.path && local && <Reveal name={row.name} path={row.path} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function toolRows(live: VinculumDaemonCustomizations | null): Row[] {
  return (live?.tools ?? []).map((name) => ({ name, detail: "Vinculum daemon" }));
}

function extensionRows(items: VinculumCustomization[]): Row[] {
  return items.filter((item) => item.kind === "Extension").map((item) => ({ name: item.name, detail: `Extension · ${item.source} · Listed, not loaded`, path: item.path }));
}

function skillDir(path: string | null): string | undefined {
  if (!path) return undefined;
  const parts = path.split("/");
  if (parts[parts.length - 1] !== "SKILL.md") return undefined;
  const name = parts[parts.length - 2];
  return name && !name.startsWith(".") ? name : undefined;
}
