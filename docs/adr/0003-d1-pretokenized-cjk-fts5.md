---
status: accepted
---

# Pre-Tokenized CJK Column for Cloudflare D1 FTS5 Search

Because Cloudflare D1's built-in SQLite FTS5 `unicode61` tokenizer splits only on whitespace/punctuation (missing continuous Chinese words) and `trigram` cannot match 2-character Chinese terms (e.g., 量化, 副业), we store a pre-tokenized `search_tokens` column generated with the repo's shared `Intl.Segmenter('zh')` tokenizer (`src/search/tokenizer.ts`) on every upsert and feed it into FTS5, with a `LIKE` fallback for short exact substrings.

## Considered Options

- **Default FTS5 `unicode61` on raw text**: Rejected because continuous Chinese text is indexed as whole unsegmented spans, breaking Chinese keyword search.
- **FTS5 `trigram` tokenizer**: Rejected because 1–2 character Chinese queries fail to match, which is a frequent search pattern in this library.
- **Client-side MiniSearch over full downloaded Hot Library**: Rejected under ADR-0002 to keep mobile startup instant and memory light.

## Consequences

- Desktop sync pushes and the one-time seed script both compute `search_tokens` using the same `Intl.Segmenter('zh')` segmentation logic, keeping mobile and desktop search behavior aligned.
- Re-indexing only requires re-running the upsert/seed pipeline if tokenization rules ever change.
