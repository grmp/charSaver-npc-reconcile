# Handoff

## Components

- `parser.js` provides the lossless offset-preserving parser, ordered raw segments and structured issues; strict mode remains separate for summary output validation.
- `analysis.js` resolves scope, builds the evidence graph and maps complete-block properties to latest surviving witnesses with dependency-scoped protections.
- `decision.js` builds versioned assessment packets with raw timelines, issue metadata and completeness flags, reverses validated newest-first blocks for the oldest-first timeline, and marks concluded score sets as final (`settled`).
- `workflow.js` owns scheduling, combined assessment, evidence-hash cache marks, the incremental decision store shared by manual and automatic passes (persisted in extension settings), complete-selection preflight, sequencing, recovery eligibility and chat locking.
- `host.js` adapts SillyTavern events, fresh World Info reads, literal command arguments and browser-local history.
- `review.js`, `index.js` and `style.css` provide settings, the modal task, automatic notifications and the review workflow.
- `optimize.js` isolates single-summary evidence, binds validated results to the current tokenizer in memory and preflights the selected UIDs under the book lock. Each verified replacement has a separate journal record. Interrupted optimizations require explicit History resolution. Manual review checks character-state meaning and development, conditions, qualifiers, attribution and unresolved tensions, plus invented motives, unsupported generalizations, additions and new contradictions rather than complete source-text preservation. An explicit per-draft override can accept failed validation for generated and edited drafts, including structure changes; local format, identity, coverage, token, fingerprint and host checks remain mandatory, and structure overrides are identified in confirmation and History. Never use regular summary continuation for an optimization.
- `test/optimize.test.mjs` covers exact counts, selection, blocked drafts, partial completion, independent undo and the structured character/episode review protocol. The mocked dialog test also exercises Optimize.
- `summary.js` classifies summary evidence, validates standard `npc_update` content and coverage, and runs generation plus independent validation. Optimize uses a shared current-character-state contract and a two-phase structured review: source fields are classified as character, episode, mixed or uncertain before fidelity is checked. Missing, uncertain or inconsistent review responses block automatic approval without adding a model request and require an explicit manual override. Ambiguous duplicate-section survivor identity is blocked by default; uniform character consolidation or complete episode-group omission is accepted automatically, while other cases require the same explicit override.
- `profile-connection.js` adapts the selected SillyTavern Connection Profile without reading credentials or switching the global profile.
- `summary-workflow.js` owns activation templates, verified copy-on-write batches, failure-safe recovery and unresolved-batch write protection.
- `placement.js` validates complete new-entry placement (order, depth, position, conditional role/outlet) and plans and applies confirmed, idempotent update-entry migration with per-field verification.
- `test/summary.test.mjs` and `test/summary-ui.test.mjs` cover the summary core and full mocked UI lifecycle with synthetic data.
- `test/placement.test.mjs` and the migration section of `test/ui.test.mjs` cover target recognition, fail-closed preflight, disabled entries, idempotence and the confirmed UI write path.
- `test/evidence.test.mjs` covers lossless reconstruction, scoped dependencies, strict summary boundaries, cache invalidation and preflight-without-I/O cases with synthetic data.

## Reference checks

Reviewed grmp/charSaver and the matching local checkout at 03c2151, the NPC Tracker in the 3.2 Ensemble v2 preset and the existing Director Decision integration. charSaver awaits creation and updates inside MESSAGE_RECEIVED. Its internal queue is private. The host command schedules a debounced save. Recheck these assumptions on host or importer upgrades.

The Optimize adapter targets SillyTavern `public/scripts/tokenizers.js` at 72aa6b3e6c7c9c503829b7975a3e62d5c1507d70. It uses getFriendlyTokenizerName, getTextTokens and decodeTextTokens. These host calls can synchronously contact the host tokenizer service. Recheck encoding and decoding on host changes. Tests mock tokenization and model responses.

Read-only host review also covered SillyTavern `public/scripts/extensions/shared.js` and `public/scripts/world-info.js` at 72aa6b3e6c7c9c503829b7975a3e62d5c1507d70: `ConnectionManagerRequestService.sendRequest`, `createentry` and `setentryfield`. The extension dynamically imports the shared service and fails closed when it is unavailable. No live profile request or production lorebook write was performed.

Read-only comparison with Villa Mirador found 98 entries, 11 profiles and 71 Kiki updates. Of those, 32 were disabled and 39 active. The parser identified 29 structural candidates and 10 necessary or protected entries. Candidate text was about 68.2% by raw character count. The earlier 69.6% reference uses a different measurement. Neither percentage is a token guarantee. No live assessment result was collected.

## Owner playtest

1. On a disposable copy, verify chat, avatar and manual scope. Check automatic detection after separate and appended imports. Confirm no narration is triggered.
2. Start a scan during an import. Check waiting, then keyboard, send, swipe and regeneration locks. Cancel and verify controls and draft text survive.
3. With a trusted bridge, inspect request count, threshold decisions, replacement rows and exact-subset reassessment. Confirm no checkboxes start selected.
4. Apply two eligible UIDs. Compare exports. Only the approved disable flags should differ. Check the history after reload, undo one batch and repeat the scan.
5. Edit a disabled entry manually and verify restoration skips it. Simulate a lost response on a test host and confirm uncertain items are never automatically restored.
6. With a disposable book and an authorized test Connection Profile, create a summary. Inspect both requests, the diff and coverage. Compare exports: only the new UID, its approved fields and the confirmed source disable flags may differ.
7. Add a later synthetic update and update the summary. Verify that the previous summary is disabled only after the new active summary verifies, durable information survives and superseded state disappears. Undo the latest summary batch and check ordered restoration plus unresolved-batch write locking.
8. Simulate duplicate summaries, conflicting activation settings, late timestamps, malformed model output, a lost response and an external edit. Attempt to close during a delayed resolution refresh and to resolve from a second tab while the book lock is held. Acknowledge before cleaning duplicate entries and verify that chat remains locked until a fresh coherent scan. Confirm fail-closed behavior and that uncertain writes are never automatically recovered.
9. Assess candidates, reload, and scan again: reused rows are marked and trigger no new paid requests. Change the selection and confirm the exact-set recheck still fires. Edit only an ignored profile and confirm neither reassessment nor notification; after summary Apply, confirm an unchanged second NPC remains reused.

No deployment, publication, paid calls or production writes during development.
