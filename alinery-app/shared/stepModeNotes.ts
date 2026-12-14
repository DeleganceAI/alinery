// The queued note the Continue/Wait toggle sends a live session, and the words it carries. One
// home for the behaviour's product-authored text, the same arrangement as wrapUpNudge.ts.
//
// The two note wordings are locked — change them only on review (CON-20). They are the person's
// voice in an auto-sent message: "this is my yes" must stay exact, or it stops reading as the
// person's decision, and its self-cancelling reverse must stay exact so an earlier note cannot
// outlive a flip back to wait.
export const STEP_MODE_CONTINUE_NOTE =
  "I've set this step to continue automatically. Everything so far is understood — if you were about to ask me to approve or re-confirm anything that hasn't changed, this is my yes. Finish the work, write the assigned outputs, and report them ready. Only come back to me for a genuinely new blocking question — one you've just realized you need me to decide.";
export const STEP_MODE_WAIT_NOTE =
  "I'm back in the loop: I've set this step back to wait for me. Carry on with the work, but stop at the end of this step for my review. Any question is welcome again — if my earlier note asked you to hold anything back, ignore that.";

/** The journal entry kind of an input the toggle auto-sent. Its data carries the flip's direction and mutation id. */
export const STEP_MODE_NOTE_ENTRY = "alinery.step_mode_note";

/** The provenance label every surface shows beside such an input: the Queued line and the transcript row. */
export const STEP_MODE_NOTE_LABEL = "Sent when the Continue/Wait toggle was flipped";

export type StepModeNoteDirection = "continue" | "wait";