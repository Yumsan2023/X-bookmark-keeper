---
status: accepted
---

# Offline Antigravity Batch Runner with TLDR Patch Import

Although the extension already includes an in-browser HTTP LLM client (`src/ai/classify.ts`), TLDR generation will not call LLM APIs from inside the Chrome extension. Instead, we generate TLDRs offline using Antigravity's built-in models (via a `data-pipeline/` script wrapping `agy` CLI headless mode for full/incremental runs, plus Antigravity `run_workflow` for zero-install pilots) and merge a lightweight **TLDR Patch** back into the extension library.

## Considered Options

- **In-extension LLM calls via `LlmConfig`**: Rejected because Chrome MV3 extensions cannot call Antigravity's built-in models directly, and we explicitly do not want to run a local model or maintain a separate paid cloud API key for summarizing ~10,000 long bookmarks.
- **Full-backup round-trip**: Rejected because exporting and re-importing a ~115 MB full backup on every incremental batch is slow and risks clobbering concurrent bookmark edits or notes.

## Consequences

- Both runners share one stable contract: **Pending TLDR Queue** (export from extension) → **TLDR Patch** (incremental merge into extension), so switching between `run_workflow` and `agy` CLI requires zero extension changes.
- Newly synced long bookmarks are summarized on a user-triggered batch cadence rather than instantaneously on capture.
- Every TLDR carries a source-text fingerprint (`source_hash`) and a user-edit lock flag (`edited_by_user`), enabling idempotent incremental merges and safe re-summarization when an unrepaired **X Article** is later fetched in full.
