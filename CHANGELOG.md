# Changelog

## Unreleased

- Open review on searchable character cards with direct actions, scoped selection, status filters and sorting. Move migration, export and diagnostics behind secondary controls.
- Compare highlighted memory lines, edit and independently revalidate drafts in place. Show source-linked validation findings when available.
- Draft and approve summaries for multiple characters with separate evidence checks, verified saves and history per character.
- Group recovery by character and offer explicit confirmation for verified matching optimizations. Recognize verified, acknowledged replacement links without restoring Undo.

- Handle missing placement fields and null System roles during migration using SillyTavern defaults, without unnecessary role writes or text-coercion failures.
- Add configurable complete prompt placement for new charSaver entries and Reconcile summaries: order, depth, position, At Depth role and Outlet name, plus an explicitly confirmed, per-field-verified migration mode for existing update entries with a visible verified-progress bar.
- Keep summary review open after Apply with a fresh scan and journal, add staged indeterminate progress and provider post-response reasoning display, and show detailed generation uncertainty and validation errors persistently without relaxing write blocks.
- Restrict scan, assessment and summary evidence to classified update and summary entries; ignore non-update Cast profiles and comment/tag lookalikes while keeping every opening update envelope visible and fail-closed, remove profile gates and packet fields, version the changed evidence contract, and preserve assessment reuse and candidate notifications across ignored-only edits.
- Add explicitly confirmed summary-only overrides for activation template conflicts and malformed relationship blocks, with combined selection, sanitized journal metadata and Apply-time revalidation; source content, source activation and all other protections remain unchanged.
- Scope the closing evidence scan after successful summary Apply to the applied NPC plus book-wide identity and host gates; other exit paths retain the full-book scan.
- Merge activation keys across active sources and take role from the previous summary or newest update, materialize null key/role defaults before Apply, keep latest-tie role conflicts manual and add NPC/block context to lock messages.
- Add a separately confirmed format-repair request plus independent validation for invalid model npc_update output, without relaxing strict grammar or sending unapproved additional requests.
- Replace blanket equal-timestamp blocking with lossless tieGroups raw evidence, presentation-only ordering and targeted assessment protections while keeping invalid timestamps and active-summary boundaries fatal.
- Add a lossless offset-preserving parser with raw segments, structured issues and tolerant regular-read variants while keeping summary validation strict.
- Scope evidence protection through entry and replacement dependencies, excluding issue-bearing blocks from structural witnesses.
- Version assessment packets and caches, and preflight the complete selection and every UID fingerprint before the first write.

## 1.5.0

- Share one incremental decision store between manual and automatic passes and persist concluded decision metadata (hashes, UIDs, scores and non-content status/usage fields) in extension settings across reloads.
- Skip paid re-assessment for concluded decisions that judged the exact same removal set; inconclusive results are retried and never persisted. Reassess candidates forces a fresh check.
- Name book-wide and NPC-scoped unresolved UIDs separately in the review and the automatic scan status.
- Make the save-verification window configurable (verifyTimeout, 1-60 seconds, default 12).
- Export the reconciliation history as JSON and flag interrupted batches for manual inspection.
- Document threshold calibration with synthetic fixtures. API key changes no longer clear cached decisions; endpoint and model changes still do.
- Add manual NPC summary compaction using standard `npc_update` blocks and exact `Update Name Summary` comments.
- Add a SillyTavern Connection Profile selector, strict coverage checks and independent second-request validation.
- Add verified copy-on-write creation, explicit activation, per-UID source deactivation and failure-safe summary recovery with unresolved-batch write protection.
- Exclude summaries from ordinary reconcile candidates and protect updates inside the summary coverage boundary.

## 1.4.2

- Reset the chat-message interval once after upgrading, so inherited block-based values no longer trigger a scan on every message.
- Reuse Jev decisions for NPC groups whose entries and candidate set are unchanged; automatic passes recheck only changed NPCs.
- Read the lorebook once per automatic scan and verify it once per assessment pass instead of twice per candidate.
- Skip journal cloning and hashing on lorebook changes when no verified history exists for that book.
- Notify about structural candidates only when the scan result changes.

## 1.4.1

- Schedule automatic scans by new chat messages instead of repeated lorebook changes.

## 1.4.0

- Automatically recheck shrinking Jev selections after one cost confirmation. Skip NPC selections that already passed as a set.

## 1.3.0

- Clarified the six Jev questions to distinguish obsolete states from lasting information without changing thresholds.
- Show all detected protection reasons and failed score thresholds in each review row.

## 1.2.0

- Send one chronological timeline per Jev assessment, preserving the original XML and UID of each active block.
- Updated all six judgments to compare the full history with the retained history after combined removal.

## 1.1.0

- Added Director-style settings, a guided review and filterable eligibility counts.
- Added visible protection reasons, comparison panels, live selection estimates and a separate action for changed-set checks.

## 1.0.0

- Added local relationship analysis and opt-in event-driven scans for charSaver lorebooks.
- Added mandatory six-question Jev review with exact-set validation and private connection settings.
- Added exclusive chat locking, per-UID deactivation, persisted verification and batch recovery.
