import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockIpc } from "./test/mockIpc";

vi.mock("./ipc", () => mockIpc({}));

import { UpdateModal } from "./UpdateModal";

afterEach(cleanup);

const base = {
  version: "0.12.0",
  downloaded: 0,
  total: 400 * 1024 * 1024,
  error: null,
  applying: false,
  onHide: vi.fn(),
  onRestart: vi.fn(),
  onRetry: vi.fn(),
};

describe("UpdateModal", () => {
  it("shows determinate progress while downloading", () => {
    render(<UpdateModal {...base} phase="downloading" downloaded={100 * 1024 * 1024} total={400 * 1024 * 1024} />);
    const bar = screen.getByRole("progressbar", { name: "Downloading Alinery 0.12.0" });
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByText("100.0 MB of 400.0 MB · 25%")).toBeTruthy();
  });

  it("hides without cancelling via the X and via Hide", () => {
    const onHide = vi.fn();
    render(<UpdateModal {...base} phase="downloading" onHide={onHide} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(onHide).toHaveBeenCalledTimes(2);
  });

  it("shows the restart action once the download is ready", () => {
    const onRestart = vi.fn();
    render(<UpdateModal {...base} phase="ready" downloaded={base.total} onRestart={onRestart} />);
    fireEvent.click(screen.getByRole("button", { name: "Restart & update" }));
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Later" })).toBeTruthy();
  });

  it("disables the restart action while applying", () => {
    render(<UpdateModal {...base} phase="ready" downloaded={base.total} applying />);
    expect((screen.getByRole("button", { name: "Restarting…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the error and retries from the failed phase", () => {
    const onRetry = vi.fn();
    render(<UpdateModal {...base} phase="failed" error="timed out reading response" onRetry={onRetry} />);
    expect(screen.getByText(/timed out reading response/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
