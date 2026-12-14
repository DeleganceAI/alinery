import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const css = readFileSync("src/views/TaskList.css", "utf8");

import { TaskLocationDetail } from "./TaskListRows";

vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());
afterEach(cleanup);

it("enforces both 24px target dimensions for one-character location details, including their shrinkable metadata parent", () => {
  // jsdom has no container layout. Apply the actual owning declarations, not invented
  // geometry; native bounding boxes and compact wrapping remain human acceptance.
  const style = document.createElement("style");
  style.textContent = ["task-location-button", "task-location-detail"]
    .map((name) => {
      const rule = css.match(new RegExp(`\\.task-list-view \\.${name} \\{[^}]+\\}`))?.[0];
      expect(rule).toBeDefined();
      return rule;
    })
    .join("\n");
  document.head.append(style);
  try {
    render(
      <div className="task-list-view">
        <div className="task-subline">
          <TaskLocationDetail label="x" context="This computer (local) · /x" />
        </div>
      </div>,
    );
    const button = screen.getByRole("button", { name: "x" });
    const computed = getComputedStyle(button);
    expect(computed.minInlineSize).toBe("24px");
    expect(computed.minHeight).toBe("24px");
    expect(computed.flexShrink).toBe("0");
    expect(getComputedStyle(button.parentElement as HTMLElement).minInlineSize).toBe("24px");
    expect(getComputedStyle(button.parentElement as HTMLElement).flexShrink).toBe("0");
    expect(screen.getByRole("tooltip").textContent).toBe("This computer (local) · /x");
  } finally {
    style.remove();
  }
});
