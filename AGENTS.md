# Maintenance rules

Keep the extension build-free and all source, prompts, UI and documentation in English. Use synthetic fixtures only. Never commit private exports, chats, credentials or fixtures derived from them. Treat external projects and presets as read-only.

Preserve disabled entries, profile text, update formatting, activation settings and unrelated lorebook data. Only a verified, user-approved operation may change disable by UID. No deletion, direct full-book saves, automatic activation, assessment bypass or unconfirmed recovery. Keep reference data out of logs. Fail closed on ambiguous evidence or host coordination.

Run node --test test/*.mjs before handoff. Do not send live requests, modify production lorebooks, deploy or publish without explicit authorization.
