import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as ipc from "./ipc";
import { ExecutionAvailabilityNotice } from "./shared";
import type { RemoteHostView, TaskExecutionReply } from "./types";

vi.mock("./ipc", async () => (await import("./test/mockIpc")).mockIpc());

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const REMOTE = "alinery+ssh://box-1/srv/app";
// Only `live` is read while the daemon is unavailable.
const offline = { live: { status: "offline", detail: "The daemon disconnected." } } as unknown as TaskExecutionReply;

const host = (state: RemoteHostView["state"], extra: Partial<RemoteHostView> = {}): RemoteHostView => ({
  host_id: "box-1",
  label: "Box",
  destination: "me@box",
  state,
  gave_up: false,
  phase: "",
  error: null,
  home: "/home/me",
  platform: "Linux x64",
  sharing_reviewed: true,
  erased_sign_ins: [],
  ...extra,
});

const serve = (view: RemoteHostView) => vi.mocked(ipc.remoteHosts).mockResolvedValue([view]);

describe("ExecutionAvailabilityNotice for a remote repo", () => {
  it("says the host is not connected and reconnects it the way the repo switcher does", async () => {
    serve(host("failed", { gave_up: true, error: "ssh authentication failed" }));
    render(<ExecutionAvailabilityNotice view={offline} repo={REMOTE} />);
    expect(await screen.findByText("Box is not connected. Last attempt: ssh authentication failed.")).toBeTruthy();
    expect(screen.getByText(/Owner daemon is unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(ipc.remoteConnect).toHaveBeenCalledWith("box-1", false);
  });

  it("says it is reconnecting by itself and still offers Reconnect between attempts", async () => {
    serve(host("reconnecting", { error: "ssh timed out" }));
    render(<ExecutionAvailabilityNotice view={offline} repo={REMOTE} />);
    expect(await screen.findByText("Reconnecting to Box automatically. Last attempt: ssh timed out.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Reconnect" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the attempt in progress with Reconnect held off", async () => {
    serve(host("connecting", { phase: "Checking the host" }));
    render(<ExecutionAvailabilityNotice view={offline} repo={REMOTE} />);
    expect(await screen.findByText("Reconnecting to Box: Checking the host…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Reconnect" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers nothing when the host is connected: a daemon conflict has its own banner", async () => {
    serve(host("connected"));
    render(<ExecutionAvailabilityNotice view={offline} repo={REMOTE} />);
    await vi.waitFor(() => expect(ipc.remoteHosts).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
  });

  it("offers nothing for a local repo, and does not ask about hosts", () => {
    render(<ExecutionAvailabilityNotice view={offline} repo="/repo-a" />);
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    expect(ipc.remoteHosts).not.toHaveBeenCalled();
  });
});
