import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArchiveFilter, ListToolbar } from "./ListToolbar";

afterEach(cleanup);
it("leaves shared Sessions defaults unchanged", () => {
  render(
    <ListToolbar label="Sessions" query="" onQueryChange={() => {}} shown={1} total={2} filtered onReset={() => {}}>
      <ArchiveFilter checked={false} onChange={() => {}} />
    </ListToolbar>,
  );
  expect(screen.getByRole("searchbox", { name: "Search sessions" })).toBeDefined();
  expect(screen.getByText("1 of 2 sessions")).toBeDefined();
  expect(screen.getByRole("button", { name: "Include archived" }).title).toBe("Show active and archived items");
});
it("supports scoped Tasks copy without changing shared toggle semantics", () => {
  const toggle = vi.fn();
  render(
    <ListToolbar
      label="Tasks"
      searchLabel="ordinary tasks"
      countLabel="ordinary tasks"
      scopeDescription="Ordinary scope only"
      query=""
      onQueryChange={() => {}}
      shown={1}
      total={3}
      filtered
      onReset={() => {}}
    >
      <ArchiveFilter checked={false} onChange={toggle} title="Show ordinary history" checkedTitle="Hide ordinary history" />
    </ListToolbar>,
  );
  expect(screen.getByRole("searchbox", { name: "Search ordinary tasks" })).toBeDefined();
  expect(screen.getByText("1 of 3 ordinary tasks")).toBeDefined();
  expect(screen.getByLabelText("Filter ordinary tasks").getAttribute("aria-describedby")).toBe(screen.getByText("Ordinary scope only").id);
  const button = screen.getByRole("button", { name: "Include archived", pressed: false });
  expect(button.title).toBe("Show ordinary history");
  fireEvent.click(button);
  expect(toggle).toHaveBeenCalledWith(true);
});
