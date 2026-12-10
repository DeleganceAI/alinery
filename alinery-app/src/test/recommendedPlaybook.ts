// What `vi.mock("../recommendedPlaybook", ...)` answers in a test about stars or the picker's default. The key is a fixture, on
// purpose not the playbook the app ships, so changing what ships rewrites no test.
export const recommendedPlaybookFixture = () => ({
  RECOMMENDED_PLAYBOOK: { scope: "bundled", key: "superdevelop" },
  RECOMMENDED_TITLE: "SuperDevelop",
});
