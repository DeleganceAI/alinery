import { useEffect, useMemo, useState } from "react";
import { ArtifactMarkdown } from "../ArtifactMarkdown";
import { CodeView } from "../CodeView";
import { LoadingState } from "../shared";
import { FileNotShown, readDocumentText, taskFileRef } from "../sync/artifacts";
import { FileView, richPreview } from "./CanvasFiles";

/** A task's document, read only, drawn as its page draws it. A new `modified` reads it again and keeps the last text until then. */
export function ArtifactQuickView({
  repo,
  slug,
  name,
  modified,
  onDiagramZoomOpenChange,
}: {
  repo: string;
  slug: string;
  name: string;
  modified?: number | null;
  onDiagramZoomOpenChange: (open: boolean) => void;
}) {
  const [read, setRead] = useState<{ file: string; text?: string; error?: string }>({ file: "" });
  // Two tasks can both have a 1-plan.md.
  const file = JSON.stringify([repo, slug, name]);
  const ref = useMemo(() => (richPreview(name) ? taskFileRef(slug, name, { repo: false, direct: true }) : undefined), [slug, name]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `modified` is what makes it read again
  useEffect(() => {
    if (ref) return;
    let live = true;
    readDocumentText(repo, slug, name).then(
      (text) => live && setRead({ file, text }),
      (error) => live && setRead({ file, error: error instanceof FileNotShown ? error.message : `Couldn't read ${name}: ${String(error)}` }),
    );
    return () => {
      live = false;
    };
  }, [repo, slug, name, file, modified, ref]);
  if (ref) return <FileView key={`${file}${modified}`} repo={repo} ref={ref} name={name.slice(name.lastIndexOf("/") + 1)} />;
  if (read.file !== file) return <LoadingState label="Loading the document…" />;
  if (read.text === undefined) return <p role="alert">{read.error}</p>;
  if (!/\.(md|markdown)$/i.test(name)) return <CodeView path={name} text={read.text} />;
  return (
    <article className="md artifactmd">
      <ArtifactMarkdown text={read.text} repoPath={repo} taskSlug={slug} artifactPath={name} onDiagramZoomOpenChange={onDiagramZoomOpenChange} />
    </article>
  );
}
