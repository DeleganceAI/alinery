import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { parsePlaybookMd } from "playbook-engine/src/playbook-md.ts";
import { complete, FakeHarness } from "playbook-engine/test/fake-harness.ts";
import { byStep, openEngine, settle, taskDir, writeText } from "playbook-engine/test/helpers.ts";
import { BUNDLED_PLAYBOOKS } from "./bundledPlaybooks.ts";

const LENSES = ["working", "conformance", "merge-readiness", "attention"];

test("bundled DreamDeveloper runs discovery, two repair rounds with fresh reviews, then approval and commit", async () => {
  const source = BUNDLED_PLAYBOOKS.find(([key]) => key === "dream-developer")?.[1];
  expect(source).toBeDefined();
  const parsed = parsePlaybookMd(source!);
  expect(parsed.diagnostics).toEqual([]);
  const playbook = parsed.playbook!;
  expect(playbook.defaultHarness).toBe("vinculum");
  expect(playbook.steps.filter((s) => !s.autoAdvanceDefault).map((s) => s.key)).toEqual(["design", "plan", "verdict"]);
  expect(playbook.steps.filter((s) => s.isCodingStep).map((s) => s.key)).toEqual(["implement", "commit"]);

  const dir = taskDir();
  let round = 0;
  let verdicts = 0;
  const harness = new FakeHarness(async (launch, session) => {
    if (launch.step === "implement") {
      round++;
      writeText(launch.outputs["impl-report.md"], `Implementation round ${round}`);
      for (const lens of LENSES) writeText(launch.outputs["review-requests/*.md"].replace("*", lens), `Lens: ${lens}`);
    } else if (launch.step === "review") {
      const request = readFileSync(launch.inputs["review-requests/*.md"][0], "utf8");
      const report = readFileSync(launch.inputs["impl-report.md"][0], "utf8");
      expect(report).toBe(`Implementation round ${round}`);
      writeText(launch.outputs["review-results/result.md"], `${request}; ${report}`);
    } else if (launch.step === "verdict") {
      verdicts++;
      const reviews = launch.inputs["review-results/*.md"].map((path) => readFileSync(path, "utf8"));
      expect(reviews.sort()).toEqual(LENSES.map((lens) => `Lens: ${lens}; Implementation round ${verdicts}`).sort());
      writeText(launch.outputs["review-report.md"], `Review report ${verdicts}`);
      writeText(launch.outputs[verdicts < 3 ? "round.md" : "approval.md"], verdicts < 3 ? "Repair this round" : "Human approved");
    } else {
      for (const path of Object.values(launch.outputs)) writeText(path, `${launch.step} evidence`);
    }
    await complete(launch, session);
  });
  // A simulated human authorizes these fixture runs; production defaults above remain gated.
  const engine = openEngine(playbook, harness, dir, { autoApproveAll: () => true });
  try {
    const ticket = `${dir.root}/ticket.md`;
    writeText(ticket, "Build a feature");
    engine.seed([{ role: "ticket.md", path: ticket }]);
    await settle(engine);
    expect(harness.launches.slice(0, 4).map((l) => l.step).sort()).toEqual(["baseline", "constraints", "possibilities", "story"]);
    expect(byStep(engine, "implement")).toHaveLength(3);
    expect(byStep(engine, "review")).toHaveLength(12);
    expect(byStep(engine, "verdict")).toHaveLength(3);
    expect(byStep(engine, "commit")).toHaveLength(1);
    for (const step of ["story", "baseline", "possibilities", "constraints", "design", "architecture", "interfaces", "doc-impact", "plan"]) {
      expect(byStep(engine, step)).toHaveLength(1);
    }
    expect([...engine.state.executions.values()].every((e) => e.status === "done")).toBe(true);
    expect(engine.diagnose()).toEqual({ ambiguities: [], blocked: [] });
  } finally {
    rmSync(dir.root, { recursive: true, force: true });
  }
});
