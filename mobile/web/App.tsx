import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Search,
  X,
  BookOpen,
  Sparkles,
  FolderOpen,
  Sun,
  Moon,
  LogOut,
  Lock,
  SlidersHorizontal,
  RefreshCw,
  Calendar,
  Plus,
  Flame,
  RotateCcw,
} from 'lucide-react'
import type { BookmarkCardItem, FacetsResponse } from '../worker/types'
import {
  checkAuth,
  fetchBookmarks,
  fetchFacets,
  loginWithPassphrase,
  logoutReader,
  UnauthorizedError,
  type FilterKind,
  type LayerKind,
  type SortKind,
} from './api'
import { listCachedPostIds, loadThemePref, resolveTheme, saveThemePref, type ThemePref } from './offline-cache'
import {
  DEFAULT_RECOMMENDED_KEYWORDS,
  getTimePresetLabel,
  loadRecommendedKeywords,
  mergeKeyword,
  resolveTimePresetBounds,
  saveRecommendedKeywords,
  TIME_PRESETS,
  type TimePresetId,
} from './time-presets'
import { BookmarkCard } from './components/BookmarkCard'
import { ReaderSheet } from './components/ReaderSheet'
import { DailyReviewTab } from './components/DailyReviewTab'
import { FoldersTab } from './components/FoldersTab'

type Tab = 'feed' | 'daily' | 'folders'

const FILTER_PILLS: { id: FilterKind; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'tldr', label: '有 TLDR' },
  { id: 'long', label: '长文' },
  { id: 'x_article', label: 'X文章' },
  { id: 'note', label: '有笔记' },
  { id: 'media', label: '图/视频' },
]

const LAYER_OPTIONS: { id: LayerKind; label: string }[] = [
  { id: 'all', label: '全库' },
  { id: 'hot', label: '热库' },
  { id: 'cold', label: '冷库' },
]

const SORT_OPTIONS: { id: SortKind; label: string }[] = [
  { id: 'saved_desc', label: '最新收藏' },
  { id: 'created_desc', label: '最新发布' },
  { id: 'views_desc', label: '最多浏览' },
  { id: 'likes_desc', label: '最多点赞' },
  { id: 'bookmarks_desc', label: '最多收藏' },
]

export function App() {
  const [authState, setAuthState] = useState<'checking' | 'authed' | 'guest'>('checking')
  const [passphrase, setPassphrase] = useState('')
  const [loginError, setLoginError] = useState('')
  const [loggingIn, setLoggingIn] = useState(false)

  const [themePref, setThemePref] = useState<ThemePref>(() => loadThemePref())
  const [tab, setTab] = useState<Tab>('feed')

  // Feed query state
  const [queryInput, setQueryInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [tag, setTag] = useState('')
  const [layer, setLayer] = useState<LayerKind>('all')
  const [filter, setFilter] = useState<FilterKind>('all')
  const [sort, setSort] = useState<SortKind>('saved_desc')
  const [timePreset, setTimePreset] = useState<TimePresetId>('all')
  const [timeMenuOpen, setTimeMenuOpen] = useState(false)

  // Quick-search recommended keywords (customizable & persisted in localStorage)
  const [keywords, setKeywords] = useState<string[]>(() => loadRecommendedKeywords())
  const [editingKeywords, setEditingKeywords] = useState(false)
  const [newKeyword, setNewKeyword] = useState('')

  // Feed data state
  const [items, setItems] = useState<BookmarkCardItem[]>([])
  const [total, setTotal] = useState(0)
  const [highlightTerms, setHighlightTerms] = useState<string[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [feedError, setFeedError] = useState('')

  const [facets, setFacets] = useState<FacetsResponse | null>(null)
  const [activeTweetId, setActiveTweetId] = useState<string | null>(null)
  const [cachedIds, setCachedIds] = useState<Set<string>>(() => listCachedPostIds())

  const sentinelRef = useRef<HTMLDivElement | null>(null)

  // Apply theme & follow system changes
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(themePref)
    }
    apply()
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', apply)
    return () => mq?.removeEventListener?.('change', apply)
  }, [themePref])

  const toggleTheme = () => {
    const current = resolveTheme(themePref)
    const next: ThemePref = current === 'dark' ? 'light' : 'dark'
    setThemePref(next)
    saveThemePref(next)
  }

  // Initial auth check
  useEffect(() => {
    checkAuth()
      .then((ok) => setAuthState(ok ? 'authed' : 'guest'))
      .catch(() => setAuthState('guest'))
  }, [])

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(queryInput.trim()), 260)
    return () => clearTimeout(t)
  }, [queryInput])

  // Load facets once authenticated
  const refreshFacets = useCallback(async () => {
    try {
      const f = await fetchFacets()
      setFacets(f)
    } catch (err) {
      if (err instanceof UnauthorizedError) setAuthState('guest')
    }
  }, [])

  useEffect(() => {
    if (authState === 'authed') void refreshFacets()
  }, [authState, refreshFacets])

  // Load feed page 0 whenever query/filter changes
  const loadFeed = useCallback(
    async (offset = 0, append = false) => {
      if (authState !== 'authed') return
      if (append) setLoadingMore(true)
      else setLoading(true)
      setFeedError('')
      try {
        const { since, until } = resolveTimePresetBounds(timePreset)
        const res = await fetchBookmarks({
          q: debouncedQuery || undefined,
          folder: folder || undefined,
          tag: tag || undefined,
          layer,
          filter,
          sort,
          since,
          until,
          limit: 25,
          offset,
        })
        setItems((prev) => (append ? [...prev, ...res.items] : res.items))
        setTotal(res.total)
        setHighlightTerms(res.highlight_terms)
        setHasMore(res.has_more)
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          setAuthState('guest')
        } else {
          setFeedError(err instanceof Error ? err.message : '加载失败')
        }
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [authState, debouncedQuery, folder, tag, layer, filter, sort, timePreset],
  )

  useEffect(() => {
    if (authState === 'authed') void loadFeed(0, false)
  }, [authState, loadFeed])

  // Infinite scroll sentinel
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !hasMore || loading || loadingMore || tab !== 'feed') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadFeed(items.length, true)
        }
      },
      { rootMargin: '260px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, loading, loadingMore, tab, items.length, loadFeed])

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!passphrase.trim() || loggingIn) return
    setLoggingIn(true)
    setLoginError('')
    try {
      await loginWithPassphrase(passphrase)
      setPassphrase('')
      setAuthState('authed')
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : '登录失败')
    } finally {
      setLoggingIn(false)
    }
  }

  const handleLogout = async () => {
    await logoutReader().catch(() => {})
    setAuthState('guest')
    setItems([])
    setFacets(null)
  }

  const selectTimePreset = (id: TimePresetId) => {
    setTimePreset(id)
    setTimeMenuOpen(false)
    // When jumping to "一周前/一月前/三月前/一年前", switch default sort to 最新发布 so the top card lands right at that date
    if (id.startsWith('before_') && sort === 'saved_desc') {
      setSort('created_desc')
    }
  }

  const toggleRecommendedKeyword = (kw: string) => {
    if (queryInput.trim().toLowerCase() === kw.toLowerCase()) {
      setQueryInput('')
      setDebouncedQuery('')
    } else {
      setQueryInput(kw)
      setDebouncedQuery(kw)
    }
  }

  const handleAddKeyword = (e: React.FormEvent) => {
    e.preventDefault()
    const next = mergeKeyword(keywords, newKeyword)
    if (next !== keywords) {
      setKeywords(next)
      saveRecommendedKeywords(next)
    }
    setNewKeyword('')
  }

  const handleRemoveKeyword = (kw: string) => {
    const next = keywords.filter((k) => k !== kw)
    setKeywords(next)
    saveRecommendedKeywords(next)
  }

  const handleResetKeywords = () => {
    setKeywords(DEFAULT_RECOMMENDED_KEYWORDS)
    saveRecommendedKeywords(DEFAULT_RECOMMENDED_KEYWORDS)
  }

  const jumpToFolder = (f: string) => {
    setFolder(f)
    setTag('')
    setTab('feed')
  }

  const jumpToTag = (t: string) => {
    setTag(t)
    setTab('feed')
  }

  const openPost = (id: string) => {
    setActiveTweetId(id)
  }

  // ---------------- Checking / Login Views ----------------
  if (authState === 'checking') {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="text-sm" style={{ color: 'var(--muted)' }}>
          正在连接个人书签库…
        </div>
      </div>
    )
  }

  if (authState === 'guest') {
    return (
      <div className="safe-top safe-bottom flex min-h-dvh flex-col items-center justify-center px-5">
        <div
          className="w-full max-w-sm rounded-3xl border p-6 shadow-sm"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="mb-5 flex items-center gap-3">
            <div
              className="flex h-11 w-11 items-center justify-center rounded-2xl"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">X 书签库</h1>
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                私人云端镜像 · 一次验证长期免登
              </p>
            </div>
          </div>

          <form onSubmit={(e) => void handleLogin(e)} className="space-y-3.5">
            <input type="text" name="username" autoComplete="username" defaultValue="x-toolkit-reader" hidden readOnly />
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--muted)' }}>
                访问口令（支持 iPhone 密码 / Face ID 自动填充）
              </span>
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                placeholder="输入你的个人访问口令"
                className="w-full rounded-xl border px-3.5 py-2.5 text-base outline-none focus:border-[var(--accent)]"
                style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
                autoFocus
              />
            </label>

            {loginError && (
              <div className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-400">{loginError}</div>
            )}

            <button
              type="submit"
              disabled={loggingIn || !passphrase.trim()}
              className="w-full rounded-xl py-2.5 text-sm font-semibold text-white transition-opacity disabled:opacity-45"
              style={{ background: 'var(--accent)' }}
            >
              {loggingIn ? '验证中…' : '解锁书签库'}
            </button>
          </form>
        </div>
      </div>
    )
  }

  // ---------------- Authenticated Mobile Reader ----------------
  const resolvedDark = resolveTheme(themePref) === 'dark'

  return (
    <div className="min-h-dvh">
      {/* Top Bar */}
      <header
        className="glass-bar safe-top sticky top-0 z-20 border-b px-3 pb-2.5"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="mx-auto max-w-2xl">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[16px] font-bold tracking-tight">X 书签库</span>
              {facets && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] tabular-nums"
                  style={{ background: 'var(--surface-2)', color: 'var(--muted)' }}
                >
                  {facets.total.toLocaleString()}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  void refreshFacets()
                  if (tab === 'feed') void loadFeed(0, false)
                }}
                className="rounded-xl p-2 active:opacity-70"
                style={{ color: 'var(--muted)' }}
                aria-label="刷新"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                className="rounded-xl p-2 active:opacity-70"
                style={{ color: 'var(--muted)' }}
                aria-label="切换主题"
              >
                {resolvedDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="rounded-xl p-2 active:opacity-70"
                style={{ color: 'var(--muted)' }}
                aria-label="锁定退出"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>

          {tab === 'feed' && (
            <>
              {/* Search Bar + Time Range Button */}
              <div className="mb-2 flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
                    style={{ color: 'var(--muted)' }}
                  />
                  <input
                    type="search"
                    value={queryInput}
                    onChange={(e) => setQueryInput(e.target.value)}
                    placeholder="搜索正文、TLDR、标题、作者、笔记…"
                    className="w-full rounded-xl border py-2 pl-9 pr-8 text-[14.5px] outline-none focus:border-[var(--accent)]"
                    style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                  />
                  {queryInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setQueryInput('')
                        setDebouncedQuery('')
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1"
                      style={{ color: 'var(--muted)' }}
                      aria-label="清除搜索"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {/* Time Preset Button & Popover */}
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setTimeMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors active:opacity-75"
                    style={{
                      background: timePreset !== 'all' ? 'var(--accent-soft)' : 'var(--surface)',
                      borderColor: timePreset !== 'all' ? 'var(--accent)' : 'var(--border)',
                      color: timePreset !== 'all' ? 'var(--accent)' : 'var(--fg)',
                    }}
                    aria-label="时间筛选"
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    <span>{getTimePresetLabel(timePreset)}</span>
                  </button>

                  {timeMenuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setTimeMenuOpen(false)}
                      />
                      <div
                        className="absolute right-0 top-full z-40 mt-1.5 w-48 overflow-hidden rounded-2xl border p-1.5 shadow-xl"
                        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                      >
                        <button
                          type="button"
                          onClick={() => selectTimePreset('all')}
                          className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs font-medium"
                          style={{
                            background: timePreset === 'all' ? 'var(--accent-soft)' : 'transparent',
                            color: timePreset === 'all' ? 'var(--accent)' : 'var(--fg)',
                          }}
                        >
                          <span>全部时间</span>
                          {timePreset === 'all' && <span>✓</span>}
                        </button>

                        <div
                          className="mt-1 px-2.5 py-1 text-[10.5px] font-semibold"
                          style={{ color: 'var(--muted)' }}
                        >
                          回溯旧藏（早于）
                        </div>
                        {TIME_PRESETS.filter((p) => p.group === 'before').map((p) => {
                          const active = timePreset === p.id
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => selectTimePreset(p.id)}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs font-medium"
                              style={{
                                background: active ? 'var(--accent-soft)' : 'transparent',
                                color: active ? 'var(--accent)' : 'var(--fg)',
                              }}
                            >
                              <span>{p.label}</span>
                              {active && <span>✓</span>}
                            </button>
                          )
                        })}

                        <div
                          className="mt-1 border-t px-2.5 pt-1.5 pb-1 text-[10.5px] font-semibold"
                          style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
                        >
                          最近发布（以内）
                        </div>
                        {TIME_PRESETS.filter((p) => p.group === 'within').map((p) => {
                          const active = timePreset === p.id
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => selectTimePreset(p.id)}
                              className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs font-medium"
                              style={{
                                background: active ? 'var(--accent-soft)' : 'transparent',
                                color: active ? 'var(--accent)' : 'var(--fg)',
                              }}
                            >
                              <span>{p.label}</span>
                              {active && <span>✓</span>}
                            </button>
                          )
                        })}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Recommended Keyword Chips Row */}
              <div className="mb-2">
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5">
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium"
                    style={{ color: 'var(--muted)' }}
                  >
                    <Flame className="h-3 w-3 text-amber-500" />
                    <span>热搜</span>
                  </span>
                  {keywords.map((kw) => {
                    const active = debouncedQuery.toLowerCase() === kw.toLowerCase()
                    return (
                      <div
                        key={kw}
                        className="inline-flex shrink-0 items-center rounded-lg border text-[11.5px] font-medium transition-colors"
                        style={{
                          background: active ? 'var(--accent-soft)' : 'var(--surface-2)',
                          borderColor: active ? 'var(--accent)' : 'transparent',
                          color: active ? 'var(--accent)' : 'var(--fg)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => toggleRecommendedKeyword(kw)}
                          className="px-2 py-0.5 active:opacity-75"
                        >
                          {kw}
                        </button>
                        {editingKeywords && (
                          <button
                            type="button"
                            onClick={() => handleRemoveKeyword(kw)}
                            className="pr-1.5 pl-0.5 opacity-70 hover:text-rose-400"
                            aria-label={`移除 ${kw}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )
                  })}
                  <button
                    type="button"
                    onClick={() => setEditingKeywords((v) => !v)}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-dashed px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: editingKeywords ? 'var(--accent)' : 'var(--border)',
                      color: editingKeywords ? 'var(--accent)' : 'var(--muted)',
                    }}
                  >
                    <Plus className="h-3 w-3" />
                    <span>{editingKeywords ? '完成' : '自定'}</span>
                  </button>
                </div>

                {editingKeywords && (
                  <form onSubmit={handleAddKeyword} className="mt-1.5 flex items-center gap-1.5">
                    <input
                      value={newKeyword}
                      onChange={(e) => setNewKeyword(e.target.value)}
                      placeholder="添加感兴趣的关键字，如 Cursor、Sora…"
                      className="flex-1 rounded-xl border px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
                      style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                    />
                    <button
                      type="submit"
                      disabled={!newKeyword.trim()}
                      className="shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                      style={{ background: 'var(--accent)' }}
                    >
                      添加
                    </button>
                    <button
                      type="button"
                      onClick={handleResetKeywords}
                      className="shrink-0 rounded-xl border p-1.5"
                      style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}
                      title="恢复默认推荐词"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </form>
                )}
              </div>

              {/* Filter pills + Layer switch + Sort */}
              <div className="flex items-center gap-2">
                <div className="no-scrollbar flex flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
                  <div
                    className="inline-flex shrink-0 items-center rounded-full border p-0.5"
                    style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
                    role="group"
                    aria-label="书签库分层"
                  >
                    {LAYER_OPTIONS.map((opt) => {
                      const active = layer === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setLayer(opt.id)}
                          className="rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors"
                          style={{
                            background: active ? 'var(--surface)' : 'transparent',
                            color: active ? 'var(--accent)' : 'var(--muted)',
                          }}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                  {FILTER_PILLS.map((p) => {
                    const active = filter === p.id
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setFilter(p.id)}
                        className="shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
                        style={{
                          background: active ? 'var(--accent-soft)' : 'var(--surface)',
                          borderColor: active ? 'var(--accent)' : 'var(--border)',
                          color: active ? 'var(--accent)' : 'var(--fg)',
                        }}
                      >
                        {p.label}
                      </button>
                    )
                  })}
                </div>
                <div className="relative shrink-0">
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as SortKind)}
                    aria-label="排序方式"
                    className="appearance-none rounded-xl border py-1 pl-2.5 pr-6 text-xs font-medium outline-none"
                    style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--fg)' }}
                  >
                    {SORT_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <SlidersHorizontal
                    className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2"
                    style={{ color: 'var(--muted)' }}
                  />
                </div>
              </div>

              {/* Active folder / tag / time chips */}
              {(folder || tag || timePreset !== 'all') && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {timePreset !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setTimePreset('all')}
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      <Calendar className="h-3 w-3" />
                      <span>{getTimePresetLabel(timePreset)}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  {folder && (
                    <button
                      type="button"
                      onClick={() => setFolder('')}
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      <span>领域：{folder === '__uncategorized__' ? '未归类' : folder}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  {tag && (
                    <button
                      type="button"
                      onClick={() => setTag('')}
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium"
                      style={{ background: 'var(--surface-2)', color: 'var(--fg)' }}
                    >
                      <span>#{tag}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </header>

      {/* Main Content */}
      {tab === 'feed' && (
        <main className="mx-auto max-w-2xl space-y-2.5 px-3 pb-24 pt-2.5">
          {feedError && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-400">
              {feedError}
            </div>
          )}

          {!loading && (debouncedQuery || folder || tag || layer !== 'all' || filter !== 'all' || timePreset !== 'all') && (
            <div className="px-1 text-xs" style={{ color: 'var(--muted)' }}>
              命中 {total.toLocaleString()} 条书签
            </div>
          )}

          {loading ? (
            <div className="space-y-2.5">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-36 animate-pulse rounded-2xl" style={{ background: 'var(--surface)' }} />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="py-20 text-center text-sm" style={{ color: 'var(--muted)' }}>
              {debouncedQuery || folder || tag || filter !== 'all'
                ? '没有匹配的书签，试试换个关键词或清空筛选'
                : '云端热库为空，请先运行桌面扩展或灌库脚本同步'}
            </div>
          ) : (
            <>
              {items.map((item) => (
                <BookmarkCard
                  key={item.tweet_id}
                  item={item}
                  highlightTerms={highlightTerms}
                  offlineReady={cachedIds.has(item.tweet_id)}
                  onOpen={openPost}
                  onSelectFolder={jumpToFolder}
                  onSelectTag={jumpToTag}
                />
              ))}

              <div ref={sentinelRef} className="py-4 text-center text-xs" style={{ color: 'var(--muted)' }}>
                {loadingMore ? (
                  '加载更多中…'
                ) : hasMore ? (
                  <button
                    type="button"
                    onClick={() => void loadFeed(items.length, true)}
                    className="rounded-xl border px-4 py-2 text-xs font-medium"
                    style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    加载更多
                  </button>
                ) : (
                  `已显示全部 ${total.toLocaleString()} 条`
                )}
              </div>
            </>
          )}
        </main>
      )}

      {tab === 'daily' && (
        <DailyReviewTab
          cachedIds={cachedIds}
          onOpenPost={openPost}
          onSelectFolder={jumpToFolder}
          onSelectTag={jumpToTag}
        />
      )}

      {tab === 'folders' && (
        <FoldersTab facets={facets} onSelectFolder={jumpToFolder} onSelectTag={jumpToTag} />
      )}

      {/* Bottom Tab Bar */}
      <nav
        className="glass-bar safe-bottom fixed inset-x-0 bottom-0 z-30 border-t"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="mx-auto grid max-w-2xl grid-cols-3 pt-1.5">
          <button
            type="button"
            onClick={() => setTab('feed')}
            className="flex flex-col items-center gap-0.5 py-1 text-[11px] font-medium"
            style={{ color: tab === 'feed' ? 'var(--accent)' : 'var(--muted)' }}
          >
            <BookOpen className="h-5 w-5" />
            <span>书签库</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('daily')}
            className="flex flex-col items-center gap-0.5 py-1 text-[11px] font-medium"
            style={{ color: tab === 'daily' ? 'var(--accent)' : 'var(--muted)' }}
          >
            <Sparkles className="h-5 w-5" />
            <span>每日唤醒</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('folders')}
            className="flex flex-col items-center gap-0.5 py-1 text-[11px] font-medium"
            style={{ color: tab === 'folders' ? 'var(--accent)' : 'var(--muted)' }}
          >
            <FolderOpen className="h-5 w-5" />
            <span>领域与标签</span>
          </button>
        </div>
      </nav>

      {/* Full-Screen Reader Detail Sheet */}
      {activeTweetId && (
        <ReaderSheet
          tweetId={activeTweetId}
          highlightTerms={highlightTerms}
          onClose={() => {
            setActiveTweetId(null)
            setCachedIds(listCachedPostIds())
          }}
          onSelectFolder={jumpToFolder}
          onSelectTag={jumpToTag}
        />
      )}
    </div>
  )
}
