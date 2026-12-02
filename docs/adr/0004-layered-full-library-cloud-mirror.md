---
status: accepted
---

# Layered Full-Library Cloud Mirror (Hot + Cold) with Free-Tier Resumable Seeding

To let the **Mobile Reader** browse, search, and rank the full 60,000+ bookmark collection across time windows (`created_at`) and engagement metrics (views, likes, bookmarks count) while staying on Cloudflare D1's free tier, the **Cloud Mirror** is extended from a **Hot Library**-only replica (ADR-0002) to a two-layer replica combining the live **Hot Library** (`library_layer = 'hot'`, ~19.5k `tier:S/A` + newly synced items) and the static **Cold Archive** (`library_layer = 'cold'`, ~41k `tier:B` items), while continuing to exclude `tier:D` cleanup candidates.

## Considered Options

- **Keep Cloud Mirror Hot-only (status quo from ADR-0002)**: Rejected because browsing and ranking by all-time or recent engagement (most bookmarked, most liked, most viewed) across the full 60k+ collection is a primary mobile reading workflow.
- **Mirror Cold Archive without FTS5 indexing**: Rejected because keyword search over the 41k cold items would either miss cold results or fall back to full-table `LIKE` scans that burn D1 daily read quotas and degrade latency.
- **Upgrade to Cloudflare Workers Paid (\$5/month) for one-shot seeding**: Kept optional rather than required; a resumable `--state-file` + `--max-posts` daily batching seeder completes the one-time 60.5k seed in ~5–7 runs within D1's free 100k rows-written/day limit, while everyday reading and desktop incremental sync stay well within free-tier quotas.

## Consequences

- **Dual-source write protection**: Desktop Chrome extension sync always writes `library_layer = 'hot'` and remains the sole live writer for active items; offline cold seeding writes `library_layer = 'cold'` and skips any `tweet_id` already stored as `'hot'`, preventing accidental layer downgrade or overwriting of desktop **Notes** and **Locked TLDRs**.
- **Default feed vs. Daily Review**: The **Mobile Reader** feed and folder/tag facets default to the full layered library (`all`) with an explicit `全部 / 热库 / 冷库` toggle, whereas Daily Review continues to draw from `library_layer = 'hot'` so cold archival posts do not dilute daily resurfacing.
- **Composite indexes & ranking**: D1 adds `bookmarks_count` descending and `(created_at, likes/bookmarks_count/views)` composite indexes so "within 7d / 30d / 90d + top engagement" queries remain fast across 60k+ rows.
- **Trivial rollback**: Removing the **Cold Archive** layer from the cloud requires only deleting rows where `library_layer = 'cold'` without touching the desktop workbench or local SQLite archive.
