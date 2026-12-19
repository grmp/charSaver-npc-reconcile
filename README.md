# NPC Reconcile 1.5.0

A standalone, build-free SillyTavern extension for reviewing obsolete relationship updates and compacting them into validated summaries. It never creates NPC profiles, deletes entries or changes activation without explicit confirmation. Regular reconciliation still only deactivates selected UIDs; summary compaction uses verified copy-on-write batches.

## Installation

Copy the entire **npc-reconcile** folder into `public/scripts/extensions/third-party/` in SillyTavern. Keep the module files beside `index.js`. Reload SillyTavern and open **Extensions → NPC Reconcile**. Use localhost or HTTPS for Web Crypto and Web Locks. No package installation, Director, charSaver or preset changes are needed.

The integration targets the SillyTavern release APIs inspected during development and charSaver 1.2.0. Final in-game testing is pending. Start with a disposable copy of a lorebook. Keep a separate backup.

## Review

1. Check the displayed book and scope. Chat mode follows `characterSaverWorld`, then native `world_info`. Character mode uses the avatar key and falls back to a unique legacy card name. Manual selection overrides these for review only. Shared books affect every chat using them.
2. Choose **Scan now** to bypass thresholds. The task waits for generation and importer events to finish, locks chat controls and opens a modal. No story message is sent. **Close / cancel** or Escape ends review. A dispatched field operation must finish verification before the lock can be released.
3. Use the count tiles to filter **Eligible** (mint, selectable), **Needs assessment** (amber, waiting for assessment), **Protected** (coral, reason shown) or **All entries**. Expand a row to compare each old value with its surviving replacement, UID and timestamp. Counts refer to entries, which can contain several update blocks. Input savings use approximately one token per four characters of update text. Actual savings depend on activation, model and tokenizer.
4. If needed, use **Set up assessment** to return to the connection settings, enter your key and scan again. Choose **Assess candidates**. Confirm the maximum number of paid requests. Protected entries cannot be selected. All boxes start unchecked. Select eligible entries individually or use **Select eligible**.
5. If the proposed set for an NPC changed, choose **Auto-check selection**. Approve the paid request limit once. The extension rechecks only NPCs whose selected set still needs approval and drops entries that fail or receive an unusable response. A smaller set is checked again automatically until the exact remaining set passes or no entries remain. Close the task to cancel. Review the selection and estimated savings, then choose **Deactivate selected**. A separate final confirmation lists the book, UIDs, NPC count and savings. Avoid other editors, tabs and writing extensions while applying changes.
6. For summary compaction, select a **Summary connection** profile in the extension settings, then choose **Create summary** or **Update summary** for one NPC. Confirm up to two paid requests. Generation and independent validation must both pass before a diff appears. Review the old and proposed `npc_update` content, coverage and activation template, then confirm the final source UID list separately. The new summary is created and verified before activation; only afterwards are the previous summary and source entries deactivated one UID at a time. Automatic scans never generate summaries or apply summary writes.

## Rules and scheduling

The parser handles `Update Name #1`, legacy `Update #1 for Name` and appended `Update for Name` entries. The registered name inside each block identifies the NPC. It requires valid in-story ISO local times (minute or second precision). Names, counterpart names and property keys are matched exactly.

```xml
<npc_update name="Example" timestamp="2025-07-14T04:19">
- Relationships=
  - Alex= role=partner; trust=growing
</npc_update>
```

Regular update reading uses a lossless, offset-preserving parser with ordered raw segments and structured issue lists. In addition to the standard `-` form, it accepts `*` bullets, CRLF and surrounding whitespace, and additional `=` characters inside a property value after the first delimiter. Multi-property rows with multiword free-text values or unrecognized separators are marked ambiguous instead of being guessed. Raw text and issue metadata remain available for evidence review. Summary output validation always uses the separate strict standard grammar.

An entry with the exact comment `Update Name Summary` is classified as a summary before ordinary update analysis. Its content must be one standard `npc_update` block with the same exact NPC name and a valid in-story timestamp. Summaries never become ordinary candidates or replacement witnesses. Regular updates at or before the active summary timestamp are protected as inside its coverage boundary. A later compaction uses the active summary as its baseline and merges only genuine regular updates. Missing or duplicate active summaries, malformed identities and late or tied evidence stop compaction.

Only later active values from complete blocks count as structural replacement witnesses. Replacing trust alone leaves role necessary. Every block in an entry must qualify, and other attributes always protect the containing entry. Disabled entries are excluded. Issue-bearing blocks are excluded from latest/current witness calculation but remain in the raw retained timeline. Protection follows the whole entry UID and its evidence dependencies: own or newer issues protect dependents, while older retained issues do not automatically protect independent newer candidates. Missing or mixed identity, invalid or tied timestamps, duplicate summaries and unresolved host coordination retain group- or book-wide fail-closed protection. A unique active original profile is mandatory for assessment and summary compaction. Summary compaction additionally requires zero parser issues in its target evidence.

Automatic local scans and automatic paid assessments default to off. Automatic detection follows the charSaver selection. It records the current chat message count when first enabled or when a chat and lorebook combination is first encountered, then scans after every 10 additional user or assistant messages by default. System messages are excluded. The interval is configurable and counts user and assistant messages; upgrading from an earlier version resets it to 10 once. Switching chats keeps separate counts. Deleting messages resets the baseline if the count falls below it. A scan reads the lorebook once and parses it locally. It reuses earlier assessment results for every NPC whose entries and candidate set are unchanged, so an unchanged book costs no paid requests. Lorebook changes invalidate cached scan results immediately, and reused assessment results are dropped as soon as an NPC's entries change. Scan now bypasses the interval. The two newest active blocks per NPC are protected by default. Automatic assessment requires both switches and a configured connection. It verifies the lorebook once per assessment pass and can incur paid requests for changed NPCs. Notifications never apply changes and appear only when the scan result changes.

## Assessment model and privacy

Default connection: loopback bridge `http://127.0.0.1:8787/v1/systemone`, model `jev-latest`, timeout 15 seconds. Supply an independent bearer key and a compatible TypeSafe System One endpoint. Remote endpoints require HTTPS. The bridge or provider must permit the browser origin. Requests use the Director-style JSON model, state and six independent noul questions. **Test connection** sends one synthetic, potentially billable request.

Keys stay in memory by default. **Save key** explicitly stores a key in account extension settings, readable by other extensions and potentially present in backups. **Clear key** removes this tab's key and requests removal from account settings. Reload other tabs. Changing endpoints clears the key. Credentials are never read from Director or charSaver.

Each candidate request includes the NPC's original profile, replacement evidence, surviving relationships and a single timeline of all active updates for that NPC. Each original XML block appears once, oldest to newest by in-story timestamp. Appended blocks keep their entry UID even when updates from other entries fall between them. The versioned packet also carries parser issue metadata and explicit parse/current completeness flags; raw timeline text remains authoritative and incomplete parsing is never presented as verified structure.

The assessment model compares the full timeline with the profile plus only the `retain` blocks. All `candidate` blocks share the current `candidateUid`. They and all `proposed_removal` blocks are omitted together in the comparison. The same rules apply when checking a changed selection.

The texts may themselves contain private references. Use a provider you trust, with sufficient context and no silent truncation. No chat history, other NPC profiles or unrelated entries are included. Content is treated as untrusted evidence. Requests are sequential. A subset may require a second paid pass. Provider input/output tokens, when returned, appear separately from savings estimates and elapsed milliseconds.

The assessment distinguishes obsolete relationship states from durable facts, milestones and unresolved commitments. A distinct historical value alone does not establish a loss. Protected rows list all detected local reasons and failed judgments, including the score and required threshold. These descriptions explain the rules, not a model-generated rationale. Expand the row for unrounded probabilities.

The initial, **uncalibrated** thresholds require fullySuperseded ≥ 0.90 and uniqueInformation, historicalSignificance, relationshipDevelopment, unresolvedConsequences and continuityRisk each ≤ 0.10. Scores must be complete, numeric, finite and in range before comparison. Missing data, timeouts and uncertain results protect the entry. A model can still make mistakes. Read the evidence before confirming.

## Summary model and privacy

Summary generation uses SillyTavern's `ConnectionManagerRequestService` with a selected profile ID. The extension stores no profile credentials and does not switch the global connection profile. Connection Manager must be enabled and the host must provide the inspected shared service API. **Test summary connection** sends one synthetic, potentially billable request after confirmation.

Evidence contains only the unique original profile, the active summary when present and every active regular update for the selected NPC, including all section types. Disabled entries, chat history, other NPCs and unrelated entries are excluded. The default evidence limit is 120,000 characters; the default output limit is 4,096 tokens and the default timeout is 120 seconds. All are configurable. Excessive evidence is rejected rather than silently truncated.

The first request returns strict JSON containing the proposed standard `npc_update`, per-input coverage and warnings. Deterministic checks validate identity, format, timestamps and complete coverage. A second independent request checks for omissions, unsupported additions, contradictions and incorrect supersession. Any warning, invalid response, timeout or validation issue blocks all writes. Provider usage is shown when returned. A model can still make mistakes, so the diff and final UID list require human review.

## Writes and recovery

Regular reconciliation uses only the registered **setentryfield** callback with literal file, UID, field `disable` and Boolean text. Summary compaction additionally uses the registered **createentry** and **setentryfield** callbacks for one new UID and its approved fields. SillyTavern handles persistence internally and may serialize the entire book; the extension never submits a full-book save itself. Before the first regular write, the complete selection is preflighted: every UID fingerprint, exact removal set, replacement witness and versioned evidence hash must still match. Per-UID fresh-read, cache and persistence verification remains in force after preflight.

A summary batch creates an empty inert entry, disables it, then writes and verifies content, the exact summary comment and activation fields copied from the previous summary or newest source. Activation values must match across every source; conflicts, character-filtered templates and unsupported value types are rejected. Arrays use verified JSON encoding. Activation is a separate confirmed write. Only after the new active summary verifies does the batch disable the previous summary and sources one UID at a time. NPC Reconcile compares fresh server reads with the host cache, checks context and evidence, and verifies the entire persisted state after every individual change. No second UID is sent before verification.

The modal prevents ordinary chat input, sending, swiping and regeneration. Event listeners bracket charSaver's awaited message processing. Unexpected generation, changed context or evidence stops the task. An unresolved summary batch keeps chat locked and forces the History resolution view; closing the dialog does not release controls until resolution or page reload. Acknowledgement alone does not unlock chat while a fresh scan still finds duplicate summaries, mixed summary/source evidence or other ambiguous data. Manual resolution acquires the same book Web Lock as writes and reloads the latest journal before changing any status. Web Locks serialize NPC Reconcile writes to a book on this origin. There is no server-side transaction or shared lock with unrelated clients. External writes, unannounced importer work or a different importer version cannot be ruled out. Use one editing session. Missing monitoring, lock, storage or field-command capability limits the task to review. After a cache mismatch or unverifiable save, inspect World Info and reload before another attempt.

Open **Reconciliation history** for the selected book. **Undo last reconciliation** targets the newest batch with verified entries. **Restore verified entries** targets an individual batch. Only unchanged, still-disabled entries with verified ownership qualify. Review the UID list. Skipped entries stay untouched. An observed external edit invalidates ownership. A change reverted identically while the extension was offline cannot be detected by fingerprints.

Summary recovery starts only when every UID in the batch is unchanged and eligible. **Undo summary compaction** restores the previous summary and sources first and disables the created summary last, so an interruption leaves an active evidence baseline. This is ordered, failure-safe recovery rather than a server transaction. Any incomplete or externally edited summary batch blocks all further writes until the user inspects World Info and chooses **Acknowledge manual resolution** in History. No entry is deleted during undo or resolution.

After interruption, inspect each UID. Verified changes can be restored. Pending items have no verified write. Writing or restoring items have an unknown outcome and require manual inspection. Never assume a timed-out save failed. Resolve uncertain items in World Info, then run a fresh scan for unfinished work. Cancellation never rolls back confirmed changes automatically.

The journal is browser-local, partitioned by a random account storage identifier. It stores operation IDs, timestamps, book names, operation kinds, UIDs, flags, hashes, reason codes, replacement and activation-template UIDs, and statuses. Clearing browser storage or changing browsers can lose history. Settings include hashed scheduling metadata. No raw NPC contents, model prompts or credentials are written to the journal.

## Development

Run `node --test test/*.mjs` with Node 24+ (tested with Node 26). All tests use synthetic data and mocked APIs. See HANDOFF.md for validation and manual checks.
