import { useRef, useState } from "react";
import { confirmDanger } from "../confirm";
import * as ipc from "../ipc";
import * as agent from "../sync/agent";
import { toast } from "../toast";
import type { VinculumCustomization, VinculumDaemonCustomizations, VinculumMcpServer } from "../types";

export type McpRow = { item?: VinculumCustomization; server: VinculumMcpServer; source: string; readOnly: string };
export function deriveMcpRows(items: VinculumCustomization[], live: VinculumDaemonCustomizations | null, daemonDown: boolean): McpRow[] {
  const byName = new Map((live?.servers ?? []).map((server) => [server.name, server]));
  const rows: McpRow[] = [
    {
      server: byName.get("alinery") ?? { name: "alinery", builtin: true, state: "error", error: daemonDown ? "The session daemon is not running." : "could not start" },
      source: "Built-in",
      readOnly: "Alinery machine MCP",
    },
  ];
  const seen = new Set(["alinery"]);
  for (const item of items.filter((entry) => entry.kind === "MCP server")) {
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    const readOnly =
      item.mcpSource === "primary"
        ? ""
        : item.mcpSource === "dotfile"
          ? "Externally managed in .mcp.json; read-only"
          : item.mcpSource === "conflict"
            ? "Defined in both files; read-only. Resolve the duplicate manually."
            : "Source uncertain; read-only";
    rows.push({
      item,
      server: byName.get(item.name) ?? { name: item.name, builtin: false, state: "error", error: daemonDown ? "The session daemon is not running." : undefined },
      source: item.source,
      readOnly,
    });
  }
  return rows;
}
const health = (server: VinculumMcpServer) =>
  server.state === "connected" ? "Connected" : server.state === "disabled" ? "Disabled" : `Not connected${server.error ? `: ${server.error}` : ""}`;

export function McpServerGroup({
  items,
  live,
  daemonDown,
  local,
  currentRepo,
  onAfterMutation,
}: {
  items: VinculumCustomization[];
  live: VinculumDaemonCustomizations | null;
  daemonDown: boolean;
  local: boolean;
  currentRepo: string;
  onAfterMutation(): Promise<{ inventory: boolean; status: boolean }>;
}) {
  const [removing, setRemoving] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const removalOperation = useRef<object | null>(null);
  const remove = async (name: string) => {
    if (removalOperation.current || name === "alinery") return;
    const operation = {};
    removalOperation.current = operation;
    try {
      const accepted = await confirmDanger(
        `Remove MCP server ${name}?`,
        "This deletes only that entry from the primary user mcp.json. It does not uninstall a program or remove other server entries.",
        "Remove",
      );
      if (!accepted || removalOperation.current !== operation) return;
      setRemoving(name);
      setErrors((old) => ({ ...old, [name]: "" }));
      try {
        await agent.removeMcpServer(name, currentRepo);
        toast.success(`Removed ${name}`, "short");
        const refreshed = await onAfterMutation();
        if (!refreshed.inventory || !refreshed.status) toast.error(`Removed ${name}, but refresh failed; inventory or status may be stale. Retry Refresh.`);
      } catch {
        setErrors((old) => ({ ...old, [name]: "Removal was not confirmed. The row is retained; refresh the destination and retry." }));
      }
    } finally {
      if (removalOperation.current === operation) {
        removalOperation.current = null;
        setRemoving("");
      }
    }
  };
  const rows = deriveMcpRows(items, live, daemonDown);
  return (
    <section aria-label="MCP servers">
      <h5>MCP servers</h5>
      <ul aria-label="MCP servers" className="vinculum-customization-list">
        {rows.map(({ item, server, source, readOnly }) => {
          const name = server.name;
          return (
            <li key={`mcp:${name}:${item?.path ?? "builtin"}`}>
              <div className="vinculum-customization-details">
                <strong>{name}</strong>
                <div className="vinculum-customization-source dim">
                  {server.builtin ? "Alinery machine MCP" : "MCP server"} · {health(server)} · {source}
                  {readOnly ? ` · ${readOnly}` : ""}
                </div>
                {errors[name] && (
                  <p role="alert" className="field-error">
                    {errors[name]}
                  </p>
                )}
              </div>
              {item?.path && local && (
                <button
                  type="button"
                  className="btn ghost small"
                  aria-label={`Show ${name} in file manager`}
                  title={item.path}
                  onClick={() => void ipc.revealItemInDir(item.path as string).catch(() => toast.error("Couldn't show the customization in the file manager."))}
                >
                  Show in file manager
                </button>
              )}
              {!server.builtin && name !== "alinery" && item?.mcpSource === "primary" && (
                <button type="button" className="btn ghost small" aria-label={`Remove MCP server ${name}`} disabled={!!removing} onClick={() => void remove(name)}>
                  {removing === name ? "Removing…" : "Remove"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
