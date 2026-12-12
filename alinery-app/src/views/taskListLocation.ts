import { parseRemoteRepo, repoDisplayPath } from "../remoteRepo";
import { repoName } from "../shared";
import type { RepoBoardState } from "../sync/board";
import type { RemoteHost, RemoteHostView } from "../types";
import { taskNameCollator } from "./taskListModel";
import type { PinnedRootPreference } from "./taskListPins";
export type TaskLocation = { repoKey: string; hostId: string | null; path: string; repositoryLabel: string; serverLabel: string; fullContext: string };
export function configuredPinRepo(repo: string, knownRepos: string[], hosts: Record<string, RemoteHost>): boolean {
  if (!knownRepos.includes(repo)) return false;
  const remote = parseRemoteRepo(repo);
  return remote ? Object.keys(hosts).includes(remote.hostId) : !repo.startsWith("alinery+ssh:");
}
const equal = (a: string, b: string) => taskNameCollator.compare(a, b) === 0;
/** Naming sees the complete configured/ordinary/saved universe, never the current search matches. */
export function buildTaskLocations({
  knownRepos,
  repos,
  pins,
  configuredHosts,
}: {
  knownRepos: string[];
  repos: string[];
  pins: PinnedRootPreference[];
  configuredHosts: Record<string, RemoteHost>;
}): Map<string, TaskLocation> {
  const universe = [...new Set([...knownRepos, ...repos, ...pins.map((p) => p.repoKey)])].sort();
  const savedByRepo = new Map<string, PinnedRootPreference>();
  for (const pin of [...pins].sort((a, b) => (a.taskSlug < b.taskSlug ? -1 : a.taskSlug > b.taskSlug ? 1 : 0)))
    if (!savedByRepo.has(pin.repoKey)) savedByRepo.set(pin.repoKey, pin);
  const rows = universe.map((repoKey): TaskLocation => {
    const remote = parseRemoteRepo(repoKey);
    const saved = savedByRepo.get(repoKey);
    const configured = configuredPinRepo(repoKey, knownRepos, configuredHosts);
    const serverLabel = !configured && saved ? saved.recognition.serverLabel : remote ? configuredHosts[remote.hostId]?.label || remote.hostId : "This computer";
    return {
      repoKey,
      hostId: remote?.hostId ?? null,
      path: remote?.path ?? repoKey,
      repositoryLabel: !configured && saved ? saved.recognition.repositoryName : repoName(repoKey),
      serverLabel,
      fullContext: "",
    };
  });
  const servers = [
    ...new Map(
      [...rows, { hostId: null, serverLabel: "This computer" }].map(({ hostId, serverLabel }) => [JSON.stringify([hostId, serverLabel]), { hostId, serverLabel }]),
    ).values(),
  ];
  const finalServers = servers.map((server) => ({ ...server, baseLabel: server.serverLabel }));
  for (const server of finalServers) {
    if (server.hostId && servers.some((other) => other.hostId !== server.hostId && equal(server.serverLabel, other.serverLabel))) server.serverLabel += ` · ${server.hostId}`;
  }
  // A generated qualifier can itself be a friendly label. Reserve the complete final universe
  // in stable identity order, including saved recognition, without merging labels from one host.
  for (const server of finalServers) {
    if (!server.hostId) continue;
    const collides = (candidate: string) => finalServers.some((other) => other.hostId !== server.hostId && equal(candidate, other.serverLabel));
    if (!collides(server.serverLabel)) continue;
    const qualified = `${server.serverLabel} · ${server.hostId}`;
    let candidate = qualified;
    let suffix = 2;
    while (collides(candidate)) candidate = `${qualified} · ${suffix++}`;
    server.serverLabel = candidate;
  }
  for (const row of rows) {
    const server = finalServers.find((server) => server.hostId === row.hostId && server.baseLabel === row.serverLabel);
    if (server) row.serverLabel = server.serverLabel;
  }
  const bases = new Map(rows.map((r) => [r.repoKey, r.repositoryLabel]));
  for (const row of rows) {
    if (rows.some((other) => other.repoKey !== row.repoKey && equal(bases.get(other.repoKey) ?? "", bases.get(row.repoKey) ?? ""))) row.repositoryLabel += ` · ${row.serverLabel}`;
  }
  const labels = new Map(rows.map((r) => [r.repoKey, r.repositoryLabel]));
  for (const row of rows) {
    const group = rows.filter((other) => equal(labels.get(other.repoKey) ?? "", labels.get(row.repoKey) ?? ""));
    if (group.length < 2) continue;
    let n = 1;
    const suffix = (r: TaskLocation, count: number) => r.path.split("/").filter(Boolean).slice(-count).join("/");
    const max = Math.max(...group.map((r) => r.path.split("/").length));
    while (n < max && group.some((a, i) => group.some((b, j) => i !== j && equal(suffix(a, n), suffix(b, n))))) n++;
    row.repositoryLabel += ` · ${n >= max ? row.path : suffix(row, n)}`;
  }
  // Qualifiers may themselves be saved recognition labels. Reserve each candidate
  // against the whole live universe in stable repo identity order, including those
  // not processed yet; natural equality also covers case/numeric suffix variants.
  for (const row of rows) {
    const collides = (candidate: string) => rows.some((other) => other !== row && equal(candidate, other.repositoryLabel));
    if (collides(row.repositoryLabel)) {
      const qualified = `${row.repositoryLabel} · ${row.hostId ?? "local"} · ${row.path}`;
      let candidate = qualified;
      let suffix = 2;
      while (collides(candidate)) candidate = `${qualified} · ${suffix++}`;
      row.repositoryLabel = candidate;
    }
    row.fullContext = `${row.serverLabel}${row.hostId ? ` (${row.hostId})` : " (local)"} · ${repoDisplayPath(row.repoKey)}`;
  }
  return new Map(rows.map((row) => [row.repoKey, row]));
}
export function pinRecoveryEligibility(
  repoKey: string,
  knownRepos: string[],
  hosts: Record<string, RemoteHost>,
  hostStates: Record<string, RemoteHostView["state"]>,
  state?: RepoBoardState,
  taskMissing = false,
): { kind: "local" | "remote"; disabled: boolean } | null {
  if (!configuredPinRepo(repoKey, knownRepos, hosts) || (taskMissing && state?.loaded && state.reachable && !state.stale)) return null;
  const remote = parseRemoteRepo(repoKey);
  return remote ? { kind: "remote", disabled: hostStates[remote.hostId] === "connecting" || hostStates[remote.hostId] === "reconnecting" } : { kind: "local", disabled: false };
}
