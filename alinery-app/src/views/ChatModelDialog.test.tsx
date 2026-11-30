import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockIpc } from "../test/mockIpc";
import { ChatMcpDialog } from "./ChatMcpDialog";
import { ChatModelDialog } from "./ChatModelDialog";
import { ChatToolsDialog } from "./ChatToolsDialog";

// Dialog portals to document.body, which the server renderer these tests use cannot do.
vi.mock("react-dom", async (orig) => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));

vi.mock("../ipc", () => mockIpc({ getCurrentWindow: (() => ({ listen: async () => () => undefined })) as never }));

describe("ChatModelDialog", () => {
  const base = {
    tab: "models" as const,
    models: [{ provider: "xai", id: "grok-4.6" }],
    current: "xai/grok-4.6",
    loginProviders: [],
    modelRoles: {},
    onTabChange: vi.fn(),
    onApplyModel: vi.fn(),
    onLogin: vi.fn(),
    onAssignRole: vi.fn(),
    onClose: vi.fn(),
  };

  afterEach(cleanup);

  it("renders Accounts with Advanced collapsed for env-only providers", () => {
    const html = renderToStaticMarkup(
      <ChatModelDialog
        {...base}
        tab="accounts"
        setup
        loginProviders={[{ id: "anthropic", name: "Anthropic", available: true, authenticated: false }]}
        models={[
          { provider: "anthropic", id: "claude" },
          { provider: "openrouter", id: "auto" },
        ]}
      />,
    );
    expect(html).toContain("Set up your providers");
    expect(html).toContain("Done");
    expect(html).not.toContain("Save and Close");
    expect(html).toContain("Anthropic");
    expect(html).toContain("Advanced");
    expect(html).not.toContain("openrouter");
  });

  it("lists an API-key provider as sign-in and an env-only provider as ready", () => {
    const html = renderToStaticMarkup(
      <ChatModelDialog
        {...base}
        tab="accounts"
        defaultAdvancedOpen
        loginProviders={[
          { id: "anthropic", name: "Anthropic", available: true, authenticated: true },
          { id: "baseten", name: "Baseten", available: true, authenticated: false },
        ]}
        models={[{ provider: "openrouter", id: "auto" }]}
      />,
    );
    expect(html).toContain("Anthropic");
    expect(html).toContain("Signed in");
    expect(html).toContain("Baseten");
    expect(html).toContain("Sign in");
    expect(html).toContain("openrouter");
    expect(html).toContain("Ready");
    expect(html).not.toContain("Terminal /login");
  });

  it("filters Accounts by name or provider id, case-insensitively, and Esc clears before closing", () => {
    render(
      <ChatModelDialog
        {...base}
        tab="accounts"
        loginProviders={[
          { id: "anthropic", name: "Anthropic", available: true, authenticated: false },
          { id: "openai-codex", name: "ChatGPT", available: true, authenticated: true },
        ]}
        models={[{ provider: "openrouter", id: "auto" }]}
      />,
    );
    const search = screen.getByRole("textbox", { name: "Search providers" }) as HTMLInputElement;
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: "ANTH" } });
    expect(screen.getByRole("button", { name: /Anthropic/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /ChatGPT/ })).toBeNull();

    fireEvent.change(search, { target: { value: "codex" } });
    expect(screen.getByRole("button", { name: /ChatGPT/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Anthropic/ })).toBeNull();

    // Advanced rows are searchable while collapsed, and the footer toggle steps aside meanwhile.
    fireEvent.change(search, { target: { value: "router" } });
    expect(screen.getByText(/openrouter/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Advanced" })).toBeNull();

    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("No providers match “zzz”")).toBeTruthy();

    // Escape clears the filter even after focus leaves the search field.
    const close = screen.getByTitle("Close");
    close.focus();
    expect(fireEvent.keyDown(close, { key: "Escape" })).toBe(false);
    expect(search.value).toBe("");
    expect(screen.getByRole("button", { name: /Anthropic/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /ChatGPT/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Advanced" })).toBeTruthy();
    // Empty: Esc is left alone, so the dialog's cancel closes it as before.
    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(true);
  });

  it("dismisses from Close, Escape, Cancel, or Save and Close, and ignores a mouse-up on the scrim", () => {
    const onClose = vi.fn();
    render(<ChatModelDialog {...base} tab="accounts" onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Providers" });
    const search = screen.getByRole("textbox", { name: "Search providers" });

    // A press that starts in the dialog and ends on the scrim is delivered as a
    // click on the dialog element, outside its box. That must not dismiss it.
    fireEvent.mouseDown(search, { clientX: 40, clientY: 40 });
    fireEvent.mouseUp(dialog, { clientX: -10, clientY: -10 });
    fireEvent.click(dialog, { clientX: -10, clientY: -10 });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Save and Close" }));
    fireEvent(dialog, new Event("cancel", { bubbles: true, cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it("starts Accounts filtered to a preselected provider needle", () => {
    render(
      <ChatModelDialog
        {...base}
        tab="accounts"
        preselect="codex"
        loginProviders={[
          { id: "anthropic", name: "Anthropic", available: true, authenticated: false },
          { id: "openai-codex", name: "ChatGPT", available: true, authenticated: false },
        ]}
      />,
    );
    expect((screen.getByRole("textbox", { name: "Search providers" }) as HTMLInputElement).value).toBe("codex");
    expect(screen.getByRole("button", { name: /ChatGPT/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Anthropic/ })).toBeNull();
  });

  it("filters Models with the same search field and empty line", () => {
    render(
      <ChatModelDialog
        {...base}
        models={[
          { provider: "xai", id: "grok-4.6" },
          { provider: "anthropic", id: "claude-opus" },
        ]}
      />,
    );
    const search = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.change(search, { target: { value: "OPUS" } });
    expect(screen.getByRole("button", { name: /anthropic\/claude-opus/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /xai\/grok-4\.6/ })).toBeNull();
    fireEvent.change(search, { target: { value: "nothing" } });
    expect(screen.queryByRole("button", { name: /anthropic\/claude-opus/ })).toBeNull();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.getByRole("button", { name: /xai\/grok-4\.6/ })).toBeTruthy();
  });

  it.each(["Enter", "Apply"])("keeps a complete custom ID when a catalog model shares its prefix via %s", (action) => {
    const onApplyModel = vi.fn();
    render(<ChatModelDialog {...base} models={[{ provider: "openai", id: "gpt-5-mini" }]} onApplyModel={onApplyModel} />);
    const search = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.change(search, { target: { value: "openai/gpt-5" } });
    if (action === "Enter") fireEvent.keyDown(search, { key: "Enter" });
    else fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApplyModel).toHaveBeenCalledExactlyOnceWith("openai", "gpt-5");
  });

  it.each(["gpt-5", "openai/gpt-5-mini"])("selects a catalog result for %s", (query) => {
    const onApplyModel = vi.fn();
    render(<ChatModelDialog {...base} models={[{ provider: "openai", id: "gpt-5-mini" }]} onApplyModel={onApplyModel} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search models" }), { target: { value: query } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApplyModel).toHaveBeenCalledExactlyOnceWith("openai", "gpt-5-mini");
  });

  it("switches tabs with arrow keys and focuses the search with ⌘F", () => {
    const onTabChange = vi.fn();
    render(<ChatModelDialog {...base} tab="accounts" onTabChange={onTabChange} />);
    const accounts = screen.getByRole("tab", { name: "Accounts" });
    accounts.focus();
    fireEvent.keyDown(accounts, { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenCalledWith("models");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Models" }));
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search providers" }));
  });

  it("shows Connecting… instead of ready-empty copy while the catalogue is connecting", () => {
    const connecting = { catalogueStatus: "connecting" as const };
    const models = renderToStaticMarkup(<ChatModelDialog {...base} models={[]} {...connecting} />);
    expect(models).toContain("Connecting…");
    expect(models).not.toContain("No models match");
    const accounts = renderToStaticMarkup(<ChatModelDialog {...base} tab="accounts" models={[]} loginProviders={[]} {...connecting} />);
    expect(accounts).toContain("Connecting…");
    expect(accounts).not.toContain("No Chat-capable providers yet.");
  });

  it("does not list favourites when the catalogue is empty", () => {
    const html = renderToStaticMarkup(<ChatModelDialog {...base} models={[]} favorites={["xai/grok-4.6"]} onToggleFavorite={vi.fn()} />);
    expect(html).toContain("No models match");
    expect(html).not.toContain("chat-model-item");
  });

  it("does not list a starred model the query does not match", () => {
    render(<ChatModelDialog {...base} favorites={["xai/grok-4.6"]} onToggleFavorite={vi.fn()} preselect="nope-nope" />);
    expect(screen.queryByRole("button", { name: /xai\/grok-4.6/ })).toBeNull();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("still lists a starred model the query matches", () => {
    const html = renderToStaticMarkup(<ChatModelDialog {...base} favorites={["xai/grok-4.6"]} onToggleFavorite={vi.fn()} preselect="grok" />);
    expect(html).toContain("xai/grok-4.6");
    expect(html).not.toContain("No models match");
  });

  it("pins Alinery at the top of Accounts and lists hosted models with a cost band", () => {
    const hosted = {
      provider: "alinery",
      defaultModel: "alinery/Qwen3.6-35B-A3B",
      baseUrl: "https://inference.alinery.ai/v1",
      plansUrl: "https://accounts.alinery.ai/plans",
      models: [{ id: "Qwen3.6-35B-A3B", name: "Qwen3.6-35B-A3B", contextWindow: 1, maxTokens: 1, price: 2 }],
      ready: true,
      upsell: null,
      source: "live",
    };
    const accounts = renderToStaticMarkup(
      <ChatModelDialog
        {...base}
        tab="accounts"
        hosted={hosted}
        models={[{ provider: "anthropic", id: "claude" }]}
        loginProviders={[{ id: "anthropic", name: "Anthropic", available: true, authenticated: false }]}
      />,
    );
    expect(accounts.indexOf("Alinery")).toBeGreaterThan(-1);
    expect(accounts.indexOf("Alinery")).toBeLessThan(accounts.indexOf("Anthropic"));
    expect(accounts).toContain("Ready");
    expect(accounts).not.toContain("Advanced");

    const models = renderToStaticMarkup(<ChatModelDialog {...base} hosted={hosted} />);
    expect(models).toContain("alinery/Qwen3.6-35B-A3B");
    expect(models).toContain("cost 2 of 5");
    expect(models).toContain("xai/grok-4.6");
  });

  it("upsells unsigned hosted models instead of applying them", () => {
    const hosted = {
      provider: "alinery",
      defaultModel: "alinery/Qwen3.6-35B-A3B",
      baseUrl: "https://inference.alinery.ai/v1",
      plansUrl: "https://accounts.alinery.ai/plans",
      models: [{ id: "Qwen3.6-35B-A3B", name: "Qwen3.6-35B-A3B", contextWindow: 1, maxTokens: 1, price: 1 }],
      ready: false,
      upsell: "sign-in" as const,
      source: "live",
    };
    const accounts = renderToStaticMarkup(<ChatModelDialog {...base} tab="accounts" hosted={hosted} />);
    expect(accounts).toContain("Sign in");
    const unpaid = renderToStaticMarkup(<ChatModelDialog {...base} tab="accounts" hosted={{ ...hosted, upsell: "subscribe" }} />);
    expect(unpaid).toContain("Subscribe");
    const buy = renderToStaticMarkup(<ChatModelDialog {...base} tab="accounts" hosted={{ ...hosted, upsell: "buy-credits" }} />);
    expect(buy).toContain("Buy credits");
    const balanced = renderToStaticMarkup(<ChatModelDialog {...base} tab="accounts" hosted={{ ...hosted, ready: true, upsell: null, balanceCents: 1300 }} />);
    expect(balanced).toContain("$13.00");
    const models = renderToStaticMarkup(<ChatModelDialog {...base} hosted={hosted} />);
    expect(models).toContain("alinery/Qwen3.6-35B-A3B");
  });

  it("shows a member each team Alinery beside their personal one, and leaves an owner's single card", async () => {
    const hosted = {
      provider: "alinery",
      defaultModel: "alinery/Qwen3.6-35B-A3B",
      baseUrl: "https://inference.alinery.ai/v1",
      plansUrl: "https://accounts.alinery.ai/plans",
      models: [{ id: "Qwen3.6-35B-A3B", name: "Qwen3.6-35B-A3B", contextWindow: 1, maxTokens: 1, price: 1 }],
      ready: true,
      upsell: null,
      source: "live" as const,
      balanceCents: 500,
    };
    const ipc = await import("../ipc");
    vi.mocked(ipc.accountTeams).mockResolvedValue({
      pots: [
        { teamId: null, name: "Personal", role: "personal", balanceCents: 500 },
        { teamId: "team-1", name: "SuperTech1", role: "admin", balanceCents: 2669 },
      ],
      pendingInvites: [],
    });
    render(<ChatModelDialog {...base} tab="accounts" hosted={hosted} />);
    expect(await screen.findByText("Alinery · SuperTech1")).toBeTruthy();
    expect(screen.getByText("$5.00")).toBeTruthy();
    expect(screen.getByText("$26.69")).toBeTruthy();
    cleanup();

    let resolvePots: (value: Awaited<ReturnType<typeof ipc.accountTeams>>) => void = () => {};
    vi.mocked(ipc.accountTeams).mockReturnValue(
      new Promise((resolve) => {
        resolvePots = resolve;
      }),
    );
    render(<ChatModelDialog {...base} tab="accounts" hosted={{ ...hosted, balanceCents: 2669 }} />);
    await act(async () => {
      resolvePots({ pots: [{ teamId: "team-1", name: "SuperTech1", role: "owner", balanceCents: 2669 }], pendingInvites: [] });
    });
    expect(screen.queryByText("Alinery · SuperTech1")).toBeNull();
    expect(screen.getByText("$26.69")).toBeTruthy();
  });

  it("keeps unpaid hosted model clicks in the dialog instead of opening billing", () => {
    const hosted = {
      provider: "alinery",
      defaultModel: "alinery/Qwen3.6-35B-A3B",
      baseUrl: "https://inference.alinery.ai/v1",
      plansUrl: "https://accounts.alinery.ai/plans",
      models: [{ id: "Qwen3.6-35B-A3B", name: "Qwen3.6-35B-A3B", contextWindow: 1, maxTokens: 1, price: 1 }],
      ready: false,
      upsell: "subscribe" as const,
      source: "live",
    };
    const onTabChange = vi.fn();
    const onSubscribe = vi.fn();
    const onApplyModel = vi.fn();
    render(<ChatModelDialog {...base} hosted={hosted} onTabChange={onTabChange} onSubscribe={onSubscribe} onApplyModel={onApplyModel} />);
    fireEvent.click(screen.getByRole("button", { name: /alinery\/Qwen3.6-35B-A3B/i }));
    expect(onApplyModel).not.toHaveBeenCalled();
    expect(onSubscribe).not.toHaveBeenCalled();
    expect(onTabChange).toHaveBeenCalledWith("accounts");
  });

  it("omits hosted models from role assignment until ready", () => {
    const hosted = {
      provider: "alinery",
      defaultModel: "alinery/Qwen3.6-35B-A3B",
      baseUrl: "https://inference.alinery.ai/v1",
      plansUrl: "https://accounts.alinery.ai/plans",
      models: [{ id: "Qwen3.6-35B-A3B", name: "Qwen3.6-35B-A3B", contextWindow: 1, maxTokens: 1, price: 1 }],
      ready: false,
      upsell: "sign-in" as const,
      source: "live",
    };
    render(<ChatModelDialog {...base} hosted={hosted} />);
    fireEvent.click(screen.getByText("Role defaults (for playbooks that support them)"));
    const values = [...screen.getByLabelText("Model for planner").querySelectorAll("option")].map((option) => (option as HTMLOptionElement).value);
    expect(values).toContain("xai/grok-4.6");
    expect(values.some((value) => value.startsWith("alinery/"))).toBe(false);

    cleanup();
    render(<ChatModelDialog {...base} hosted={{ ...hosted, ready: true, upsell: null, source: "live" }} />);
    fireEvent.click(screen.getByText("Role defaults (for playbooks that support them)"));
    const readyValues = [...screen.getByLabelText("Model for planner").querySelectorAll("option")].map((option) => (option as HTMLOptionElement).value);
    expect(readyValues).toContain("alinery/Qwen3.6-35B-A3B");
  });

  it("preserves unavailable role assignments and permits replacing or clearing them", () => {
    const onAssignRole = vi.fn();
    render(<ChatModelDialog {...base} modelRoles={{ default: "s/default", planner: "old/private" }} onAssignRole={onAssignRole} />);
    fireEvent.click(screen.getByText("Role defaults (for playbooks that support them)"));
    const select = screen.getByLabelText("Model for planner") as HTMLSelectElement;
    expect(select.value).toBe("old/private");
    fireEvent.change(select, { target: { value: "xai/grok-4.6" } });
    expect(onAssignRole).toHaveBeenLastCalledWith("planner", "xai/grok-4.6");
    fireEvent.change(select, { target: { value: "" } });
    expect(onAssignRole).toHaveBeenLastCalledWith("planner", null);
    // default is the Settings default: shown, not a select.
    expect(screen.queryByLabelText("Model for default")).toBeNull();
    expect(screen.getByText(/s\/default · set in Settings/)).toBeTruthy();
  });

  it("keeps diagnostics collapsed without blocking model selection", () => {
    const error = `project ownership unavailable: ${"project owner is still running (/repo/.alinery/owner.lock); ".repeat(30)}`;
    const onApplyModel = vi.fn();
    render(<ChatModelDialog {...base} error={error} onApplyModel={onApplyModel} />);
    const details = screen.getByText("Technical details").closest("details");
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain(error);
    expect(screen.getByRole("alert").textContent).not.toContain(".lock");
    fireEvent.click(screen.getByRole("button", { name: /xai\/grok-4.6/ }));
    expect(onApplyModel).toHaveBeenCalledWith("xai", "grok-4.6");
  });
});

describe("ChatToolsDialog", () => {
  it("lists dumpTools names", () => {
    const html = renderToStaticMarkup(<ChatToolsDialog tools={[{ name: "read", description: "Read a file" }]} onClose={vi.fn()} />);
    expect(html).toContain("read");
    expect(html).toContain("Read a file");
  });
});

describe("ChatMcpDialog", () => {
  it("shows the empty sentence", () => {
    const html = renderToStaticMarkup(<ChatMcpDialog rows={[]} empty onPrompt={vi.fn()} onClose={vi.fn()} />);
    expect(html).toContain("No MCP servers configured");
  });
});
