import { fireEvent, within } from "@testing-library/react";

/** A task row's kebab-menu item, with the menu opened to reach it. */
export function taskAction(taskName: string, action: string, root: HTMLElement = document.body): HTMLElement {
  const scope = within(root);
  if (!scope.queryByRole("menu", { name: `${taskName} actions` })) fireEvent.click(scope.getByRole("button", { name: `${taskName} actions` }));
  return within(scope.getByRole("menu", { name: `${taskName} actions` })).getByRole("menuitem", { name: action });
}
