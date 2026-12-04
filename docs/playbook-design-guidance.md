# Playbook design guidance

A playbook gives a person control over the decisions that matter. Give each step one job, specify the evidence its next consumer needs, and make unresolved decisions visible. Choose automatic completion for work that can continue without a new judgment. Put consequential human decisions behind a completion gate.

Automatic steps can remind an idle agent to submit valid outputs, finish the work, or ask the person. The two-reminder allowance survives restarts. Once it is exhausted the step needs a nudge from the person. **Wait for me** leaves that decision with the person throughout. [Idle-reminder tests](../playbook-engine/test/rules.test.ts)

## Designing loops

Each pass needs its own evidence. If an analysis must be fresh for every draft, wire draft → analysis → decision → next draft. Making analysis a side branch can let a decision inherit analysis from an earlier draft. A fixed brief can remain outside the loop if it still applies to every pass. The parser cannot decide which evidence the author intended to reuse.

Give a continuation step two meaningful outcomes. When another pass will help, publish a fresh trigger with the remaining work and the evidence needed to continue. When the work is complete or needs direction, publish a stopping report or ask the person before completing. Repeating a pass solely to avoid pausing consumes capacity without resolving the decision. [Two-round loop, empty-discovery and failed-worker examples](../playbook-engine/test/literature-review.test.ts)

## Choosing outputs

Name outputs for their consumers. A search can publish a summary outside a paper selector when it finds nothing. A report inside the selector starts a reader for that report. A distinct disposition can start its own handler. Make that routing choice explicit. Reserve required exact outputs for files every successful outcome really needs. The engine can check files and their assignments. A reviewer decides whether the content addresses the task. [Publication, capacity and binding tests](../playbook-engine/test/rules.test.ts)

## Executable contracts

- The [document parser](../playbook-engine/src/playbook-md.ts) checks the authoring format, fields, selector grammar and prompt tokens. The [library conformance tests](../alinery-app/src-tauri/vinculum-daemon/src/domain/playbookConformance.test.ts) compare stored and parsed cases.
- The [scheduler](../playbook-engine/src/schedule.ts) binds inputs to accepted occurrences. The [acceptance code](../playbook-engine/src/accept.ts) checks required outputs and records actual publications. Logical roles let authors describe the work independently of generated physical filenames.
- [Review tests](../playbook-engine/test/review.test.ts) cover permissions, fresh review after feedback, resumed owners and endpoints. [Persistence tests](../playbook-engine/test/persistence.test.ts) cover durable receipts and snapshots of consumed and published bytes.
- [Daemon execution tests](../alinery-app/src-tauri/vinculum-daemon/src/domain/executions.test.ts) cover the host integration. [Task creation tests](../alinery-app/src-tauri/vinculum-daemon/src/domain/taskCreate.test.ts) exercise the retained task definition.
