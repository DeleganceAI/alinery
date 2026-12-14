import { describe, expect, it } from "vitest";
import { ROLLOUT_IMAGE_FIXTURES } from "../../shared/rolloutImageFixtures";
import { prepareChatAttachments } from "./prepareAttachments";

describe("rollout image fixtures", () => {
  it("has unique nonempty content and canonical supported extensions/MIME", () => {
    expect(ROLLOUT_IMAGE_FIXTURES.map((f) => [f.name.split(".").pop(), f.mimeType])).toEqual([
      ["png", "image/png"],
      ["jpg", "image/jpeg"],
      ["gif", "image/gif"],
      ["webp", "image/webp"],
    ]);
    expect(new Set(ROLLOUT_IMAGE_FIXTURES.map((f) => atob(f.base64))).size).toBe(4);
    for (const f of ROLLOUT_IMAGE_FIXTURES) expect(atob(f.base64).length).toBeGreaterThan(20);
  });

  it("maps in descriptor order using stored MIME, bytes and collision-resolved names", async () => {
    const names: string[] = ROLLOUT_IMAGE_FIXTURES.map((f, i) => (i === 0 ? "rollout-a-2.png" : f.name));
    const prepared = await prepareChatAttachments(
      {
        stat: async (path) => ({ name: path, bytes: 10 }),
        copy: async () => ({ copied: names, failures: [] }),
        writeBytes: async () => {
          throw new Error("unexpected paste");
        },
        readImage: async (name) => {
          const f = ROLLOUT_IMAGE_FIXTURES[names.indexOf(name)];
          return { mime_type: f.mimeType, data: f.base64 };
        },
        trailerDir: "/repo/.alinery/tasks/task/artifacts/attachments",
      },
      "Compare these rollout fixtures.",
      ROLLOUT_IMAGE_FIXTURES.map((f, i) => ({
        id: String(i),
        kind: "image",
        name: f.name,
        mimeType: "image/png",
        bytes: 10,
        sourcePath: f.name,
      })),
    );
    expect(prepared.message).toBe("Compare these rollout fixtures.");
    expect(prepared.images).toEqual(ROLLOUT_IMAGE_FIXTURES.map((f, i) => ({ type: "image", name: names[i], mimeType: f.mimeType, data: f.base64 })));
  });
});
