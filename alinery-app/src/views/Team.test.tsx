import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import { mockIpc } from "../test/mockIpc";
import type { DesktopTeams, TeamShare, TeamShareDetail } from "../types";

const mocks = vi.hoisted(() => ({
  accountTeams: vi.fn<() => Promise<DesktopTeams>>(),
  accountTeamShares: vi.fn<() => Promise<{ shares: TeamShare[] }>>(),
  accountTeamShare: vi.fn<(id: string) => Promise<TeamShareDetail>>(),
  accountShareDaemon: vi.fn<(repo: string, teamId: string) => Promise<void>>(),
}));

vi.mock("../ipc", () => mockIpc({ ...mocks, listChatRepos: async () => ["/code/atlas"] }));

import { TeamView } from "./Team";

const billing: TeamShare = { id: "s1", team_id: "t1", name: "billing-service", online: true, mine: false };
const mobile: TeamShare = { id: "s2", team_id: "t1", name: "mobile-app", online: true, mine: false };
const detail = (slug: string): TeamShareDetail => ({ tasks: [{ task_slug: slug }], artifacts: [], comments: [] });
const view = (active: boolean) => <TeamView active={active} appearance={DEFAULT_APPEARANCE} onAppearanceChange={() => {}} onNoTeams={() => {}} />;
const renderTeam = () => render(view(true));

afterEach(cleanup);
beforeEach(() => {
  mocks.accountTeams.mockReset().mockResolvedValue({ pots: [{ teamId: "t1", name: "Platform", role: "member", balanceCents: 0 }], pendingInvites: [] });
  mocks.accountTeamShares.mockReset().mockResolvedValue({ shares: [billing, mobile] });
  mocks.accountTeamShare.mockReset().mockResolvedValue(detail("retry-invoices"));
  mocks.accountShareDaemon.mockReset().mockResolvedValue();
});

it("says a shared daemon's tasks are loading, then why they did not, and retries", async () => {
  let fail = (_: unknown) => {};
  mocks.accountTeamShare.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  renderTeam();
  fireEvent.click(await screen.findByText("billing-service"));
  expect(screen.getByText("Loading tasks")).toBeTruthy();
  expect(screen.queryByText("0 tasks")).toBeNull();
  fail("accounts did not answer (503)");
  expect((await screen.findByRole("alert")).textContent).toContain("accounts did not answer (503)");
  expect(screen.queryByText("0 tasks")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect((await screen.findAllByText("retry-invoices")).length).toBeGreaterThan(0);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps the tasks on screen when a refresh fails, and says so", async () => {
  mocks.accountTeamShare.mockReset().mockResolvedValueOnce(detail("retry-invoices")).mockRejectedValue("accounts did not answer (503)");
  renderTeam();
  fireEvent.click(await screen.findByText("billing-service"));
  await screen.findAllByText("retry-invoices");
  fireEvent.click(screen.getByRole("button", { name: /^Pull/ }));
  expect(await screen.findByText("Couldn't refresh this daemon's tasks")).toBeTruthy();
  expect(screen.getAllByText("retry-invoices").length).toBeGreaterThan(0);
});

it("does not show one daemon's late tasks under another", async () => {
  let answerBilling = (_: TeamShareDetail) => {};
  mocks.accountTeamShare.mockImplementation((id) =>
    id === "s1"
      ? new Promise((resolve) => {
          answerBilling = resolve;
        })
      : new Promise(() => {}),
  );
  renderTeam();
  fireEvent.click(await screen.findByText("billing-service"));
  fireEvent.click(screen.getByRole("button", { name: "Team" }));
  fireEvent.click(await screen.findByText("mobile-app"));
  await act(async () => answerBilling(detail("retry-invoices")));
  expect(screen.queryByText("retry-invoices")).toBeNull();
  expect(screen.getByText("Loading tasks")).toBeTruthy();
});

it("does not say nobody has shared until it knows", async () => {
  let fail = (_: unknown) => {};
  mocks.accountTeamShares.mockReset().mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  mocks.accountTeamShares.mockResolvedValue({ shares: [{ ...billing, name: "atlas", mine: true }] });
  renderTeam();
  // A daemon that may already be shared does not offer Share.
  expect(((await screen.findByRole("button", { name: "Share" })) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Loading shared daemons")).toBeTruthy();
  expect(screen.queryByText("No teammate has shared a daemon yet.")).toBeNull();
  fail("accounts did not answer (503)");
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load shared daemons");
  expect(screen.queryByText("No teammate has shared a daemon yet.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("button", { name: "Stop sharing" })).toBeTruthy();
  expect(screen.getByText("No teammate has shared a daemon yet.")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says the teams did not load, and why", async () => {
  mocks.accountTeams.mockReset().mockRejectedValue("accounts did not answer (503)");
  renderTeam();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn't load your teams");
  expect(alert.textContent).toContain("accounts did not answer (503)");
  expect(screen.queryByText("Loading teams")).toBeNull();
  expect(await screen.findByText("billing-service")).toBeTruthy();
});

it("keeps what it has when coming back to the tab finds the service down", async () => {
  const { rerender } = render(view(true));
  await screen.findByText("billing-service");
  mocks.accountTeams.mockRejectedValue("accounts did not answer (503)");
  mocks.accountTeamShares.mockRejectedValue("accounts did not answer (503)");
  rerender(view(false));
  rerender(view(true));
  const warning = await screen.findByRole("status");
  await waitFor(() => expect(warning.textContent).toContain("Couldn't refresh your teams or shared daemons"));
  expect(warning.textContent).toContain("accounts did not answer (503)");
  expect(screen.getByText("billing-service")).toBeTruthy();
  expect(screen.getByRole("option", { name: "Platform" })).toBeTruthy();
});

it("says which team a daemon is shared with, whichever team is picked for the next one", async () => {
  mocks.accountTeams.mockReset().mockResolvedValue({
    pots: [
      { teamId: "t1", name: "Platform", role: "member", balanceCents: 0 },
      { teamId: "t2", name: "Mobile", role: "member", balanceCents: 0 },
    ],
    pendingInvites: [],
  });
  mocks.accountTeamShares.mockReset().mockResolvedValue({ shares: [{ id: "s0", team_id: "t2", name: "atlas", mine: true }] });
  renderTeam();
  expect(await screen.findByText("Shared with Mobile")).toBeTruthy();
  expect((screen.getByLabelText("Share with") as HTMLSelectElement).value).toBe("t1");
});

it("shares with the team the picker shows, keeping the picked one only while the account is in it", async () => {
  const answer = (...names: string[]): DesktopTeams => ({
    pots: [{ teamId: null, name: "Personal", role: "owner", balanceCents: 0 }, ...names.map((name) => ({ teamId: `id-${name}`, name, role: "member", balanceCents: 0 }))],
    pendingInvites: [],
  });
  const picker = () => screen.getByLabelText("Share with") as HTMLSelectElement;
  mocks.accountTeams.mockResolvedValue(answer("Platform", "Mobile"));
  const { rerender } = render(view(true));
  await screen.findByRole("option", { name: "Mobile" });
  fireEvent.change(picker(), { target: { value: "id-Mobile" } });

  mocks.accountTeams.mockResolvedValue(answer("Design", "Mobile"));
  rerender(view(false));
  rerender(view(true));
  await screen.findByRole("option", { name: "Design" });
  expect(picker().value).toBe("id-Mobile");

  mocks.accountTeams.mockResolvedValue(answer("Design"));
  rerender(view(false));
  rerender(view(true));
  await waitFor(() => expect(screen.queryByRole("option", { name: "Mobile" })).toBeNull());
  expect(picker().value).toBe("id-Design");
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  expect(mocks.accountShareDaemon).toHaveBeenCalledWith("/code/atlas", "id-Design");
});
