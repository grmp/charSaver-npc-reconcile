# Handoff

## Components

- `analysis.js` resolves scope, parses active entries and maps each property to its latest surviving witness.
- `decision.js` reverses a copy of the validated newest-first blocks for the oldest-first assessment timeline. The state now uses `candidateUid` and `timeline` in place of separate candidate, proposed removal and retained payloads. It also marks concluded score sets as final (`settled`).
- `workflow.js` owns scheduling, combined assessment, the incremental decision store shared by manual and automatic passes (persisted in extension settings), sequencing, recovery eligibility and chat locking.
- `host.js` adapts SillyTavern events, fresh World Info reads, literal command arguments and browser-local history.
- `review.js`, `index.js` and `style.css` provide settings, the modal task, automatic notifications and the review workflow.

## Reference checks

Reviewed grmp/charSaver and the matching local checkout at 03c2151, the NPC Tracker in the 3.2 Ensemble v2 preset and the existing Director Decision integration. charSaver awaits creation and updates inside MESSAGE_RECEIVED. Its internal queue is private. The host command schedules a debounced save. Recheck these assumptions on host or importer upgrades.

Read-only comparison with Villa Mirador found 98 entries, 11 profiles and 71 Kiki updates. Of those, 32 were disabled and 39 active. The parser identified 29 structural candidates and 10 necessary or protected entries. Candidate text was about 68.2% by raw character count. The earlier 69.6% reference uses a different measurement. Neither percentage is a token guarantee. No live assessment result was collected.

## Owner playtest

1. On a disposable copy, verify chat, avatar and manual scope. Check automatic detection after separate and appended imports. Confirm no narration is triggered.
2. Start a scan during an import. Check waiting, then keyboard, send, swipe and regeneration locks. Cancel and verify controls and draft text survive.
3. With a trusted bridge, inspect request count, threshold decisions, replacement rows and exact-subset reassessment. Confirm no checkboxes start selected.
4. Apply two eligible UIDs. Compare exports. Only the approved disable flags should differ. Check the history after reload, undo one batch and repeat the scan.
5. Edit a disabled entry manually and verify restoration skips it. Simulate a lost response on a test host and confirm uncertain items are never automatically restored.
6. Assess candidates, reload, and scan again: reused rows are marked and trigger no new paid requests. Change the selection and confirm the exact-set recheck still fires.

No deployment, publication, paid calls or production writes during development.
