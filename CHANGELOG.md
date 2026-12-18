# Changelog

## 1.5.0

- Share one incremental decision store between manual and automatic passes and persist concluded decisions (hashes, UIDs, scores only) in extension settings across reloads.
- Skip paid re-assessment for concluded decisions that judged the exact same removal set; inconclusive results are retried and never persisted. Reassess candidates forces a fresh check.
- Name the UIDs of unresolved entries that protect a whole book, in the review and the automatic scan status.
- Make the save-verification window configurable (verifyTimeout, 1-60 seconds, default 12).
- Export the reconciliation history as JSON and flag interrupted batches for manual inspection.
- Document threshold calibration with synthetic fixtures. Key changes no longer clear cached decisions; endpoint and model changes still do.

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
