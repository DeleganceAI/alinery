import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VinculumCustomization } from "../types";
import { McpServerGroup } from "./McpServerGroup";

const mocks = vi.hoisted(() => ({ remove: vi.fn(), confirm: vi.fn(), refresh: vi.fn(), toastError: vi.fn() }));
vi.mock("../sync/agent", () => ({ removeMcpServer: mocks.remove }));
vi.mock("../confirm", () => ({ confirmDanger: mocks.confirm }));
vi.mock("../ipc", () => ({ revealItemInDir: vi.fn() }));
vi.mock("../toast", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: mocks.toastError }) }));
const item = (name: string, mcpSource?: VinculumCustomization["mcpSource"]): VinculumCustomization => ({
  name,
  kind: "MCP server",
  source: mcpSource ?? "unknown",
  path: `/cfg/${mcpSource}`,
  mcpSource,
});
const renderGroup = (items = [item("main", "primary")]) =>
  render(
    <McpServerGroup
      items={items}
      live={{ tools: [], servers: [{ name: "alinery", builtin: true, state: "connected" }] }}
      daemonDown={false}
      local={false}
      currentRepo="/repo"
      onAfterMutation={mocks.refresh}
    />,
  );
beforeEach(() => {
  mocks.confirm.mockResolvedValue(true);
  mocks.remove.mockResolvedValue(undefined);
  mocks.refresh.mockResolvedValue({ inventory: true, status: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("source-aware MCP rows", () => {
  it("offers removal only to positively primary custom rows, never to built-in or protected source states", () => {
    renderGroup([item("alinery", "primary"), item("main", "primary"), item("dot", "dotfile"), item("dupe", "conflict"), item("unknown"), item("legacy")]);
    expect(screen.getByRole("button", { name: "Remove MCP server main" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove MCP server alinery" })).not.toBeTruthy();
    for (const name of ["dot", "dupe", "unknown", "legacy"]) expect(screen.queryByRole("button", { name: `Remove MCP server ${name}` })).not.toBeTruthy();
    expect(screen.getByText(/Defined in both files/)).toBeTruthy();
    expect(screen.getAllByText(/Source uncertain/)).toHaveLength(2);
  });
  it("cancels without mutation and confirms the exact name and primary-only consequence", async () => {
    mocks.confirm.mockResolvedValue(false);
    renderGroup();
    fireEvent.click(screen.getByRole("button", { name: "Remove MCP server main" }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith("Remove MCP server main?", expect.stringContaining("only that entry"), "Remove"));
    expect(mocks.remove).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove MCP server main" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("main", "/repo"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
  it("allows only one deferred confirmation and one Remove mutation across repeated clicks", async () => {
    let accept!: (value: boolean) => void;
    mocks.confirm.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          accept = resolve;
        }),
    );
    renderGroup();
    const button = screen.getByRole("button", { name: "Remove MCP server main" });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
    accept(true);
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByRole("button", { name: "Remove MCP server main" }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
  it("retains a failed row with actionable error and reports committed-but-stale separately", async () => {
    mocks.remove.mockRejectedValueOnce(new Error("secret raw error must not render"));
    renderGroup();
    fireEvent.click(screen.getByRole("button", { name: "Remove MCP server main" }));
    expect(await screen.findByText(/Removal was not confirmed/)).toBeTruthy();
    expect(screen.queryByText(/secret raw error/)).not.toBeTruthy();
    mocks.refresh.mockResolvedValueOnce({ inventory: true, status: false });
    fireEvent.click(screen.getByRole("button", { name: "Remove MCP server main" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Removed main, but refresh failed; inventory or status may be stale. Retry Refresh."));
  });
});
