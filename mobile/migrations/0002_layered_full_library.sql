-- Layered Full-Library Cloud Mirror (ADR-0004)
-- Adds `library_layer` ('hot' | 'cold'), bookmarks_count ranking index,
-- and composite time+engagement indexes for fast 60k+ queries.

ALTER TABLE bookmarks ADD COLUMN library_layer TEXT NOT NULL DEFAULT 'hot';

CREATE INDEX IF NOT EXISTS idx_bookmarks_bookmarks_count ON bookmarks(bookmarks_count DESC, sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_layer_sort ON bookmarks(library_layer, sort_index DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_layer_created ON bookmarks(library_layer, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created_likes ON bookmarks(created_at DESC, likes DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created_bookmarks ON bookmarks(created_at DESC, bookmarks_count DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created_views ON bookmarks(created_at DESC, views DESC);
