import { useCallback, useEffect, useRef, useState } from "react";
import * as agent from "../sync/agent";
import type { VinculumCustomizations as Inventory, VinculumDaemonCustomizations } from "../types";

/**
 * The agent directory's inventory read, shared by the Customizations panel (skills, tools, extensions) and the
 * custom MCP servers panel in the MCP section: one generation-guarded read of the inventory and the live status per
 * destination, so neither panel keeps a second copy of the refresh/stale/partial behavior.
 */
export function useCustomizationsInventory() {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [live, setLive] = useState<VinculumDaemonCustomizations | null>(null);
  const [daemonDown, setDaemonDown] = useState(false);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  // The directory is the daemon host's: the Finder shows it only when that host is this machine.
  const [local, setLocal] = useState(true);
  const request = useRef(0);
  const currentRepo = useRef("");
  // Fetched ahead: WebKit refuses a clipboard write once the click has waited on a daemon round trip.
  const prompt = useRef<string | null>(null);

  const refresh = useCallback(async (repo?: string) => {
    const current = ++request.current;
    setPending(true);
    setError(false);
    try {
      const host = await agent.agentHost(repo ?? (currentRepo.current || undefined));
      currentRepo.current = host;
      void agent.customizationPrompt(host).then(
        (text) => {
          prompt.current = text;
        },
        () => undefined,
      );
      const [files, status] = await Promise.all([
        agent.readCustomizations(host),
        agent.readMcpStatus(host).then(
          (value) => ({ ok: true as const, value }),
          () => ({ ok: false as const, value: null }),
        ),
      ]);
      if (current !== request.current) return { inventory: false, status: false };
      setLocal(agent.agentDirIsLocal(host));
      setInventory(files);
      setLive(status.ok ? status.value : null);
      setDaemonDown(!status.ok);
      return { inventory: true, status: status.ok };
    } catch {
      if (current === request.current) setError(true);
      return { inventory: false, status: false };
    } finally {
      if (current === request.current) setPending(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, [refresh]);

  return { inventory, live, daemonDown, pending, error, local, currentRepo, prompt, refresh };
}

/** The read failures both panels share: a partial inventory keeps what was read, a full failure never pretends the list is empty. */
export function InventoryNotices({ error, inventory }: { error: boolean; inventory: Inventory | null }) {
  return (
    <>
      {error && (
        <p role="alert" className="field-error">
          Couldn&apos;t read installed customizations. {inventory ? "Showing previous results; they may be out of date." : "The inventory is unavailable."} Try Refresh again.
        </p>
      )}
      {inventory && inventory.errors.length > 0 && (
        <div role="alert" className="field-error">
          <p>Partial inventory — some customizations could not be read.</p>
          <ul>
            {inventory.errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
