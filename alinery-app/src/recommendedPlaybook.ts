import type { PlaybookRef } from "./types";

/**
 * The playbook a fresh install stars and starts on, and the feature workflow onboarding offers. The key is the daemon's
 * `DEFAULT_BUNDLED_PLAYBOOK`; its settings test keeps this line equal to it.
 */
export const RECOMMENDED_PLAYBOOK: PlaybookRef = { scope: "bundled", key: "dream-developer" };

/** Its name where no catalog is loaded to ask. */
export const RECOMMENDED_TITLE = "DreamDeveloper";
