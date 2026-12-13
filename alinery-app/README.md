# alinery-app

The Alinery desktop app: tasks run as playbooks, each in its own git worktree, with agent sessions that keep running after you quit. Runs on macOS and Linux. A repository can sit on this computer or on a Linux machine or Mac you reach over SSH.

## Using the app (quick start)

1. **Pick a repo** on the setup screen, on this computer or an SSH host. Alinery keeps everything under `<repo>/.alinery/`.
2. **Create a task** (`⌘N` or New task). It gets a slug, an optional description, a playbook, and its own worktree on a branch named after the slug.
3. **Open the task.** The header shows the current playbook step; artifacts and sessions open as tabs, the Files panel browses the worktree, and the Git tab shows its changes.
4. **Sessions** run on Vinculum, the agent built into Alinery's per-repository daemon. The daemon keeps a session running when you quit the app; reopening reattaches and replays its scrollback. A Terminal session is a plain shell in a real PTY.
5. **Artifacts** are the numbered markdown files each step writes. Read and comment on them in the task, or through the MCP tools.
6. **Settings** holds model providers and GitHub and Linear connections, SSH hosts, the repository's config, notifications, backups, and the MCP server. **Settings → Agents → Custom system prompt** sets one global prefix for chat and playbook agents on this computer and configured SSH hosts. Save explicitly to apply it on the next applicable turn; Save returns within a bounded wait while connected-host updates run, and a still-running or failed host refresh reports afterwards through the same host-failure notice in Settings, without undoing the local save. Offline hosts receive it on a later config sync. The prompt is sent to configured model providers and copied to configured SSH hosts, so it must not contain secrets or other information inappropriate for those recipients. Clear and save to disable it for future requests; that does not erase prompt contents already present in session records. Unsaved edits are confirmed before you leave Settings, but closing the window or quitting the app discards an unsaved custom prompt draft. The limit is 20,000 characters.

### Blocking sub-tasks

Each task can own one active direct child. **Start sub-task** creates or opens a parent-owned
manager session; the manager must ask before calling `alinery_create_subtask`. Alinery derives the
parent, base branch, and worktree from that manager ID, creates a proper child task with a
dedicated worktree based on the parent's explicit branch, and starts the first playbook step with
the repository's default model unless that step names its own. The parent shows the active child
in its Sessions panel. The child links back through its header and lists only its own sessions.
The parent remains usable for ordinary sessions, but cannot start another direct child until the
active child finishes.

Every child session prompt identifies its immediate parent ticket and artifact directory. The
parent's artifact tree exposes the active child's files through a live logical
`subtasks/<child>/` folder. After `alinery_inspect_subtask_finish`, the manager must choose
`artifacts_only`, `integrated_code`, or `archive_without_code` explicitly when it calls
`alinery_finalize_subtask`. A successful finalization atomically replaces the live view with a
snapshot, archives the child, and clears the parent pointer. The child remains in the parent's
Sessions panel as **FINISHED** for artifact-only or archive-without-code work, or **MERGED** for
integrated code. Nested children remain in the snapshot.

**Kill sub-task** stops the active child lineage and archives it as **KILLED** without deleting its
task records, sessions, artifacts, worktrees, branches, or manager transcript. The historical row
still opens the archived child and its manager when present. **Discard setup** remains the
hard-delete path for a manager that never created a child.

The three lifecycle tools are filesystem and git control calls. Child creation also starts exactly
the new child's initial playbook session. Finish inspection only observes existing session IDs as
advisory warnings; it does not attach to, write to, or stop those sessions.

### Step completion

Completion is explicit. The step's prompt tells the agent to save its assigned artifacts and then
call `alinery_phase_complete`, and to go on only when Alinery reports that it accepted them. A
rejection names the invalid artifact or the stale session ownership, so the agent can fix it and
call again. The playbook engine records the accepted outputs once and starts the next eligible step
once. An artifact's presence, age, or stability never implies completion.
`docs/playbook-design-guidance.md` has the full rules.

## Running the app

```bash
cd alinery-app
npm install
npm run tauri dev          # dev mode
# or
npm run tauri build        # production bundle
```

`npm run tauri dev` launches **Alinery Dev** with identifier `ai.delegance.alinery.dev` and app
config under `~/Library/Application Support/ai.delegance.alinery.dev/`. `build` and every other
non-`dev` Tauri command use **Alinery**, `ai.delegance.alinery`, and the production config path.
Each source checkout or worktree gets its own development config under
`ai.delegance.alinery.dev/instances/<source-root-hash>/`. A repository's `.alinery/` data is the
same whichever app opens it, so use disposable repositories for live testing.

The built app lives in `src-tauri/target/release/bundle/`.

### Connections

GitHub signs in through the browser. Linear uses OAuth PKCE with the Delegance Alinery OAuth app,
whose callback is `http://127.0.0.1:43119/oauth/linear/callback`. Set `ALINERY_LINEAR_CLIENT_ID`
only if you use a different Linear app.

## Alinery machine MCP

Setup, the host config, the Runtime panel's token and HTTP options, and the playbook tools are in the root [`README.md`](../README.md#mcp-server). The machine MCP is the daemon binary run with `--mcp` (`src-tauri/vinculum-daemon/src/mcpServer/`), one per user and computer, and `AGENTS.md` describes how it works. In a bundle, `alinery-vinculum-daemon` sits next to the Alinery executable; in dev it is under `src-tauri/target/debug/` (or `release`).

## Custom MCP servers for Vinculum

Open **Settings → MCP server** for the server list, **Add MCP** and **Manage custom servers**. Add selects a repository/installation explicitly. That daemon writes the shared host user `mcp.json` in its Vinculum agent directory, including when the repository and command/HTTP connection are remote.

Stdio entries accept a command, ordered arguments, optional working directory and environment. HTTP entries accept a URL and headers. Enabled starts on. An empty working directory uses the selected repository and a relative one resolves beneath it. Values are stored as plaintext and masked by default in the form. **Test connection** optionally launches or connects once on that host, lists tools without saving or registering them, and can be cancelled. Saving an enabled definition and the subsequent ordinary inventory/status refresh may also launch its command or connect to its endpoint on that host and register its tools. A successful Add reports **Added**, not Connected; the ordinary refresh owns live reconciliation.

Only the primary `mcp.json` is writable in this workflow. `.mcp.json` entries, duplicate-name conflicts, unknown sources and the built-in `alinery` server are read-only here. Remove asks for confirmation and deletes only the selected primary custom entry. There is no in-place editor: remove and re-add to change an entry. A failed mutation or unconfirmed delivery keeps the draft and gives recovery guidance; a committed mutation with failed refresh is reported separately. Custom MCP tools belong to their configured servers and are not calls to Alinery's daemon.
