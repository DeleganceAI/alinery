import { readFileSync } from "node:fs";
import { Code, ConnectError } from "@connectrpc/connect";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddMcpServerDialog } from "./AddMcpServerDialog";

const mocks = vi.hoisted(() => ({ read: vi.fn(), test: vi.fn(), confirm: vi.fn(), commit: vi.fn(), close: vi.fn() }));
vi.mock("../sync/agent", () => ({ readCustomizations: mocks.read, testMcpConnection: mocks.test }));
vi.mock("../confirm", () => ({ confirmDanger: mocks.confirm }));
vi.mock("../shared", () => ({
  Dialog: ({ children, ariaLabel }: { children: React.ReactNode; ariaLabel: string }) => (
    <div role="dialog" aria-label={ariaLabel}>
      {children}
    </div>
  ),
}));
const reply = (name = "existing") => ({ items: [{ name, kind: "MCP server", source: "mcp.json", path: null }], errors: [] });
const open = (repositories = ["/one", "alinery+ssh://box/two"], initialRepository = "/one") =>
  render(<AddMcpServerDialog repositories={repositories} initialRepository={initialRepository} onCommit={mocks.commit} onClose={mocks.close} />);
const fillStdio = (name = "new") => {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Command"), { target: { value: "run" } });
};
const enabledAdd = async () => {
  const button = screen.getByRole("button", { name: "Add MCP" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  return button;
};

beforeEach(() => {
  mocks.read.mockResolvedValue(reply());
  mocks.test.mockResolvedValue({ kind: "connected", tools: ["one", "two.full"] });
  mocks.confirm.mockResolvedValue(true);
  mocks.commit.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Add MCP dialog", () => {
  it("groups destinations, uses only inventory availability, and submits the exact stdio shape", async () => {
    open();
    expect(screen.getByRole("group", { name: "This computer" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "box" })).toBeTruthy();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/Sibling user .mcp.json/)).toBeTruthy();
    expect(screen.getByText(/Saving an enabled definition and refreshing may launch/)).toBeTruthy();
    expect(screen.getByText(/Added still does not mean/)).toBeTruthy();
    expect(mocks.read).toHaveBeenCalledWith("/one");
    expect(mocks.read).toHaveBeenCalledWith("alinery+ssh://box/two");
    fireEvent.click(screen.getByRole("button", { name: "Add argument" }));
    fireEvent.change(screen.getByLabelText("Argument 1"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
    const value = screen.getByLabelText("Environment value 1");
    expect(value.getAttribute("type")).toBe("password");
    fireEvent.change(screen.getByLabelText("Environment key 1"), { target: { value: "TOKEN" } });
    fireEvent.change(value, { target: { value: "literal secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Show environment value 1" }));
    expect(value.getAttribute("type")).toBe("text");
    fillStdio();
    fireEvent.click(await enabledAdd());
    await waitFor(() =>
      expect(mocks.commit).toHaveBeenCalledWith({ name: "new", enabled: true, transport: "stdio", command: "run", args: [""], env: { TOKEN: "literal secret" } }, "/one"),
    );
  });
  it("honors selected-repository collision validation and HTTP canonical output", async () => {
    open();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    fillStdio("existing");
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Destination repository"), { target: { value: "alinery+ssh://box/two" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " other " } });
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "http" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: " literal-url " } });
    fireEvent.click(screen.getByLabelText("Enabled"));
    fireEvent.click(await enabledAdd());
    await waitFor(() =>
      expect(mocks.commit).toHaveBeenCalledWith({ name: "other", enabled: false, transport: "http", url: " literal-url ", headers: {} }, "alinery+ssh://box/two"),
    );
  });
  it("tests without uniqueness gating, shows full collapsed results, and invalidates on connection edits", async () => {
    open();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    fillStdio("existing");
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("2 tools discovered.")).toBeTruthy();
    expect(screen.getByText("Tool names (2)").closest("details")?.hasAttribute("open")).toBe(false);
    expect(screen.getByText("two.full")).toBeTruthy();
    expect(mocks.test).toHaveBeenCalledWith(expect.objectContaining({ name: "existing" }), "/one", expect.any(AbortSignal));
    fireEvent.change(screen.getByLabelText("Command"), { target: { value: "changed" } });
    expect(screen.queryByText("Connected")).not.toBeTruthy();
  });
  it("cancels dirty drafts safely, retains save failures, and refuses no writes on clean cancel", async () => {
    open();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).not.toHaveBeenCalled();
    fillStdio();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith("Discard MCP server draft?", expect.anything(), "Discard draft"));
    expect(mocks.close).toHaveBeenCalledTimes(2);
    mocks.commit.mockRejectedValueOnce(new ConnectError("raw daemon refusal with /secret/path", Code.InvalidArgument));
    fireEvent.click(screen.getByRole("button", { name: "Add MCP" }));
    expect(await screen.findByText(/The MCP definition was refused/)).toBeTruthy();
    expect(screen.queryByText(/raw daemon refusal/)).not.toBeTruthy();
    expect(screen.queryByText(/secret\/path/)).not.toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("new");
    expect((screen.getByLabelText("Command") as HTMLInputElement).value).toBe("run");
    mocks.commit.mockRejectedValueOnce(new ConnectError("arbitrary unexpected internals", Code.PermissionDenied));
    fireEvent.click(screen.getByRole("button", { name: "Add MCP" }));
    expect(await screen.findByText(/No configuration change was made/)).toBeTruthy();
    expect(screen.queryByText(/arbitrary unexpected internals/)).not.toBeTruthy();
    mocks.commit.mockRejectedValueOnce(new Error("malformed transport failure with secrets"));
    fireEvent.click(screen.getByRole("button", { name: "Add MCP" }));
    expect(await screen.findByText(/The entry may already exist. Refresh the destination/)).toBeTruthy();
    expect(screen.queryByText(/malformed transport failure/)).not.toBeTruthy();
  });
  it("uses active-transport validation in both directions and exposes retained invalid rows on return", async () => {
    open(["/one"]);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledOnce());
    fillStdio();
    fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
    fireEvent.click(screen.getByRole("button", { name: "Add environment" }));
    fireEvent.change(screen.getByLabelText("Environment key 1"), { target: { value: "DUP" } });
    fireEvent.change(screen.getByLabelText("Environment key 2"), { target: { value: "DUP" } });
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "http" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "http://localhost" } });
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Add headers" }));
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "stdio" } });
    expect((screen.getByLabelText("Environment key 1") as HTMLInputElement).value).toBe("DUP");
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Environment key 2"), { target: { value: "OTHER" } });
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "http" } });
    expect((screen.getByLabelText("Headers key 1") as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("reveals first-pass recovery feedback on an untouched invalid draft without any request", async () => {
    open(["/one"]);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledOnce());
    const name = screen.getByLabelText("Name");
    // Untouched fields start quiet.
    expect(screen.queryByText("Name is required.")).toBeNull();
    fireEvent.blur(name);
    const nameError = await screen.findByText("Name is required.");
    expect(nameError.id).toBe("mcp-name-error");
    expect(nameError.getAttribute("role")).toBe("alert");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe("mcp-name-error");
    // Empty active command: editing reveals the message.
    fireEvent.change(screen.getByLabelText("Command"), { target: { value: "x" } });
    fireEvent.change(screen.getByLabelText("Command"), { target: { value: "" } });
    expect(screen.getByText("Command is required.")).toBeTruthy();
    // Empty active URL: blur reveals the message.
    fireEvent.change(screen.getByLabelText("Transport"), { target: { value: "http" } });
    fireEvent.blur(screen.getByLabelText("URL"));
    expect(screen.getByText("URL is required.")).toBeTruthy();
    // A newly added blank map row is explained at once, with a stable associated id.
    fireEvent.click(screen.getByRole("button", { name: "Add headers" }));
    const blankKey = screen.getByLabelText("Headers key 1");
    const blankError = screen.getByText("Key is required.");
    expect(blankError.getAttribute("role")).toBe("alert");
    expect(blankError.id).toBe("mcp-Headers-key-1-error");
    expect(blankKey.getAttribute("aria-describedby")).toBe("mcp-Headers-key-1-error");
    expect(blankKey.getAttribute("aria-invalid")).toBe("true");
    // Duplicate keys explain the second row and keep both literal values.
    fireEvent.change(screen.getByLabelText("Headers key 1"), { target: { value: "DUP" } });
    fireEvent.click(screen.getByRole("button", { name: "Add headers" }));
    fireEvent.change(screen.getByLabelText("Headers key 2"), { target: { value: "DUP" } });
    const dupError = screen.getByText("Keys must be unique.");
    expect(dupError.id).toBe("mcp-Headers-key-2-error");
    expect(screen.getByLabelText("Headers key 2").getAttribute("aria-describedby")).toBe("mcp-Headers-key-2-error");
    expect((screen.getByLabelText("Headers key 1") as HTMLInputElement).value).toBe("DUP");
    expect((screen.getByLabelText("Headers key 2") as HTMLInputElement).value).toBe("DUP");
    // Test/Add stay ineligible and no validation-only interaction sent anything anywhere.
    expect((screen.getByRole("button", { name: "Add MCP" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Test connection" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
  });
  it("closes cleanly after automatic destination fallback when the draft was never edited", async () => {
    mocks.read.mockImplementation((repo: string) => (repo === "/one" ? Promise.reject(new Error("offline")) : Promise.resolve(reply())));
    open(["/one", "alinery+ssh://box/two"], "/one");
    await waitFor(() => expect((screen.getByLabelText("Destination repository") as HTMLSelectElement).value).toBe("alinery+ssh://box/two"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
  it("keeps a user edit before fallback dirty instead of reclassifying it as pristine", async () => {
    const pending: Array<() => void> = [];
    mocks.read.mockImplementation((repo: string) =>
      repo === "/one"
        ? Promise.reject(new Error("offline"))
        : new Promise((resolve) => {
            pending.push(() => resolve(reply()));
          }),
    );
    open(["/one", "alinery+ssh://box/two", "alinery+ssh://box/three"], "/one");
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "draft-name" } });
    for (const release of pending) release();
    await waitFor(() => expect((screen.getByLabelText("Destination repository") as HTMLSelectElement).value).toBe("alinery+ssh://box/two"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith("Discard MCP server draft?", expect.anything(), "Discard draft"));
  });
  it("treats a destination change after fallback as a user edit", async () => {
    mocks.read.mockImplementation((repo: string) => (repo === "/one" ? Promise.reject(new Error("offline")) : Promise.resolve(reply())));
    open(["/one", "alinery+ssh://box/two", "alinery+ssh://box/three"], "/one");
    await waitFor(() => expect((screen.getByLabelText("Destination repository") as HTMLSelectElement).value).toBe("alinery+ssh://box/two"));
    fireEvent.change(screen.getByLabelText("Destination repository"), { target: { value: "alinery+ssh://box/three" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith("Discard MCP server draft?", expect.anything(), "Discard draft"));
  });
  it("pins the scrolling-body layout rules for the open add dialog", () => {
    // Static coverage only: jsdom proves no visual layout. The native look at the
    // minimum window height stays a human (P6/P7) check.
    const css = readFileSync("src/theme.css", "utf8");
    expect(css).toMatch(/\.add-mcp-dialog\[open\]\s*\{[^}]*display:\s*flex;?\s*flex-direction:\s*column/);
    expect(css).toMatch(/\.add-mcp-dialog \.mh,\s*\.add-mcp-dialog \.mfoot\s*\{[^}]*flex:\s*0 0 auto/);
    expect(css).toMatch(/\.add-mcp-dialog \.mb\s*\{[^}]*min-height:\s*0;?\s*overflow-y:\s*auto/);
  });
  it("offers Retry for unavailable destinations and cancels an in-flight test", async () => {
    mocks.read.mockRejectedValue(new Error("offline"));
    open(["/one"]);
    expect(await screen.findByText(/No destination daemon/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    mocks.read.mockResolvedValue(reply());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    let observed: AbortSignal | undefined;
    mocks.test.mockImplementation((_definition, _repo, signal) => {
      observed = signal;
      return new Promise(() => undefined);
    });
    fillStdio();
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel test" }));
    expect(observed?.aborted).toBe(true);
    const inputs = screen.getAllByRole("textbox");
    expect(inputs.every((input) => !(input as HTMLInputElement).disabled)).toBe(true);
  });
});
