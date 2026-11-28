import { describe, expect, it } from "vitest";
import { deriveModelRows, favoriteAlive, favoriteElsewhere, modelMatches } from "./modelFavorites";

describe("modelMatches", () => {
  it("matches every whitespace-separated token in any order", () => {
    expect(modelMatches("claude-sonnet-4-5", "sonnet 4")).toBe(true);
    expect(modelMatches("claude-sonnet-4-5", "4 sonnet")).toBe(true);
    expect(modelMatches("claude-sonnet-4-5", "sonnet opus")).toBe(false);
  });

  it("is case-insensitive and treats empty or whitespace-only queries as match-all", () => {
    expect(modelMatches("Claude-Opus", "opus")).toBe(true);
    expect(modelMatches("anything", "")).toBe(true);
    expect(modelMatches("anything", "   ")).toBe(true);
  });
});

describe("deriveModelRows", () => {
  it("filters first, then stably promotes matching favorites", () => {
    expect(deriveModelRows(["claude-opus", "claude-sonnet", "anthropic-sonnet", "claude-haiku"], ["anthropic-sonnet"], "sonnet")).toEqual([
      { model: "anthropic-sonnet", favorite: true },
      { model: "claude-sonnet", favorite: false },
    ]);
  });

  it("uses the same stable partition for empty and whitespace-only queries", () => {
    const expected = [
      { model: "sonnet", favorite: true },
      { model: "opus", favorite: false },
      { model: "haiku", favorite: false },
    ];

    expect(deriveModelRows(["opus", "sonnet", "haiku"], ["sonnet"], "")).toEqual(expected);
    expect(deriveModelRows(["opus", "sonnet", "haiku"], ["sonnet"], "   ")).toEqual(expected);
  });

  it("uses exact case-sensitive favorite membership", () => {
    expect(deriveModelRows(["Opus", "opus"], ["opus"], "")).toEqual([
      { model: "opus", favorite: true },
      { model: "Opus", favorite: false },
    ]);
  });

  it("preserves duplicate discovered rows and applies shared membership", () => {
    expect(deriveModelRows(["sonnet", "opus", "sonnet"], ["sonnet"], "")).toEqual([
      { model: "sonnet", favorite: true },
      { model: "sonnet", favorite: true },
      { model: "opus", favorite: false },
    ]);
  });

  it("does not synthesize rows for favorites missing from discovery", () => {
    expect(deriveModelRows(["opus"], ["missing"], "")).toEqual([{ model: "opus", favorite: false }]);
    expect(deriveModelRows([], ["missing"], "")).toEqual([]);
  });
});

describe("favoriteAlive", () => {
  const catalog = {
    providers: [{ id: "xai" }],
    custom: [{ id: "ph-infra" }],
    models: [
      { provider: "alinery", id: "Qwen3.6" },
      { provider: "xai", id: "grok-4.6" },
    ],
  };

  it("keeps favorites of providers the catalog still lists, and of the hosted provider", () => {
    expect(favoriteAlive("xai/grok-4.6", catalog)).toBe(true);
    expect(favoriteAlive("ph-infra/GLM-5.3", catalog)).toBe(true);
    expect(favoriteAlive("alinery/Qwen3.6", catalog)).toBe(true);
  });

  it("drops favorites whose provider is gone, but keeps a signed-out provider's", () => {
    expect(favoriteAlive("phdeepinfra/DeepSeek-V4.1-Flash-1017", catalog)).toBe(false);
    expect(favoriteAlive("phinfra/zai-org/GLM-5.3", catalog)).toBe(false);
    // Signed out: xai has no models in the list, but the provider row remains.
    expect(favoriteAlive("xai/grok-4.6", { providers: [{ id: "xai" }], custom: [], models: [] })).toBe(true);
  });

  it("keeps everything when the catalog did not answer, and malformed favorites", () => {
    expect(favoriteAlive("gone/model", null)).toBe(true);
    expect(favoriteAlive("bare", catalog)).toBe(true);
    expect(favoriteAlive("", catalog)).toBe(true);
  });
});

describe("favoriteElsewhere", () => {
  const signedIn = {
    providers: [
      { id: "xai", authenticated: true },
      { id: "openai", authenticated: false },
    ],
    custom: [{ id: "ph-infra" }],
    models: [
      { provider: "xai", id: "grok-4.6" },
      { provider: "ph-infra", id: "GLM-5.3" },
    ],
  };

  it("runs a star the daemon offers", () => {
    expect(favoriteElsewhere("xai/grok-4.6", signedIn)).toBe(null);
    expect(favoriteElsewhere("ph-infra/GLM-5.3", signedIn)).toBe(null);
  });

  it("says not-offered, not signed-out, when the daemon runs the provider but lacks the model id", () => {
    expect(favoriteElsewhere("xai/grok-5", signedIn)).toBe("not-offered");
    expect(favoriteElsewhere("ph-infra/GLM-6", signedIn)).toBe("not-offered");
  });

  it("says signed-out only when the daemon cannot run the provider at all", () => {
    expect(favoriteElsewhere("openai/gpt-6.1-sol", signedIn)).toBe("signed-out");
    expect(favoriteElsewhere("phdeepinfra/DeepSeek-V4.1-Flash-1017", signedIn)).toBe("signed-out");
  });

  it("never blocks a pick when the catalog did not answer", () => {
    expect(favoriteElsewhere("openai/gpt-6.1-sol", null)).toBe(null);
  });
});
