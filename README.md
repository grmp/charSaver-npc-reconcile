# NPC Reconcile 1.5.0

A standalone, build-free SillyTavern extension for reviewing obsolete relationship updates. It never creates NPCs, rewrites text, deletes entries or automatically changes activation.

## Installation

Copy the entire **npc-reconcile** folder into `public/scripts/extensions/third-party/` in SillyTavern. Keep the module files beside `index.js`. Reload SillyTavern and open **Extensions → NPC Reconcile**. Use localhost or HTTPS for Web Crypto and Web Locks. No package installation, Director, charSaver or preset changes are needed.

The integration targets the SillyTavern release APIs inspected during development and charSaver 1.2.0. Final in-game testing is pending. Start with a disposable copy of a lorebook. Keep a separate backup.

## Review

1. Check the displayed book and scope. Chat mode follows `characterSaverWorld`, then native `world_info`. Character mode uses the avatar key and falls back to a unique legacy card name. Manual selection overrides these for review only. Shared books affect every chat using them.
2. Choose **Scan now** to bypass thresholds. The task waits for generation and importer events to finish, locks chat controls and opens a modal. No story message is sent. **Close / cancel** or Escape ends review. A dispatched field operation must finish verification before the lock can be released.
3. Use the count tiles to filter **Eligible** (mint, selectable), **Needs assessment** (amber, waiting for assessment), **Protected** (coral, reason shown) or **All entries**. Expand a row to compare each old value with its surviving replacement, UID and timestamp. Counts refer to entries, which can contain several update blocks. Input savings use approximately one token per four characters of update text. Actual savings depend on activation, model and tokenizer.
4. If needed, use **Set up assessment** to return to the connection settings, enter your key and scan again. Choose **Assess candidates**. Confirm the maximum number of paid requests. Protected entries cannot be selected. All boxes start unchecked. Select eligible entries individually or use **Select eligible**.
5. If the proposed set for an NPC changed, choose **Auto-check selection**. Approve the paid request limit once. The extension rechecks only NPCs whose selected set still needs approval and drops entries that fail or receive an unusable response. A smaller set is checked again automatically until the exact remaining set passes or no entries remain. Close the task to cancel. Review the selection and estimated savings, then choose **Deactivate selected**. A separate final confirmation lists the book, UIDs, NPC count and savings. Avoid other editors, tabs and writing extensions while applying changes.

## Rules and scheduling

The parser handles `Update Name #1`, legacy `Update #1 for Name` and appended `Update for Name` entries. The registered name inside each block identifies the NPC. It requires valid in-story ISO local times (minute or second precision). Names, counterpart names and property keys are matched exactly.

```xml
<npc_update name="Example" timestamp="2025-07-14T04:19">
- Relationships=
  - Alex= role=partner; trust=growing
</npc_update>
```

Only later active values for the same NPC, counterpart and property count. Replacing trust alone leaves role necessary. Every block in an entry must qualify. Other attributes always protect the containing entry. Disabled entries are excluded. Ambiguous names, malformed blocks, tied timestamps or unsupported syntax can protect an entire NPC or, for unresolved identities, the book; the review and the automatic scan status name the unresolved UIDs. A unique active original profile is mandatory for assessment.

Automatic local scans and automatic paid assessments default to off. Automatic detection follows the charSaver selection. It records the current chat message count when first enabled or when a chat and lorebook combination is first encountered, then scans after every 10 additional user or assistant messages by default. System messages are excluded. The interval is configurable and counts user and assistant messages; upgrading from an earlier version resets it to 10 once. Switching chats keeps separate counts. Deleting messages resets the baseline if the count falls below it. A scan reads the lorebook once and parses it locally. It reuses earlier assessment results for every NPC whose entries and candidate set are unchanged, so an unchanged book costs no paid requests. Manual and automatic passes share one decision store. Lorebook changes invalidate cached scan results immediately, and reused assessment results are dropped as soon as an NPC's entries change. Scan now bypasses the interval. The two newest active blocks per NPC are protected by default. Automatic assessment requires both switches and a configured connection. It verifies the lorebook once per assessment pass and can incur paid requests for changed NPCs. Notifications never apply changes and appear only when the scan result changes.

## Assessment model and privacy

Default connection: loopback bridge `http://127.0.0.1:8787/v1/systemone`, model `jev-latest`, timeout 15 seconds. Supply an independent bearer key and a compatible TypeSafe System One endpoint. Remote endpoints require HTTPS. The bridge or provider must permit the browser origin. Requests use the Director-style JSON model, state and six independent noul questions. **Test connection** sends one synthetic, potentially billable request.

Keys stay in memory by default. **Save key** explicitly stores a key in account extension settings, readable by other extensions and potentially present in backups. **Clear key** removes this tab's key and requests removal from account settings. Reload other tabs. Changing endpoints clears the key. Credentials are never read from Director or charSaver.

Each candidate request includes the NPC's original profile, replacement evidence, surviving relationships and a single timeline of all active updates for that NPC. Each original XML block appears once, oldest to newest by in-story timestamp. Appended blocks keep their entry UID even when updates from other entries fall between them.

The assessment model compares the full timeline with the profile plus only the `retain` blocks. All `candidate` blocks share the current `candidateUid`. They and all `proposed_removal` blocks are omitted together in the comparison. The same rules apply when checking a changed selection.

The texts may themselves contain private references. Use a provider you trust, with sufficient context and no silent truncation. No chat history, other NPC profiles or unrelated entries are included. Content is treated as untrusted evidence. Requests are sequential. A subset may require a second paid pass. Provider input/output tokens, when returned, appear separately from savings estimates and elapsed milliseconds.

The assessment distinguishes obsolete relationship states from durable facts, milestones and unresolved commitments. A distinct historical value alone does not establish a loss. Protected rows list all detected local reasons and failed judgments, including the score and required threshold. These descriptions explain the rules, not a model-generated rationale. Expand the row for unrounded probabilities.

The initial, **uncalibrated** thresholds require fullySuperseded ≥ 0.90 and uniqueInformation, historicalSignificance, relationshipDevelopment, unresolvedConsequences and continuityRisk each ≤ 0.10. Scores must be complete, numeric, finite and in range before comparison. Missing data, timeouts and uncertain results protect the entry. A model can still make mistakes. Read the evidence before confirming.

Concluded decisions are final for their exact removal set: automatic passes never re-roll them, a changed selection is always re-checked, and **Reassess candidates** forces a fresh check. Inconclusive results (timeouts, invalid responses) are retried and never persisted. The decision store keeps only hashes, UIDs and scores in extension settings — readable by other extensions, like a saved key — and survives reloads; changing the endpoint or model clears it, changing the key does not. Rows judged in an earlier pass are marked as reused.

### Calibration

The thresholds are fixed and uncalibrated. To judge whether an endpoint separates obsolete states from lasting information, build synthetic books with known ground truth — the fixtures in `test/reconcile.test.mjs` are templates — and run **Assess candidates** on them: clearly superseded updates should score fullySuperseded near 1 with all risk scores near 0, while updates containing a milestone, promise or unique fact should fail at least one threshold. If the model cannot separate these classes, change the endpoint or model rather than the thresholds.

## Writes and recovery

The only write interface is the registered **setentryfield** callback with literal file, UID, field `disable` and Boolean text. SillyTavern handles persistence internally and may serialize the entire book. NPC Reconcile compares fresh server reads with the host cache, checks context and evidence, and verifies the entire persisted state after each individual change. The verification window defaults to 12 seconds and is configurable (1–60) as **Save verification timeout**; it must exceed the host's save debounce. No second UID is sent before verification. It never submits a full-book save.

The modal prevents ordinary chat input, sending, swiping and regeneration. Event listeners bracket charSaver's awaited message processing. Unexpected generation, changed context or evidence stops the task. Web Locks serialize NPC Reconcile writes to a book on this origin. There is no server-side transaction or shared lock with unrelated clients. External writes, unannounced importer work or a different importer version cannot be ruled out. Use one editing session. Missing monitoring, lock, storage or field-command capability limits the task to review. After a cache mismatch or unverifiable save, inspect World Info and reload before another attempt.

Open **Reconciliation history** for the selected book. **Export history** downloads its journal as JSON. **Undo last reconciliation** targets the newest batch with verified entries. **Restore verified entries** targets an individual batch. Only unchanged, still-disabled entries with verified ownership qualify. Review the UID list. Skipped entries stay untouched. An observed external edit invalidates ownership. A change reverted identically while the extension was offline cannot be detected by fingerprints.

After interruption, inspect each UID. Verified changes can be restored. Pending items have no verified write. Writing or restoring items have an unknown outcome and require manual inspection. Never assume a timed-out save failed. Resolve uncertain items in World Info, then run a fresh scan for unfinished work. Cancellation never rolls back confirmed changes automatically.

The journal is browser-local, partitioned by a random account storage identifier. It stores operation IDs, timestamps, book names, UIDs, flags, hashes, reason codes, replacement UIDs and statuses. Clearing browser storage or changing browsers can lose history. Settings include hashed scheduling metadata. No raw NPC contents, model prompts or credentials are written to the journal.

## Development

Run `node --test test/*.mjs` with Node 24+ (tested with Node 26). All tests use synthetic data and mocked APIs. See HANDOFF.md for validation and manual checks.
