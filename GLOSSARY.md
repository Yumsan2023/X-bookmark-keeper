# X Toolkit Bookmark Workbench

The local-first knowledge workbench for organizing, reading, and distilling large X (Twitter) bookmark collections.

## Language

**Hot Library（热库）**:
The curated active subset of bookmarks (high-value historical items plus newly synced bookmarks) maintained in the desktop workbench and pushed incrementally to the **Cloud Mirror**.
_Avoid_: 精选库, 主库, 在线库

**Cold Archive（冷库）**:
The lower-frequency historical archive excluded from the desktop workbench and mirrored as a static read-only layer in the **Cloud Mirror** so the **Mobile Reader** can browse and rank the full library without low-quality cleanup candidates.
_Avoid_: 历史库, 旧书签, 备份库

**Mobile Reader（移动阅读端）**:
A read-only mobile companion for browsing, searching, and ranking both the **Hot Library** and **Cold Archive** from the **Cloud Mirror**; it never writes back to the desktop workbench or X bookmarks.
_Avoid_: 手机 App, 移动同步端, 客户端

**Cloud Mirror（云端镜像）**:
A private, single-owner cloud replica combining the live **Hot Library** (pushed one-way from the desktop workbench) and the static **Cold Archive** layer, queried remotely by the **Mobile Reader**.
_Avoid_: 云备份, 同步服务器, 在线数据库

**Long-form Bookmark（长文书签）**:
A bookmark in the **Hot Library** that is either an **X Article** or a standard post whose combined body text is at least 600 characters, qualifying as a target for **TLDR** generation.
_Avoid_: 长帖, 长内容, 长Quote

**X Article（X 文章）**:
A bookmark that contains an X native long-form article (directly or via a quoted article); if its body is still an unrepaired teaser under 400 characters, it is skipped from **TLDR** generation until repaired.
_Avoid_: 专栏, 图文帖

**TLDR（长文摘要）**:
A structured Chinese-language summary derived for a **Long-form Bookmark**, composed of one core takeaway sentence and 2–4 key points, searchable, exportable, and backed up alongside the bookmark.
_Avoid_: 备注, 简报, 笔记

**Locked TLDR（锁定摘要）**:
A **TLDR** that has been manually edited by the user and is therefore protected from being overwritten by subsequent **TLDR Patch** imports.
_Avoid_: 固定摘要, 人工笔记

**Note（个人笔记）**:
User-authored commentary or reading highlights attached to a bookmark, kept strictly separate from AI-generated **TLDR**.
_Avoid_: 摘要, TLDR

**Pending TLDR Queue（待摘要队列）**:
A lightweight incremental export containing only **Long-form Bookmarks** that lack a **TLDR** or whose underlying text has changed since their last summary.
_Avoid_: 全量导出, 全量备份

**TLDR Patch（摘要补丁）**:
A lightweight incremental transfer file mapping bookmark identifiers to **TLDR** records, produced offline via Antigravity and merged into the library without overwriting bookmarks, **Notes**, or **Locked TLDRs**.
_Avoid_: 全量备份, 覆盖导入
