import { describe, expect, it, vi } from "vitest";
import { buildTaskLocations, pinRecoveryEligibility } from "./taskListLocation";
import { taskNameCollator } from "./taskListModel";

vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());
const hosts = { h1: { label: "Machine", ssh_args: [] }, h2: { label: "machine", ssh_args: [] }, h3: { label: "This computer", ssh_args: [] } };
describe("location labels", () => {
  it("disambiguates hosts and repos deterministically, with full context", () => {
    const knownRepos = ["/a/repo", "/b/repo", "alinery+ssh://h1/x/repo", "alinery+ssh://h2/x/repo", "alinery+ssh://h3/x/unique", "alinery+ssh://fallback/x/other"];
    const locations = (knownRepos: string[]) => buildTaskLocations({ knownRepos, repos: [], pins: [], configuredHosts: hosts });
    const a = locations(knownRepos);
    const b = locations([...knownRepos].reverse());
    for (const [key, loc] of a) expect(b.get(key)).toEqual(loc);
    expect(a.get("/a/repo")?.repositoryLabel).toBe("repo · This computer · a/repo");
    expect(a.get("alinery+ssh://h1/x/repo")?.repositoryLabel).toBe("repo · Machine · h1");
    expect(a.get("alinery+ssh://h2/x/repo")?.serverLabel).toBe("machine · h2");
    expect(a.get("alinery+ssh://h3/x/unique")?.serverLabel).toBe("This computer · h3");
    expect(a.get("alinery+ssh://h3/x/unique")?.repositoryLabel).toBe("unique");
    expect(a.get("alinery+ssh://fallback/x/other")?.serverLabel).toBe("fallback");
    expect(a.get("alinery+ssh://h1/x/repo")?.fullContext).toContain("h1:/x/repo");
  });
  it("rechecks generated Server labels against all host identities deterministically", () => {
    const configuredHosts = {
      a: { label: "Lab", ssh_args: [] },
      b: { label: "Lab", ssh_args: [] },
      c: { label: "Lab · a", ssh_args: [] },
      d: { label: "Lab · a · a", ssh_args: [] },
      e: { label: "This computer", ssh_args: [] },
      f: { label: "This computer · e", ssh_args: [] },
      H01: { label: "Rack", ssh_args: [] },
      h1: { label: "rack", ssh_args: [] },
    };
    const repos = Object.keys(configuredHosts).map((id) => `alinery+ssh://${id}/r${id}`);
    repos.push("/local");
    const forward = buildTaskLocations({ knownRepos: repos, repos: [], pins: [], configuredHosts });
    const reverse = buildTaskLocations({ knownRepos: [...repos].reverse(), repos: [], pins: [], configuredHosts: Object.fromEntries(Object.entries(configuredHosts).reverse()) });
    for (const [repo, loc] of forward) {
      expect(reverse.get(repo)).toEqual(loc);
      expect(loc.repoKey).toBe(repo);
      expect(loc.fullContext).toContain(loc.serverLabel);
      for (const other of forward.values()) if (loc.hostId !== other.hostId) expect(taskNameCollator.compare(loc.serverLabel, other.serverLabel)).not.toBe(0);
    }
    expect(forward.get("/local")?.serverLabel).toBe("This computer");
  });
  it("reserves generated Repository qualifiers against saved collision chains independent of input order", () => {
    const knownRepos = ["/a/X", "/b/X"];
    const pins = ["X · This computer · a/X", "X · This computer · a/X · local · /a/X", "X · This computer · a/X · local · /a/X · 02"].map((repositoryName, i) => ({
      repoKey: `/removed/${i}`,
      taskSlug: "root",
      recognition: { taskName: "Saved", repositoryName, serverLabel: "This computer" },
    }));
    const forward = buildTaskLocations({ knownRepos, repos: [], pins, configuredHosts: {} });
    const reverse = buildTaskLocations({ knownRepos: [...knownRepos].reverse(), repos: [], pins: [...pins].reverse(), configuredHosts: {} });
    for (const [key, loc] of forward) {
      expect(reverse.get(key)).toEqual(loc);
      expect(loc.repoKey).toBe(key);
      expect(loc.fullContext).toBe(`This computer (local) · ${key}`);
      for (const other of forward.values()) if (other.repoKey !== key) expect(taskNameCollator.compare(loc.repositoryLabel, other.repositoryLabel)).not.toBe(0);
    }
    expect(forward.get("/a/X")?.repositoryLabel).toBe("X · This computer · a/X · local · /a/X · 3");
    expect(pins.map((pin) => pin.repoKey)).toEqual(["/removed/0", "/removed/1", "/removed/2"]);
  });
  it("preserves noncolliding saved recognition on other repositories of the same host", () => {
    const repo = "alinery+ssh://h/current";
    const savedRepo = "alinery+ssh://h/removed";
    const pins = [{ repoKey: savedRepo, taskSlug: "root", recognition: { taskName: "Saved", repositoryName: "Remembered repo", serverLabel: "Remembered host" } }];
    const result = buildTaskLocations({ knownRepos: [repo], repos: [], pins, configuredHosts: { h: { label: "Current host", ssh_args: [] } } });
    expect(result.get(repo)?.serverLabel).toBe("Current host");
    expect(result.get(savedRepo)?.serverLabel).toBe("Remembered host");
  });
  it("uses the same natural equality for numeric/case variants", () => {
    const repos = ["/a/Repo02", "/b/repo2"];
    const result = buildTaskLocations({ knownRepos: repos, repos: [], pins: [], configuredHosts: {} });
    expect(result.get(repos[0])?.repositoryLabel).toContain("a/Repo02");
    expect(result.get(repos[1])?.repositoryLabel).toContain("b/repo2");
  });
  it("changes configured labels without identity changes and retains removed recognition", () => {
    const key = "alinery+ssh://h1/x/repo";
    const base = { knownRepos: [key], repos: [], pins: [], configuredHosts: hosts };
    const a = buildTaskLocations(base).get(key);
    const b = buildTaskLocations({ ...base, configuredHosts: { h1: { ...hosts.h1, label: "Renamed" } } }).get(key);
    expect(a?.repoKey).toBe(b?.repoKey);
    expect(b?.serverLabel).toBe("Renamed");
    expect(
      buildTaskLocations({
        ...base,
        knownRepos: [],
        pins: [{ repoKey: key, taskSlug: "a", recognition: { taskName: "A", repositoryName: "Saved repo", serverLabel: "Saved server" } }],
      }).get(key)?.repositoryLabel,
    ).toBe("Saved repo");
  });
  it("offers only explicit exact configured recovery, not missing tasks on complete snapshots", () => {
    const remote = "alinery+ssh://h1/r";
    const known = ["/r", remote, "alinery+ssh://missing/r", "alinery+ssh://malformed"];
    expect(pinRecoveryEligibility("/r", known, hosts, {})).toEqual({ kind: "local", disabled: false });
    expect(pinRecoveryEligibility(remote, known, hosts, { h1: "reconnecting" })).toEqual({ kind: "remote", disabled: true });
    expect(pinRecoveryEligibility(remote, known, hosts, {}, { loaded: true, reachable: true, stale: false }, true)).toBeNull();
    expect(pinRecoveryEligibility(remote, [], hosts, {})).toBeNull();
    expect(pinRecoveryEligibility("alinery+ssh://missing/r", known, hosts, {})).toBeNull();
    expect(pinRecoveryEligibility("alinery+ssh://malformed", known, hosts, {})).toBeNull();
    expect(pinRecoveryEligibility(remote, known, hosts, {}, { loaded: true, reachable: false, stale: true }, true)?.kind).toBe("remote");
  });
});

it("reserves This computer even with no local repos and ignores saved-record input order", () => {
  const remote = "alinery+ssh://h/r";
  expect(buildTaskLocations({ knownRepos: [remote], repos: [], pins: [], configuredHosts: { h: { label: "This computer", ssh_args: [] } } }).get(remote)?.serverLabel).toBe(
    "This computer · h",
  );
  const pins = [
    { repoKey: remote, taskSlug: "z", recognition: { taskName: "Z", repositoryName: "Old Z", serverLabel: "Z server" } },
    { repoKey: remote, taskSlug: "a", recognition: { taskName: "A", repositoryName: "Old A", serverLabel: "A server" } },
  ];
  expect(buildTaskLocations({ knownRepos: [], repos: [], pins, configuredHosts: {} }).get(remote)).toEqual(
    buildTaskLocations({ knownRepos: [], repos: [], pins: [...pins].reverse(), configuredHosts: {} }).get(remote),
  );
});
