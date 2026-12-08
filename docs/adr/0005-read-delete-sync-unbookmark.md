---
status: proposed
---

# Read-Delete Soft Recycle Bin and Login-Reminded X Unbookmark Sync

When a user finishes reading and deletes a bookmark inside the desktop workbench, the bookmark should disappear immediately from active reading surfaces (**Hot Library**, search, exports, **Cloud Mirror**, and **Mobile Reader**) and later be unbookmarked on X the next time the user logs into the owning X account(s), while strictly preserving the project's **zero-automatic-deletion** safety guardrail and multi-account isolation.

## Decision

1. **Unified "Read & Delete" Entry Point**: Upgrade existing cleanup actions across the Reader Drawer, `Shift+X`, Workbench bulk bar, and Daily Review into a single **Read & Delete** action that moves bookmarks out of active reading views into a soft-deleted `pending_delete` state and queues per-account X unbookmark tasks. The existing Cleanup Queue view doubles as the **Pending-Sync Recycle Bin** with one-click undo before X execution.
2. **Soft Delete Until Settled**:
   - Marking a bookmark as `pending_delete` immediately excludes it from the **Hot Library** feed, local MiniSearch index, Markdown/HTML/Notion exports, **Cloud Mirror**, and **Mobile Reader** (via `enqueueCloudDeletes`), while retaining the full local record (**Note**, **TLDR**, **Locked TLDR**, metadata) for undo until X-side deletion completes.
   - Full JSON backups retain `pending_delete` rows and `cleanupQueue` entries so unsettled deletions survive machine migration.
3. **Multi-Account Settlement & Legacy `__unknown__` Handling**:
   - Extend IndexedDB (`v8`) so `cleanupQueue` tracks settlement per `(tweet_id, account)` pair (via composite key or per-account status map) instead of a single `tweet_id` status.
   - If a bookmark is shared across multiple owning accounts (`accounts: ['alice', 'bob']`), each account settles independently when logged in; the post stays `pending_delete` until every owning account is settled, after which the local row is hard-deleted and added to `coldTombstones`.
   - Undoing a partially settled bookmark restores it to `active` with only the remaining unsettled `accounts` and cancels their pending queue items.
   - Legacy bookmarks with no owning account (`__unknown__`) are hard-deleted locally and tombstoned immediately without queueing X-side `DeleteBookmark` calls.
4. **Semi-Automatic Login Reminder (Dual Touchpoint + Daily Snooze)**:
   - When opening or switching accounts on `x.com`, reuse the existing logged-in handle detection (`sync/autoTrigger`) to check for pending deletions belonging to the active account.
   - If pending items exist: (a) display an orange extension badge (e.g., `-12`) with quick actions at the top of the Popup, and (b) show a lightweight non-blocking card in the bottom-right corner of `x.com` with **Run Safely Now**, **Review / Undo**, and **Snooze Today**.
   - Dismissing or snoozing suppresses the in-page card for that account until the next local day while keeping the badge visible.
5. **Rate-Safe Execution & Failure Convergence**:
   - Clicking **Run Safely Now** on the reminder card starts execution immediately without a redundant confirmation modal, showing inline progress and a pause control.
   - Execution strictly reuses `runCleanupQueue` guardrails: 3–6s randomized delay, daily cap (`cleanupDailyCap`, default 50/day; overflow remains queued for the next day), and 2x HTTP 429 circuit breaker with 15-minute persistent cooldown.
   - Errors indicating the target post was already deleted by its author or is no longer bookmarked on X are treated as settled (`done`). Other failures are marked `failed` with both **Retry** and **Abandon X Sync & Delete Locally** actions.
6. **Anti-Resurrection During Incremental Sync**:
   - `upsertParsed` / `mergePost` must silently skip incoming bookmarks whose local record is currently `pending_delete`, preventing background incremental sync on `x.com` from resurrecting soft-deleted items back to `active` before X-side unbookmarking completes.

## Considered Options

- **Silent automatic background `DeleteBookmark` on `x.com` open**: Rejected because X unbookmarking is irreversible, conflicts with the project's zero-automatic-deletion guardrail, and risks accidental loss or unexpected rate-limit strikes during brief account switches.
- **Immediate local hard-delete on "Read & Delete"**: Rejected because accidental clicks before logging into the owning X account would permanently destroy local **Notes** and **TLDRs** without undo.
- **Keep separate "Mark for Cleanup" and "Read & Delete" buttons**: Rejected to avoid split mental models and UI clutter; undoable soft-delete in the Recycle Bin covers both workflows.
- **Implement immediately on `feat/x-assistant` prior to v2.1 release**: Deferred (`status: proposed`) to respect release scope discipline; implement on a dedicated branch after v2.1 real-machine verification and public release.

## Consequences

- **High reuse of existing plumbing**: Builds directly on `db.cleanupQueue`, `db.coldTombstones`, `runCleanupQueue`, `enqueueCloudDeletes`, and `handleAutoSyncTrigger` rather than introducing a parallel sync subsystem.
- **IndexedDB schema migration (`v7` → `v8`)**: Requires migrating existing `cleanupQueue` rows to per-account settlement tracking and updating `PostStatus` filters across query, search, export, and sync paths to exclude `'pending_delete'`.
- **Clean release boundary**: Documenting the finalized design now captures all multi-account and sync edge cases without expanding the scope of the pending `feat/x-assistant` v2.1 release.
