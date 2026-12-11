import { useCallback, useEffect, useRef, useState } from "react";
import * as agent from "../sync/agent";
import { toast } from "../toast";
import type { McpServerDefinition } from "../types";
import { AddMcpServerDialog } from "./AddMcpServerDialog";
import { McpServerGroup } from "./McpServerGroup";
import { InventoryNotices, useCustomizationsInventory } from "./useCustomizationsInventory";

/**
 * The custom MCP servers of one installation, rendered in the MCP settings section (the list moved here from the
 * Providers panel: MCP servers do not belong among the model providers). The section's Add/Manage entry points stay
 * beside—not inside—the machine-MCP Host config; this panel owns the list, the refresh after mutations, and the dialog.
 */
export function CustomMcpServers({
  repositories,
  openAddRequest = null,
  onExternalAddClose,
}: {
  repositories?: string[];
  openAddRequest?: { id: number } | null;
  onExternalAddClose?: () => void;
} = {}) {
  const { inventory, accepted, pending, error, currentRepo, refresh } = useCustomizationsInventory();
  const [addOpen, setAddOpen] = useState(false);
  const [addExternal, setAddExternal] = useState(false);
  const [resolvedRepos, setResolvedRepos] = useState<string[]>([]);
  const lastExternal = useRef(0);

  const openAdd = useCallback(
    async (external = false) => {
      const repos = repositories ?? [await agent.agentHost()];
      setResolvedRepos([...new Set(repos)]);
      setAddExternal(external);
      setAddOpen(true);
    },
    [repositories],
  );
  const closeAdd = () => {
    setAddOpen(false);
    if (addExternal) onExternalAddClose?.();
  };
  useEffect(() => {
    if (openAddRequest && openAddRequest.id !== lastExternal.current) {
      lastExternal.current = openAddRequest.id;
      void openAdd(true);
    }
  }, [openAddRequest, openAdd]);
  const commitAdd = async (definition: McpServerDefinition, repo: string) => {
    const name = await agent.addMcpServer(definition, repo);
    closeAdd();
    currentRepo.current = repo;
    toast.success(`Added ${name}`, "short");
    const result = await refresh(repo);
    if (!result.inventory || !result.status) toast.error(`Added ${name}, but refresh failed; inventory or status may be stale. Retry Refresh.`);
  };

  return (
    <div aria-live="polite" aria-busy={pending}>
      {pending && !inventory && <p className="dim">Reading MCP servers…</p>}
      <InventoryNotices error={error} inventory={inventory} />
      <div id="custom-mcp-servers-list" tabIndex={-1}>
        <button type="button" className="btn ghost small" disabled={pending} onClick={() => void refresh(currentRepo.current || undefined)}>
          {pending ? "Refreshing…" : "Refresh"}
        </button>
        {accepted && (
          <McpServerGroup
            items={accepted.inventory.items}
            live={accepted.live}
            daemonDown={accepted.daemonDown}
            local={accepted.local}
            currentRepo={accepted.repo}
            onAfterMutation={() => refresh(accepted.repo)}
          />
        )}
      </div>
      {addOpen && (
        <AddMcpServerDialog
          repositories={resolvedRepos.length ? resolvedRepos : (repositories ?? [currentRepo.current])}
          initialRepository={currentRepo.current || undefined}
          onCommit={commitAdd}
          onClose={closeAdd}
        />
      )}
    </div>
  );
}
