# Alinery App Design

The Alinery review playbook reads this contract at the base revision. App behavior, session continuity and recoverability take precedence over visual changes. The website supplies the shared palette and brand identity. Use shadcn/ui for component anatomy, AI Elements for task and approval patterns, and Base UI where a shared control needs an accessible primitive. Use original assets and Alinery's own components and tokens.

## Brand

### Personality

Alinery is quiet, precise, capable, trustworthy, and deeply focused. It should feel like a native professional tool made by a team with strong taste: calm enough for all-day use, dense enough for experts, and clear enough that a new user can understand what is happening.

The intended quality bar is the restraint of Apple, the tool clarity of Codex, the warmth and readability of Claude, and the AI-specific craft of Beautiful UI. Alinery must still look original.

### Trust signals

- Local-first behavior is visible and understandable.
- Agent state and side effects are explicit.
- Destructive or externally visible actions require clear confirmation.
- Repository, task, session, model, worktree, and artifact provenance remain easy to inspect.
- The interface distinguishes observed state from inferred state.
- Errors explain what happened and give a concrete recovery action.
- The UI never implies that work was saved, sent, stopped, merged, or completed without evidence.

### Avoid

- The current TRON or cyberpunk aesthetic as the primary interface.
- Neon glows, scanlines, grids, HUD decoration, faux-terminal chrome, or sci-fi ornament.
- Generic AI gradients, purple-blue bloom, glassmorphism, floating blobs, or decorative particles.
- Excessive cards, pills, badges, borders, shadows, and rounded containers.
- Oversized marketing typography inside the product.
- Dense walls of monospaced or uppercase text.
- Cute assistant personas, mascots, gamification, or celebratory motion.

## Product priorities

The primary loop is reviewing plans, code and artifacts. A person can comment in place, accept the parent plan before starting child work, and inspect the parent context from a child task. Chat supports investigation and intervention. Tasks provides the first-run view. Configurable grid views are projections of those same tasks.

Put the current state or decision first, followed by the object name, its primary action and the evidence that gives it context. Secondary controls recede and destructive actions sit apart. Keep the repository, task, session and artifact identifiable across navigation, overlays and errors. A change in appearance must preserve these relationships.

## Visual language

### Color

Alinery uses the website's quiet black-space surfaces and warm white typography with a vibrant royal blue accent. `#315BFF` is the default user-selectable accent; the app derives a readable interaction color from it in each appearance. Light appearance is a warm-white inversion, not a mechanically reversed dark palette.

Semantic color roles and their per-theme values live in [theme.css](alinery-app/src/theme.css). A user-selected accent must remain recognizable and legible in both appearances. Reserve it for interactive state. Prefer neutral surfaces, one-device-pixel structural borders, and shadows only for actual elevation. Color reinforces a label or icon.

### Typography

Use Geist for controls and reading, Geist Mono for code and aligned identifiers, and Sora for page and section titles up to 20 px. Readable system fallbacks matter when a face is unavailable. Use sentence case and tabular numbers for aligned metrics. Long-form artifacts should occupy roughly 60–80 characters per line.

### Spacing and layout rhythm

- Base unit: `4px`.
- Preferred spacing steps: `4`, `8`, `12`, `16`, `24`, `32`.
- Dense control gaps: `6-8px`.
- Related content groups: `12-16px`.
- Major screen regions: `24-32px` when space permits.
- Default control height: `32px`; prominent controls may use `36px`.
- Table and list rows should generally remain between `32px` and `40px`, increasing only for meaningful secondary content.
- Use alignment, whitespace, and separators before adding another container.
- Preserve resizable panes and let primary work surfaces consume available space.
- Avoid card grids when a list, table, split view, or inspector better expresses the relationship.

### Shape, border, and elevation

Use the shared small, medium and large radii for controls, inputs/menus and dialogs respectively. Nested corners are concentric. Reserve pills for tags, filters, compact status and tokens. Selection uses a subtle background and a stronger border or indicator. Hover preserves position.

### Motion

- Routine transitions: `120-180ms`.
- Complex overlay transitions: no more than `220ms`.
- For CSS transitions, animate only `opacity`, `transform`, and, sparingly, `filter`.
- Use interruptible CSS transitions for interactive states.
- No bounce, spring overshoot, shimmer, perpetual pulse, ambient loops, or decorative animation.
- Thinking Orbs is the only repeating animation approved for visible indeterminate loading or AI activity. Do not introduce a second spinner or loader language.
- Do not animate keyboard-initiated navigation.
- Loading motion must be paired with a static label or progress state.
- Respect `prefers-reduced-motion` and preserve the same information without movement.
- Never use `transition: all`.

The onboarding demo is an exception to routine timing. Keep zoom constant, move only to explain the next step, and pause for manual inspection. Pausing preserves dwell time and progress. Show the incoming connection; reduced motion keeps the sequence readable without a moving camera. Finishing opens New Task with the chosen playbook and waits for the user to start. [Onboarding interaction tests](alinery-app/src/views/OnboardingFlow.test.tsx)

### Iconography and imagery

- Use `lucide-react` as Alinery's canonical interface icon library. Its restrained outline style and shadcn/ui alignment fit Alinery's quiet desktop direction.
- Use `16px` icons in dense controls and metadata, `18px` for ordinary inline actions, `20px` for primary toolbar actions, and `24px` only for prominent standalone use.
- Default icon stroke is `1.5px` beside regular text and `2px` beside semibold text or where additional definition is required.
- Icons inherit `currentColor`.
- Outline is the default. Communicate selection through the control's color, background, border, or indicator; fill a glyph only when that icon and semantic state clearly call for it.
- Do not mix icon families. If Lucide lacks a product-specific symbol, use a simple custom inline SVG that follows Lucide's `24 x 24` grid, stroke, caps, joins, and optical weight rather than adding another icon package.
- Existing generic SVGs may remain during migration only when they match this grammar. New generic interface icons use Lucide.
- Import named icons directly so unused icons remain tree-shakeable.
- Decorative icons beside visible text are hidden from assistive technology. Icon-only actions require an accessible name and a visible tooltip.
- Preserve the Alinery mark, but remove glow and decorative effects from ordinary product placement.
- Product UI does not use stock photography, generated illustrations, or decorative AI imagery.

## Components

Shared components own interaction states and Alinery tokens. Start with an existing control. Add a new primitive when it removes custom interaction or accessibility code. Use rows, documents and inspectors where those make the work easier to read. Use a graph when the relationships need one.

A region has one obvious primary action. Menus and dialogs support Escape, focus trapping and focus restoration. Default focus goes to the safe choice. Hover-only actions also appear on keyboard focus. Streaming content preserves reading position; long paths can be inspected in full. A model chooser preserves a complete custom identifier even when a catalog entry shares its prefix. [Confirmation tests](alinery-app/src/confirm.test.tsx) · [Model selection tests](alinery-app/src/ModelInput.test.tsx)

### Tasks and Sessions collections

Keep names primary and hierarchy visible while filtering or sorting. Filters act on the current repository and archive scope. A hidden row can still need attention. Preserve visible selection across refresh, and distinguish “no matches” from an empty repository. At 900 × 600, Tasks needs no horizontal scroll and Sessions fits eight complete two-line rows at default scale. Keep hidden fields and sort choices available at narrower widths. [Task list tests](alinery-app/src/views/TaskList.test.tsx) · [Session list tests](alinery-app/src/views/SessionsList.test.tsx)

## Accessibility

- Target WCAG 2.2 AA and usable macOS VoiceOver behavior.
- All workflows must be possible with keyboard only.
- Use native HTML semantics before ARIA.
- Visible focus is required on every interactive element and must remain clear in light and dark modes.
- Default focus treatment is a `2px` accent ring with enough offset to remain distinct from the component border.
- Focus order follows visual reading order.
- Status always includes text; color, icon, and motion are supplemental.
- Icon-only buttons require accessible names and visible tooltips.
- Forms pair labels, descriptions, validation, and recovery text with their controls.
- Error messages explain how to recover; do not rely on a red border alone.
- Contrast must be measured for every rendered foreground/background pair, including muted text and disabled controls.
- Reduced motion removes nonessential movement without removing state or sequence.
- Terminal and code surfaces retain readable selection, caret, and contrast behavior.
- Do not reduce hit targets below `24 x 24px`; aim for `32 x 32px` or larger for routine desktop controls.

## Responsive behavior

- Primary platform: macOS desktop through Tauri.
- Minimum supported window: `900 x 600`.
- Do not invent a mobile layout for the desktop app.
- At constrained widths, collapse secondary metadata before primary state or action.
- Split views may collapse into a single active pane with an explicit way back.
- Dialogs stay within the viewport and preserve access to actions.
- Long tables use truncation, horizontal scrolling, column prioritization, or an inspector rather than shrinking text below the type scale.
- Hover enhancements must not be required for keyboard or accessibility operation.

## Interaction states

### Loading

Use Thinking Orbs for a visible indeterminate wait. One orb per region is enough. Pair it with a static label and announce meaningful changes once. Match the animation to the work that replaces it. A warming session reads more quietly than a running one. Determinate progress needs measured completion and a skeleton needs predictable geometry. Reduced motion preserves status through a static representation. [Shared indicators](alinery-app/src/Indicators.tsx)

### Empty

Explain what belongs here, why it is empty when known, and one action the user can take.

### Error

Name the failure, preserve inspectable technical detail, and give a safe next action. Ownership conflicts may interrupt once. A dismissed confirmation stays dismissed through polling and repo switches; each additional owner needs an explicit click. [Conflict banner tests](alinery-app/src/DaemonConflictBanner.test.tsx)

### Success

Confirm what actually happened and keep its evidence available. Routine actions need brief feedback.

### Disabled and unavailable

Keep disabled controls legible and explain missing permission, dependencies or lifecycle prerequisites. An installation check cannot start an unattached agent session.

### Agent lifecycle

#### Session indicators

Visual weight reflects what a state asks of the user. Running or warming work may animate. Use a stable, labeled chip for states a person must clear. Waiting for input uses the accent. Waiting for approval and Needs review use a warning hand. Needs a nudge uses a warning pointer when work stops without finishing or asking and no reminder is coming. Failed uses a danger chip because recovery needs a person. The line under a rollout row explains why. Missing information gets a quiet unknown glyph. Completed or idle work gets a success dot; a stale or exited session gets a muted dot. Finished, unreviewed work can use a small warning dot with both a tooltip and an accessible name. Every state remains recognizable without color or motion. The session and task rollup share their vocabulary. [Status components](alinery-app/src/shared.tsx)

#### Queued panel

Show accepted input waiting for delivery above each writable composer. Its text, image names, and delivery marker stay still. Follow-ups read “after this turn” and steers read “interrupts the running turn”. Engine capacity is a separate meaning of the lifecycle label “Queued”. [Queued panel tests](alinery-app/src/QueuedPanel.test.tsx)

## Content voice

- Tone: calm, direct, exact, and respectful of technical users.
- Use sentence case.
- Lead buttons with verbs: “Create task”, “Start session”, “Open artifact”, “Stop session”.
- Name the object and consequence in destructive actions: “Archive task” rather than “Archive”; “Stop 3 sessions” rather than “Continue”.
- Prefer concrete system language over vague reassurance.
- Avoid “magic”, “smart”, “effortless”, “AI-powered”, “something went wrong”, and anthropomorphic filler.
- Do not call a task, session, artifact, push, PR, or approval complete unless the underlying state confirms it.
- Preserve exact commands, paths, identifiers, model names, error messages, and user-authored text.
- Empty states and errors should be actionable, not conversational.

## Implementation constraints

Adding a dependency requires a concrete component need. A second styling system complicates review and rollback. A future replacement must cover existing themes, native behavior and the staged migration. Measure actual cost before virtualizing a list; lazy-load secondary surfaces when their cost warrants it. Preserve unrelated settings when changing a model or appearance.

Native visual review requires a user-requested app launch. Compare a 900 × 600 window and a larger window, light and dark appearances, keyboard focus, VoiceOver and reduced motion. Inspect consequential, empty, error and loading states. Automated rendering tests cover only the behaviors they exercise.

## Open questions

- [ ] After the first representative screen is implemented, visually tune the proposed neutral and accent values against native screenshots while preserving their semantic roles.
- [ ] Decide whether Alinery should maintain a lightweight in-app component gallery for visual regression and design review after the shared components stabilize.

## Playbooks library

The Playbooks view is one list with a rail of views, a manifest of rows, and an inspector (`views/Playbooks.tsx`).

- The rail has three groups. Library slices by origin: All, Starred, Mine, Downloaded, Team, and Alinery. Signals (Updates, Not published, Edited with an update waiting, Withdrawn) appear only while a row is in that state. Community has Explore and Your listings.
- Each row names its origin, range, and status. Status comes from observed state (what is installed, what is published, what the community copy says); never fabricate popularity or trending metrics.
- The inspector shows the playbook's ring, lineage, and steps, and offers the one action its status calls for. Keep import, edit, copy, export, publish, unpublish, and download behind their existing confirmations.
- A playbook's detail view opens on the radial ring, with Graph and Source beside it. The graph's controls float on the canvas.
- The 900px desktop window must fit without horizontal scrolling.
