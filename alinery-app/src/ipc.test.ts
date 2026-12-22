import { describe, expect, it, vi } from "vitest";

type Event = { payload: unknown };
const listeners: { name: string; handler: (event: Event) => void }[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (typeof listeners)[number]["handler"]) => {
    listeners.push({ name, handler });
    return () => {};
  }),
}));

const { onGlobalSettingsRemoteSync, onProviderCallback, onProviderCallbackExpired, onRemoteHostConnected, onUpdateDownloadProgress } = await import("./ipc");

function fire(name: string, payload: Event["payload"]) {
  for (const listener of listeners) if (listener.name === name) listener.handler({ payload });
}

describe("onRemoteHostConnected", () => {
  it("fires on the host event until it is unlistened", async () => {
    const handler = vi.fn();
    const stop = onRemoteHostConnected(handler);
    await Promise.resolve();
    const fireHost = () => fire("remote_host_connected", { id: "", attach_id: 0 });
    fireHost();
    expect(handler).toHaveBeenCalledTimes(1);
    stop();
    fireHost();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("onGlobalSettingsRemoteSync", () => {
  it("validates host failures, clears them, tolerates malformed payloads, and unlistens", async () => {
    const handler = vi.fn();
    const stop = onGlobalSettingsRemoteSync(handler);
    await Promise.resolve();
    const emit = (failures: unknown) => fire("global_settings_remote_sync", { failures });
    emit([]);
    expect(handler).toHaveBeenLastCalledWith([]);
    emit([{ host_id: "host-a", error: "offline" }]);
    expect(handler).toHaveBeenLastCalledWith([{ host_id: "host-a", error: "offline" }]);
    emit([]);
    expect(handler).toHaveBeenLastCalledWith([]);
    emit([{ host_id: "host-a", error: 12 }]);
    expect(handler).toHaveBeenLastCalledWith([]);
    fire("global_settings_remote_sync", null);
    expect(handler).toHaveBeenLastCalledWith([]);
    stop();
    emit([{ host_id: "late", error: "ignored" }]);
    expect(handler).toHaveBeenCalledTimes(5);
  });
});

describe("onProviderCallback", () => {
  it("hands over the URL the browser's redirect carried, and stops when unlistened", async () => {
    const handler = vi.fn();
    const stop = onProviderCallback(handler);
    await Promise.resolve();
    fire("provider_callback", { url: "http://127.0.0.1:1455/auth/callback?code=ac_2&state=s" });
    expect(handler).toHaveBeenCalledWith("http://127.0.0.1:1455/auth/callback?code=ac_2&state=s");
    stop();
    fire("provider_callback", { url: "http://127.0.0.1:1455/auth/callback?code=late" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("ignores an event with no URL rather than replying to the daemon with nothing", async () => {
    const handler = vi.fn();
    onProviderCallback(handler);
    await Promise.resolve();
    fire("provider_callback", {});
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("onUpdateDownloadProgress", () => {
  it("forwards {downloaded, total}, tolerates malformed payloads, and stops when unlistened", async () => {
    const handler = vi.fn();
    const stop = onUpdateDownloadProgress(handler);
    await Promise.resolve();
    fire("update_download_progress", { downloaded: 512, total: 4096 });
    expect(handler).toHaveBeenLastCalledWith({ downloaded: 512, total: 4096 });
    fire("update_download_progress", { downloaded: "lots" });
    fire("update_download_progress", null);
    expect(handler).toHaveBeenCalledTimes(1);
    stop();
    fire("update_download_progress", { downloaded: 4096, total: 4096 });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("onProviderCallbackExpired", () => {
  it("fires when the listener gives up, and stops when unlistened", async () => {
    const handler = vi.fn();
    const stop = onProviderCallbackExpired(handler);
    await Promise.resolve();
    fire("provider_callback_expired", {});
    expect(handler).toHaveBeenCalledTimes(1);
    stop();
    fire("provider_callback_expired", {});
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
