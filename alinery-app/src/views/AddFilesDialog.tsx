import "../onboarding.css";
import { ChevronRight, File, Folder } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog, InlineStatus, repoName } from "../shared";
import { addFirstFilesForRepo, type FirstFileRow, type FirstFiles, listFirstFilesForRepo } from "../sync/git";
import { formatBytes } from "./CanvasFiles";

const REASON = { private: "May hold passwords or keys", large: "Large", repository: "Has its own Git history, so it can't be added" };
const flip = (paths: ReadonlySet<string>, path: string): ReadonlySet<string> => {
  const next = new Set(paths);
  if (!next.delete(path)) next.add(path);
  return next;
};
const count = (files: number) => `${files.toLocaleString("en-US")} ${files === 1 ? "file" : "files"}`;

/** Offer to add the files a folder already had to the project's Git history. What may be private or is very large starts unticked. */
export function AddFilesDialog({ repo, found, onDone }: { repo: string; found: FirstFiles; onDone: (added: boolean) => void }) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(found.rows.filter((row) => !row.reason).map((row) => row.path)));
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  // It lost focus when it was turned off to add.
  useEffect(() => {
    if (error) addButton.current?.focus();
  }, [error]);
  const title = found.unlisted ? `Tasks can't see the files in ${repoName(repo)} yet` : `Add your files to ${repoName(repo)}?`;
  const picked = found.rows.filter((row) => chosen.has(row.path));
  const files = picked.reduce((sum, row) => sum + row.files, 0);
  const bytes = picked.reduce((sum, row) => sum + row.bytes, 0);

  const add = async () => {
    setAdding(true);
    setError("");
    const rows = picked.map((row) => row.path);
    try {
      await addFirstFilesForRepo(repo, rows).catch(async (e) => {
        // They can be in even so: the answer was lost on the way, or another window added them. Asked again, the daemon says which.
        const left = await listFirstFilesForRepo(repo).catch(() => null);
        if (!left || left.unlisted || left.rows.length) throw e;
        await addFirstFilesForRepo(repo, rows);
      });
      onDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setAdding(false);
    }
  };

  const list = (label: string, rows: FirstFileRow[]) =>
    rows.length > 0 && (
      <fieldset disabled={adding}>
        <legend>{label}</legend>
        {rows.map((row) => {
          const Icon = row.path.endsWith("/") ? Folder : File;
          const name = row.path.replace(/\/$/, "");
          const size = formatBytes(row.bytes);
          const open = opened.has(row.path);
          return (
            <div key={row.path} className="add-files-row">
              <label>
                <input type="checkbox" checked={chosen.has(row.path)} disabled={row.reason === "repository"} onChange={() => setChosen(flip(chosen, row.path))} />
                <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                <span className="add-files-name" title={row.path}>
                  {name}
                </span>
                <span className="add-files-meta">{[row.reason && REASON[row.reason], !row.path.endsWith("/") && size].filter(Boolean).join(", ")}</span>
              </label>
              {row.inside.length > 0 && (
                <button
                  type="button"
                  className="add-files-open"
                  aria-expanded={open}
                  aria-label={`${count(row.files)}, ${size} in ${name}`}
                  onClick={() => setOpened(flip(opened, row.path))}
                >
                  {count(row.files)}, {size}
                  <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              )}
              {open && (
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a long list has to scroll from the keyboard
                <pre tabIndex={0} aria-label={`Files in ${name}`}>
                  {row.inside.join("\n")}
                </pre>
              )}
            </div>
          );
        })}
      </fieldset>
    );

  return (
    <Dialog className="add-files-dialog" ariaLabel={title} onClose={() => onDone(false)} dismissOnBackdrop={false} dismissOnEscape={!adding}>
      <div className="mh">
        <span className="mt">{title}</span>
      </div>
      <div className="mb">
        {found.unlisted ? (
          <p>
            Alinery could not list the files in this folder. There may be too many, or they took too long to read. Tasks only see files that are in the project's Git history, so
            add the ones they need with Git yourself.
          </p>
        ) : (
          <>
            <p>
              Tasks only see files that are in the project's Git history, and the ones in this folder are not in it yet. Adding them saves a first version there. Your files stay as
              they are, and nothing is uploaded.
            </p>
            <p>Alinery only goes by file names. Open a folder to see what is in it, and look for anything private.</p>
            {/* First: under a long list nobody would see what was left out, or why. */}
            {list(
              "Left out unless you tick them",
              found.rows.filter((row) => row.reason),
            )}
            {list(
              "To add",
              found.rows.filter((row) => !row.reason),
            )}
            {found.packages.length > 0 && <p className="dsc">Folders that tools fill ({found.packages.join(", ")}) stay out.</p>}
            {found.unreadable && <p className="dsc">Some files have names Alinery can't read. They are not in this list and stay out.</p>}
          </>
        )}
      </div>
      {error && (
        <div className="add-files-error">
          <InlineStatus tone="error" detail={error}>
            Couldn't add the files.
          </InlineStatus>
        </div>
      )}
      <div className="mfoot">
        {found.unlisted ? (
          <button type="button" className="btn small" data-autofocus onClick={() => onDone(false)}>
            Continue
          </button>
        ) : (
          <>
            <button ref={addButton} type="button" className="btn small" disabled={adding || files === 0} onClick={() => void add()}>
              {adding ? `Adding ${count(files)}…` : files ? `Add ${count(files)} (${formatBytes(bytes)})` : "Add files"}
            </button>
            <button type="button" className="btn ghost small" data-autofocus disabled={adding} onClick={() => onDone(false)}>
              Not now
            </button>
          </>
        )}
      </div>
    </Dialog>
  );
}
