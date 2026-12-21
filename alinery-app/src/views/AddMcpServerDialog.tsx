import { Code, ConnectError } from "@connectrpc/connect";
import { ChevronDown } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmDanger } from "../confirm";
import { machineOf, repoDisplayPath } from "../remoteRepo";
import { Checkbox, Dialog, InlineStatus } from "../shared";
import { readCustomizations, testMcpConnection } from "../sync/agent";
import type { McpProbeResult, McpServerDefinition } from "../types";
import { initialMcpDraft, isMcpDraftDirty, type KeyValueRow, type McpDraft, mcpConnectionFingerprint, toMcpServerDefinition, validateMcpDraft, validMcpDraft } from "./mcpDraft";

type Availability = { names: Set<string> } | { unavailable: true };
type Props = { repositories: string[]; initialRepository?: string; onCommit(definition: McpServerDefinition, repo: string): Promise<void>; onClose(): void };

function saveFailure(cause: unknown): string {
  const error = ConnectError.from(cause);
  if ([Code.Unavailable, Code.Unknown, Code.DeadlineExceeded, Code.Canceled].includes(error.code)) {
    return "Confirmation was not received. The entry may already exist. Refresh the destination before retrying; your draft is unchanged.";
  }
  switch (error.code) {
    case Code.AlreadyExists:
      return "An MCP server with this name already exists on this destination. Choose another name and retry.";
    case Code.InvalidArgument:
      return "The MCP definition was refused. Check the name and required fields, then retry.";
    case Code.FailedPrecondition:
      return "The destination configuration is unsafe or read-only. Resolve it manually, refresh, and retry.";
    case Code.Aborted:
      return "The destination configuration changed or is busy. Refresh and retry; your draft is unchanged.";
    case Code.NotFound:
      return "The destination could not find the requested MCP configuration. Refresh and retry.";
    default:
      return "The MCP server could not be added. No configuration change was made; your draft is unchanged.";
  }
}

export function AddMcpServerDialog({ repositories, initialRepository, onCommit, onClose }: Props) {
  const initialRepo = initialRepository && repositories.includes(initialRepository) ? initialRepository : (repositories[0] ?? "");
  const [draft, setDraft] = useState<McpDraft>(() => initialMcpDraft(initialRepo));
  const [availability, setAvailability] = useState<Record<string, Availability>>({});
  const [retry, setRetry] = useState(0);
  const [probe, setProbe] = useState<McpProbeResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [shownValues, setShownValues] = useState<Set<number>>(new Set());
  const [nextRow, setNextRow] = useState(1);
  const generation = useRef(0);
  const availabilityGeneration = useRef(0);
  const closed = useRef(false);
  const confirming = useRef(false);
  const testSection = useRef<HTMLDivElement>(null);
  const probeController = useRef<AbortController | null>(null);
  // The pristine destination baseline advances only on automatic fallback, never on a user edit.
  const baselineRepo = useRef(initialRepo);
  const userEdited = useRef(false);
  const fingerprint = mcpConnectionFingerprint(draft);
  const testedFingerprint = useRef("");
  const names = useMemo(() => {
    const selected = availability[draft.repository];
    return selected && "names" in selected ? selected.names : new Set<string>();
  }, [availability, draft.repository]);
  const errors = validateMcpDraft(draft, names, true);
  const testErrors = validateMcpDraft(draft, names, false);
  const available = !!availability[draft.repository] && "names" in (availability[draft.repository] as Availability);
  const anyAvailable = Object.values(availability).some((entry) => "names" in entry);

  useEffect(() => {
    const current = retry;
    availabilityGeneration.current = current;
    let alive = true;
    void Promise.all(
      repositories.map(async (repo) => {
        try {
          const reply = await readCustomizations(repo);
          const found = new Set(["alinery", ...reply.items.filter((item) => item.kind === "MCP server").map((item) => item.name)]);
          if (alive && availabilityGeneration.current === current) setAvailability((old) => ({ ...old, [repo]: { names: found } }));
        } catch {
          if (alive && availabilityGeneration.current === current) setAvailability((old) => ({ ...old, [repo]: { unavailable: true } }));
        }
      }),
    );
    return () => {
      alive = false;
    };
  }, [repositories, retry]);
  useEffect(() => {
    if (Object.keys(availability).length !== repositories.length || available) return;
    const fallback = [initialRepo, ...repositories].find((repo) => availability[repo] && "names" in availability[repo]);
    if (fallback && fallback !== draft.repository) {
      // Automatic fallback to a reachable destination is not a user edit: advance the pristine
      // destination baseline with it so an untouched draft still closes without a discard prompt.
      if (!userEdited.current) baselineRepo.current = fallback;
      setDraft((old) => ({ ...old, repository: fallback }));
    }
  }, [availability, available, draft.repository, initialRepo, repositories]);
  useEffect(
    () => () => {
      closed.current = true;
      generation.current++;
      probeController.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (testedFingerprint.current === fingerprint) return;
    testedFingerprint.current = "";
    setProbe(null);
    generation.current++;
    probeController.current?.abort();
    setTesting(false);
  }, [fingerprint]);
  // The result lands under the button, which is often the last thing in view.
  useEffect(() => {
    if (probe) testSection.current?.scrollIntoView?.({ block: "nearest" });
  }, [probe]);

  const change = <K extends keyof McpDraft>(key: K, value: McpDraft[K]) => {
    userEdited.current = true;
    if (key === "name" || key === "command" || key === "url") setTouched((old) => (old.has(key) ? old : new Set([...old, key])));
    setDraft((old) => ({ ...old, [key]: value }));
    setSaveError("");
  };
  const touch = (key: "name" | "command" | "url") => setTouched((old) => (old.has(key) ? old : new Set([...old, key])));
  const showFieldError = (key: "name" | "command" | "url") => attempted || touched.has(key);
  const addRows = (key: "args" | "env" | "headers") => {
    const row = key === "args" ? { id: nextRow, value: "" } : { id: nextRow, key: "", value: "" };
    setNextRow((id) => id + 1);
    change(key, [...draft[key], row] as never);
  };
  const requestClose = useCallback(async () => {
    if (saving || confirming.current) return;
    probeController.current?.abort();
    generation.current++;
    setTesting(false);
    if (!isMcpDraftDirty(draft, baselineRepo.current)) {
      onClose();
      return;
    }
    confirming.current = true;
    const accepted = await confirmDanger("Discard MCP server draft?", "This discards every field and test result. No MCP configuration is written.", "Discard draft");
    confirming.current = false;
    if (accepted && !closed.current) onClose();
  }, [draft, onClose, saving]);
  const runTest = async () => {
    setAttempted(true);
    if (!validMcpDraft(testErrors) || !available || testing || saving) return;
    const controller = new AbortController();
    probeController.current = controller;
    const current = ++generation.current;
    const currentFingerprint = fingerprint;
    testedFingerprint.current = currentFingerprint;
    setTesting(true);
    setProbe(null);
    try {
      const result = await testMcpConnection(toMcpServerDefinition(draft), draft.repository, controller.signal);
      if (!closed.current && generation.current === current && testedFingerprint.current === currentFingerprint) setProbe(result);
    } catch {
      if (!closed.current && generation.current === current && !controller.signal.aborted)
        setProbe({ kind: "failed", failure: "connection", message: "The daemon did not return a probe result. Check the selected destination and retry." });
    } finally {
      if (!closed.current && generation.current === current) setTesting(false);
      if (probeController.current === controller) probeController.current = null;
    }
  };
  const save = async () => {
    setAttempted(true);
    if (!validMcpDraft(errors) || !available || testing || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      await onCommit(toMcpServerDefinition(draft), draft.repository);
    } catch (cause) {
      if (closed.current) return;
      setSaveError(saveFailure(cause));
      setSaving(false);
    }
  };
  const busy = testing || saving;
  const probeToolRows = useMemo(() => {
    const counts = new Map<string, number>();
    return (probe?.kind === "connected" ? probe.tools : []).map((name) => {
      const occurrence = counts.get(name) ?? 0;
      counts.set(name, occurrence + 1);
      return { key: `${name}:${occurrence}`, name };
    });
  }, [probe]);
  const groups = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const repo of repositories) {
      const machine = machineOf(repo);
      out.set(machine, [...(out.get(machine) ?? []), repo]);
    }
    return [...out.entries()];
  }, [repositories]);

  return (
    <Dialog onClose={() => void requestClose()} dismissOnEscape={!saving} dismissOnBackdrop={!saving} ariaLabel="Add MCP server" className="add-mcp-dialog">
      <div className="mh">
        <span className="mt">Add MCP server</span>
      </div>
      <div className="mb">
        <p className="dsc">Add a stdio or streamable HTTP server to the selected installation’s shared user mcp.json. Added means saved, not connected.</p>
        <div className="chat-dialog-field">
          <label htmlFor="mcp-destination">Destination repository</label>
          <div className="mcp-destination">
            <span className="field-select">
              <select id="mcp-destination" value={draft.repository} disabled={busy} onChange={(event) => change("repository", event.target.value)}>
                {groups.map(([machine, repos]) => (
                  <optgroup key={machine || "local"} label={machine || "This computer"}>
                    {repos.map((repo) => (
                      <option key={repo} value={repo} disabled={!!availability[repo] && "unavailable" in availability[repo]}>
                        {repoDisplayPath(repo)}
                        {availability[repo] && "unavailable" in availability[repo] ? " (unavailable)" : ""}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setRetry((value) => value + 1)}>
              Retry
            </button>
          </div>
          {!anyAvailable && Object.keys(availability).length === repositories.length && (
            <p role="alert" className="field-error">
              No destination daemon is available. Retry, or Cancel to return to manual configuration.
            </p>
          )}
          <p className="dsc">
            The daemon on {machineOf(draft.repository) || "this computer"} writes the installation’s shared primary user mcp.json. Sibling user .mcp.json entries and duplicate
            conflicts remain read-only. Repository selection supplies identity and the stdio working-directory base: empty uses the selected repository and a relative path resolves
            beneath it. Remote commands and HTTP connections run on the remote host.
          </p>
        </div>
        <fieldset disabled={busy}>
          <div className="mcp-name-row">
            <div className="chat-dialog-field">
              <label htmlFor="mcp-name">Name</label>
              <input
                id="mcp-name"
                data-autofocus=""
                className="field-input"
                autoComplete="off"
                value={draft.name}
                aria-invalid={!!(showFieldError("name") && errors.name)}
                aria-describedby={showFieldError("name") && errors.name ? "mcp-name-error" : undefined}
                onBlur={() => touch("name")}
                onChange={(event) => change("name", event.target.value)}
              />
              {showFieldError("name") && errors.name && (
                <p id="mcp-name-error" role="alert" className="field-error">
                  {errors.name}
                </p>
              )}
            </div>
            <div className="chat-dialog-field">
              <label htmlFor="mcp-transport">Transport</label>
              <span className="field-select">
                <select id="mcp-transport" value={draft.transport} onChange={(event) => change("transport", event.target.value as McpDraft["transport"])}>
                  <option value="stdio">stdio</option>
                  <option value="http">Streamable HTTP</option>
                </select>
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
              </span>
            </div>
          </div>
          <div className="mcp-enabled">
            <Checkbox checked={draft.enabled} disabled={busy} onChange={(enabled) => change("enabled", enabled)} label="Enabled" />
            <p className="dsc">
              Saving an enabled definition and refreshing may launch the command or connect to the endpoint on the selected host and register its tools. Added still does not mean
              Connected.
            </p>
          </div>
          {draft.transport === "stdio" ? (
            <>
              <div className="chat-dialog-field">
                <label htmlFor="mcp-command">Command</label>
                <input
                  id="mcp-command"
                  className="field-input"
                  autoComplete="off"
                  value={draft.command}
                  aria-invalid={!!(showFieldError("command") && errors.command)}
                  aria-describedby={showFieldError("command") && errors.command ? "mcp-command-error" : undefined}
                  onBlur={() => touch("command")}
                  onChange={(event) => change("command", event.target.value)}
                />
                {showFieldError("command") && errors.command && (
                  <p id="mcp-command-error" role="alert" className="field-error">
                    {errors.command}
                  </p>
                )}
              </div>
              <div className="chat-dialog-field">
                <h5>Arguments</h5>
                {draft.args.map((row, index) => (
                  <div className="mcp-argument" key={row.id}>
                    <label className="sr-only" htmlFor={`mcp-arg-${row.id}`}>
                      Argument {index + 1}
                    </label>
                    <input
                      id={`mcp-arg-${row.id}`}
                      className="field-input"
                      value={row.value}
                      autoComplete="off"
                      onChange={(event) =>
                        change(
                          "args",
                          draft.args.map((old) => (old.id === row.id ? { ...old, value: event.target.value } : old)),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="btn ghost"
                      aria-label={`Remove argument ${index + 1}`}
                      onClick={() =>
                        change(
                          "args",
                          draft.args.filter((old) => old.id !== row.id),
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button type="button" className="btn ghost small" onClick={() => addRows("args")}>
                  Add argument
                </button>
              </div>
              <div className="chat-dialog-field">
                <label htmlFor="mcp-cwd">Working directory</label>
                <input
                  id="mcp-cwd"
                  className="field-input"
                  autoComplete="off"
                  value={draft.cwd}
                  aria-describedby="mcp-cwd-help"
                  onChange={(event) => change("cwd", event.target.value)}
                />
                <p id="mcp-cwd-help" className="dsc">
                  Empty uses the selected repository. A relative path resolves beneath it.
                </p>
              </div>
              <MapRows
                title="Environment"
                rows={draft.env}
                errors={errors.env}
                shown={shownValues}
                setShown={setShownValues}
                onChange={(rows) => change("env", rows)}
                onAdd={() => addRows("env")}
              />
            </>
          ) : (
            <>
              <div className="chat-dialog-field">
                <label htmlFor="mcp-url">URL</label>
                <input
                  id="mcp-url"
                  className="field-input"
                  autoComplete="off"
                  value={draft.url}
                  aria-invalid={!!(showFieldError("url") && errors.url)}
                  aria-describedby={showFieldError("url") && errors.url ? "mcp-url-error" : undefined}
                  onBlur={() => touch("url")}
                  onChange={(event) => change("url", event.target.value)}
                />
                {showFieldError("url") && errors.url && (
                  <p id="mcp-url-error" role="alert" className="field-error">
                    {errors.url}
                  </p>
                )}
              </div>
              <MapRows
                title="Headers"
                rows={draft.headers}
                errors={errors.headers}
                shown={shownValues}
                setShown={setShownValues}
                onChange={(rows) => change("headers", rows)}
                onAdd={() => addRows("headers")}
              />
            </>
          )}
          <p className="dsc">Environment and header values are stored as plaintext in mcp.json. They are masked here, not encrypted.</p>
        </fieldset>
        <div ref={testSection} className="mcp-test">
          <p className="dsc">
            Testing launches the supplied stdio command on the selected host, or sends supplied HTTP headers to the endpoint there. It does not save or register tools.
          </p>
          <div className="mcp-test-actions">
            <button type="button" className="btn ghost" disabled={busy || !available || !validMcpDraft(testErrors)} onClick={() => void runTest()}>
              Test connection
            </button>
            {testing && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  generation.current++;
                  probeController.current?.abort();
                  setTesting(false);
                }}
              >
                Cancel test
              </button>
            )}
          </div>
          {probe?.kind === "connected" && (
            <>
              <InlineStatus tone="success">
                <strong>Connected</strong>.{" "}
                <span>
                  {probe.tools.length} tool{probe.tools.length === 1 ? "" : "s"} discovered.
                </span>
              </InlineStatus>
              <details className="mcp-probe-tools">
                <summary>Tool names ({probe.tools.length})</summary>
                <ul>
                  {probeToolRows.map((tool) => (
                    <li key={tool.key}>{tool.name}</li>
                  ))}
                </ul>
              </details>
            </>
          )}
          {probe?.kind === "failed" && (
            <InlineStatus tone="error">
              {probe.failure}: {probe.message}
            </InlineStatus>
          )}
        </div>
      </div>
      {saveError && (
        <div className="dialog-error">
          <InlineStatus tone="error">{saveError}</InlineStatus>
        </div>
      )}
      <div className="mfoot">
        <button type="button" className="btn ghost" disabled={saving} onClick={() => void requestClose()}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!available || !validMcpDraft(errors) || testing || saving} onClick={() => void save()}>
          {saving ? "Adding…" : "Add MCP"}
        </button>
      </div>
    </Dialog>
  );
}

function MapRows({
  title,
  rows,
  errors,
  shown,
  setShown,
  onChange,
  onAdd,
}: {
  title: string;
  rows: KeyValueRow[];
  errors?: Record<number, string>;
  shown: Set<number>;
  setShown: (value: Set<number>) => void;
  onChange(rows: KeyValueRow[]): void;
  onAdd(): void;
}) {
  return (
    <div className="chat-dialog-field">
      <h5>{title}</h5>
      {rows.length > 0 && (
        <div className="mcp-key-value-rows">
          <span aria-hidden="true">Key</span>
          <span aria-hidden="true">Value</span>
          {rows.map((row, index) => (
            <Fragment key={row.id}>
              <label className="sr-only" htmlFor={`mcp-${title}-key-${row.id}`}>
                {title} key {index + 1}
              </label>
              <input
                id={`mcp-${title}-key-${row.id}`}
                className="field-input"
                autoComplete="off"
                value={row.key}
                aria-invalid={!!errors?.[row.id]}
                aria-describedby={errors?.[row.id] ? `mcp-${title}-key-${row.id}-error` : undefined}
                onChange={(event) => onChange(rows.map((old) => (old.id === row.id ? { ...old, key: event.target.value } : old)))}
              />
              <label className="sr-only" htmlFor={`mcp-${title}-value-${row.id}`}>
                {title} value {index + 1}
              </label>
              <input
                id={`mcp-${title}-value-${row.id}`}
                className="field-input"
                autoComplete="off"
                type={shown.has(row.id) ? "text" : "password"}
                value={row.value}
                onChange={(event) => onChange(rows.map((old) => (old.id === row.id ? { ...old, value: event.target.value } : old)))}
              />
              <button
                type="button"
                className="btn ghost"
                aria-label={`${shown.has(row.id) ? "Hide" : "Show"} ${title.toLowerCase()} value ${index + 1}`}
                onClick={() => {
                  const next = new Set(shown);
                  if (next.has(row.id)) next.delete(row.id);
                  else next.add(row.id);
                  setShown(next);
                }}
              >
                {shown.has(row.id) ? "Hide" : "Show"}
              </button>
              <button
                type="button"
                className="btn ghost"
                aria-label={`Remove ${title.toLowerCase()} row ${index + 1}`}
                onClick={() => onChange(rows.filter((old) => old.id !== row.id))}
              >
                Remove
              </button>
              {errors?.[row.id] && (
                <p id={`mcp-${title}-key-${row.id}-error`} role="alert" className="field-error">
                  {errors[row.id]}
                </p>
              )}
            </Fragment>
          ))}
        </div>
      )}
      <button type="button" className="btn ghost small" onClick={onAdd}>
        Add {title.toLowerCase()}
      </button>
    </div>
  );
}
