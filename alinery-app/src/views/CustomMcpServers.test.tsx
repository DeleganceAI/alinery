import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockIpc } from "../test/mockIpc";
import type { VinculumCustomizations as Inventory, VinculumDaemonCustomizations } from "../types";
import { CustomMcpServers } from "./CustomMcpServers";

const mocks = vi.hoisted(() => ({
  readCustomizations: vi.fn(),
  agentHost: vi.fn(),
  agentDirIsLocal: vi.fn(),
  readMcpStatus: vi.fn(),
  customizationPrompt: vi.fn(),
  addMcpServer: vi.fn(),
  removeMcpServer: vi.fn(),
  testMcpConnection: vi.fn(),
  revealItemInDir: vi.fn(),
  confirmDanger: vi.fn(async () => true),
}));
vi.mock("../ipc", () => mockIpc(mocks));
vi.mock("../sync/agent", () => ({
  readCustomizations: mocks.readCustomizations,
  agentHost: mocks.agentHost,
  agentDirIsLocal: mocks.agentDirIsLocal,
  readMcpStatus: mocks.readMcpStatus,
  customizationPrompt: mocks.customizationPrompt,
  addMcpServer: mocks.addMcpServer,
  removeMcpServer: mocks.removeMcpServer,
  testMcpConnection: mocks.testMcpConnection,
}));
vi.mock("../confirm", () => ({ confirmDanger: mocks.confirmDanger }));

const installed: Inventory = { items: [], errors: [] };
const live: VinculumDaemonCustomizations = {
  tools: ["read"],
  servers: [{ name: "alinery", builtin: true, state: "connected" }],
};

beforeEach(() => {
  mocks.readCustomizations.mockResolvedValue(installed);
  mocks.agentHost.mockResolvedValue("/repo");
  mocks.agentDirIsLocal.mockReturnValue(true);
  mocks.readMcpStatus.mockResolvedValue(live);
  mocks.customizationPrompt.mockResolvedValue("safe instructions");
  mocks.addMcpServer.mockResolvedValue("new");
  mocks.testMcpConnection.mockResolvedValue({ kind: "connected", tools: [] });
  mocks.confirmDanger.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("custom MCP servers in the MCP section", () => {
  it("shows the built-in alinery server even when no user MCP file is installed", async () => {
    render(<CustomMcpServers />);
    const mcp = await screen.findByRole("list", { name: "MCP servers" });
    expect(within(mcp).getByText("alinery")).toBeTruthy();
  });

  it("keeps the built-in row and says so when the session daemon is not running", async () => {
    mocks.readMcpStatus.mockRejectedValue(new Error("daemon not connected"));
    render(<CustomMcpServers />);
    const mcp = await screen.findByRole("list", { name: "MCP servers" });
    expect(within(mcp).getByText("alinery")).toBeTruthy();
    expect(mcp.textContent).toContain("The session daemon is not running.");
  });

  it("adds through the dialog and refreshes the committed destination separately", async () => {
    const onExternalAddClose = vi.fn();
    render(<CustomMcpServers repositories={["/repo", "/other"]} openAddRequest={{ id: 1 }} onExternalAddClose={onExternalAddClose} />);
    const dialog = await screen.findByRole("dialog", { name: "Add MCP server" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " new " } });
    fireEvent.change(within(dialog).getByLabelText("Command"), { target: { value: "run" } });
    const save = within(dialog).getByRole("button", { name: "Add MCP" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(mocks.addMcpServer).toHaveBeenCalledWith({ name: "new", enabled: true, transport: "stdio", command: "run", args: [], env: {} }, "/repo"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add MCP server" })).toBeNull());
    expect(mocks.readCustomizations).toHaveBeenCalledWith("/repo");
    expect(onExternalAddClose).toHaveBeenCalled();
  });
});
