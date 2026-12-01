import type { ArtifactTreeNode } from "./types";

export type ArtifactPaneTab = "playbook" | "attachments" | "comments";

/** The comments on a file as the agent gets them: not sent yet (`<stem>.comments.md`) or sent (`<stem>.review-NNN.md`). */
const COMMENT_FILE = /\.(comments|review-\d+)\.md$/;

/** Each file is in one tab. The bookkeeping file of a sent review is in none. */
export function artifactPaneItems<T extends { name: string; attachment?: boolean }>(items: T[], tab: ArtifactPaneTab): T[] {
  if (tab === "attachments") return items.filter((item) => item.attachment);
  return items.filter((item) => !item.attachment && !item.name.endsWith(".review-pending.json") && COMMENT_FILE.test(item.name) === (tab === "comments"));
}

export function artifactPaneTreeNodes(nodes: ArtifactTreeNode[], tab: ArtifactPaneTab): ArtifactTreeNode[] {
  return nodes.flatMap((node) => {
    if (node.kind === "subtask_folder") {
      const children = artifactPaneTreeNodes(node.children, tab);
      if (children.length > 0) return [{ ...node, children }];
      return node.children.length === 0 && tab === "playbook" ? [node] : [];
    }
    const matches = node.kind === "attachment" ? tab === "attachments" : tab === "playbook";
    return matches ? [node] : [];
  });
}

export function commentCountByArtifact(comments: { artifact: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const comment of comments) counts[comment.artifact] = (counts[comment.artifact] ?? 0) + 1;
  return counts;
}
