import { describe, expect, it } from "vitest";
import { STEP_MODE_CONTINUE_NOTE, STEP_MODE_NOTE_ENTRY, STEP_MODE_NOTE_LABEL, STEP_MODE_WAIT_NOTE } from "./stepModeNotes";

describe("step mode notes", () => {
  it("carries the locked continue wording word for word", () => {
    expect(STEP_MODE_CONTINUE_NOTE).toBe(
      "I've set this step to continue automatically. Everything so far is understood — if you were about to ask me to approve or re-confirm anything that hasn't changed, this is my yes. Finish the work, write the assigned outputs, and report them ready. Only come back to me for a genuinely new blocking question — one you've just realized you need me to decide.",
    );
  });

  it("carries the locked reverse wording word for word", () => {
    expect(STEP_MODE_WAIT_NOTE).toBe(
      "I'm back in the loop: I've set this step back to wait for me. Carry on with the work, but stop at the end of this step for my review. Any question is welcome again — if my earlier note asked you to hold anything back, ignore that.",
    );
  });

  it("names the journal entry kind and the provenance label", () => {
    expect(STEP_MODE_NOTE_ENTRY).toBe("alinery.step_mode_note");
    expect(STEP_MODE_NOTE_LABEL).toBe("Sent when the Continue/Wait toggle was flipped");
  });
});