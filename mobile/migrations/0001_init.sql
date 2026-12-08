-- Cloud Mirror schema for X Toolkit Hot Library (ADR-0002 & ADR-0003)

CREATE TABLE IF NOT EXISTS bookmarks (
  tweet_id TEXT PRIMARY KEY,
  sort_index TEXT NOT NULL DEFAULT '',
  screen_name TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  saved_at INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT '',
  article_title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  tldr_summary TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  likes INTEGER NOT NULL DEFAULT 0,
  bookmarks_count INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  has_image INTEGER NOT NULL DEFAULT 0,
  has_video INTEGER NOT NULL DEFAULT 0,
  has_quote INTEGER NOT NULL DEFAULT 0,
  has_tldr INTEGER NOT NULL DEFAULT 0,
  has_note INTEGER NOT NULL DEFAULT 0,
  is_long_form INTEGER NOT NULL DEFAULT 0,
  is_x_article INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT NOT NULL DEFAULT '[]',
  preview_media_json TEXT NOT NULL DEFAULT '[]',
  payload_json TEXT NOT NULL,
  search_tokens TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_sort_index ON bookmarks(sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created_at ON bookmarks(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_saved_at ON bookmarks(saved_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_folder_sort ON bookmarks(folder, sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_likes ON bookmarks(likes DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_views ON bookmarks(views DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_tldr ON bookmarks(has_tldr, sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_note ON bookmarks(has_note, sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_long ON bookmarks(is_long_form, sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_xart ON bookmarks(is_x_article, sort_index DESC);

CREATE TABLE IF NOT EXISTS bookmark_tags (
  tweet_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (tweet_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_bookmark_tags_tag ON bookmark_tags(tag, tweet_id);

-- Pre-tokenized FTS5 table using Intl.Segmenter('zh') tokens (ADR-0003)
CREATE VIRTUAL TABLE IF NOT EXISTS bookmarks_fts USING fts5(
  tweet_id UNINDEXED,
  search_tokens,
  author,
  folder,
  tags,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
