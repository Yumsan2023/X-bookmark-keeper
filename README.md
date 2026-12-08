# X Toolkit — X (Twitter) 书签知识库工作台 + 时间线实验室 (Chrome MV3 扩展)

**当前版本: 2.2.0** — 面向超大规模书签库（60,000+ 条）重构的 **Linear / Readwise 风格知识工作台**。支持热冷分离架构（离线 Python SQLite 冷库 + 本地 `bge-m3` / LLM 归类 + 扩展内精选热库）、打开 `x.com` 自动识别登录账号静默增量同步、离线长文摘要（**TLDR Patch**）、本地模型刷推助手（**X Assistant**）、Cloudflare Workers + D1 只读 **Mobile Reader** PWA、10 大领域文件夹归类、每日唤醒（Daily Review）、安全清理队列（防回灌墓碑 + 限速取消收藏）、Notion 直推与自包含离线 HTML 导出。

本地书签库 IndexedDB 名仍为 `bookmark-keeper`（Dexie schema 已平滑升级至 v7），旧库可直接升级。请停用单独安装的旧版 X Strike Ledger，避免重复注入内容脚本。

### v2.2.0 核心升级亮点
- **X Assistant（本地 LM Studio 刷推助手）**：本地 `bge-m3` 向量 + JSON-schema LLM，支持 5 类噪声过滤与三级梯队、`Alt+T` 快速拾取、For You 刷推 Copilot（色条 + 推荐理由 + 噪声折叠 + 反馈）、手动 AI 预读简报（Top 20）、限速 Autopilot 自动巡航与 3-tab 助手面板。
- **离线长文摘要（TLDR Patch，ADR-0001）**：支持导出待摘要队列（Pending TLDR Queue）→ 离线批处理生成结构化中文 TLDR → 增量无损合入，带 `source_hash` 指纹与人工编辑锁（Locked TLDR），与个人笔记（Note）严格分离。
- **Mobile Reader PWA + 全库分层 Cloud Mirror（ADR-0002 ~ 0004）**：独立 `mobile/` 子工程，基于 Cloudflare Workers + D1 与 `Intl.Segmenter('zh')` 预分词 CJK FTS5，支持 Hot + Cold 全库分层浏览、按收藏数/点赞/浏览排序与断点续传灌库，桌面扩展作为唯一写源单向增量推送。
- **阅读与补全体验全面升级**：连续自动分批补全（单条限速 + 批间 8–15s 冷却 + 随时暂停 + 2 次 429 熔断）、居中展开阅读器、全帖多图键盘灯箱画廊、紧凑表格排版修复、`.modal` 弹窗主题对齐，以及 Chrome 扩展与 Mobile PWA 双端全新极光蓝紫图标。

### v2.1.0 核心升级亮点
- **X 文章与引用文章全文 + 配图无损抓取**：支持 Draft.js `content_state` 富文本（标题、引用、代码块、内嵌图片灯箱）解析；新增「X 文章 / 长推文 / 深度长Quote」独立视图、全库残缺体检与可续跑批量补全队列、以及可随时中断的停止补全控制。
- **6 万+ 大库丝滑性能**：Dexie v7 复合索引 + 轻量内存 Stub 缓存 + 游标增量 MiniSearch，同步不再反复重建全库索引；新增按年份子分类、每页 `30/50/100/200` 条切换与自动加载下一页、左右分栏拖拽调宽。
- **精准关键词搜索 + 全景高亮**：竞态中止防旧词覆盖、精确子串校验、`article_title` 与 `quoted.article_text` 入库索引，支持列表卡片、智能上下文命中预览与阅读抽屉全文 `<mark>` 高亮。
- **Antigravity 式划词引用 + 批注同步 Notion**：阅读抽屉划词浮动按钮，自选任意 Notion 数据库同步引用片段、批注与折叠原文。

### v2.0.0 核心升级亮点
- **热冷分离与零删除离线流水线**（`data-pipeline/`）：支持将 100MB+ 历史备份无损导入本地 SQLite + FTS5 冷库，经规则 + 本地 `bge-m3` 向量 + 可选本地 LLM 三级漏斗自动归类至 10 大领域文件夹，导出轻量精选热库（~22MB，体积瘦身 80%+）与分账号待清理队列，全程 100% 本机运行、绝不自动删除任何书签。
- **打开 x.com 无感自动增量同步**：自动识别当前登录 `@handle`，按冷却时间静默增量抓取新书签并在图标显示 `+N` 徽章，同时自动跳过冷库墓碑防回灌。
- **全新 Tailwind CSS v4 + Lucide 现代工作台**：左侧固定导航 + 中间卡片/表格/画廊视图 + 右侧细读抽屉 + `Cmd+K` 全局命令面板 + `J/K/Enter/X` 键盘流 + 每日 5 条旧书签唤醒 + 自包含离线 HTML 导出与 Notion 直推。
- **安全清理队列 & 残缺补全**：按收藏账号分组展示待审条目，仅针对当前登录账号手动限速执行取消收藏（随机延迟 + 每日上限 + 遇 429 自动熔断）；支持扫描并定向补抓截断长文、串推（Thread）与 `t.co` 短链。
- **For You 引擎 4 项核心缺陷修复 + Strike 无打扰默认**：修复点赞数解析与 Hybrid 高语义保底、将本地 Embedding 移出互斥锁、在 `CreateBookmark` 出队前二次原子校验每日上限、增加拟人化阅读停留与 150 条会话熔断；时间线 Mark 行与头像悬停卡默认关闭。

<details>
<summary><strong>English summary</strong></summary>

Chrome MV3 extension **X Toolkit v2.2.0**. A Readwise/Linear-inspired local knowledge workbench for 60,000+ X bookmarks with hot/cold architecture (`data-pipeline/` offline SQLite + local `bge-m3` funnel), silent auto-sync on opening `x.com`, offline structured **TLDR Patch** summaries, local-LLM **X Assistant** (LM Studio copilot, noise filter & pre-scroll brief), read-only Cloudflare Workers + D1 **Mobile Reader** PWA, full-text Chinese/English search with keyword highlighting, X Article full-body + image auto-batched repair, centered reader & multi-image lightbox, quote-to-Notion annotation, Daily Review, rate-limited Safe Cleanup Queue with cold tombstones, and self-contained HTML / Obsidian export. MIT License.

Step-by-step: [docs/USAGE.md](./docs/USAGE.md) · Develop: [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) · Offline Pipeline: [data-pipeline/README.md](./data-pipeline/README.md) · Contribute: [CONTRIBUTING.md](./CONTRIBUTING.md)

</details>

> ## ⚠️ 重要声明：未对真实 X 账号实测
>
> 开发环境无法登录 X，因此**从未对真实 X 接口、真实账号做过验证**。接口形状、默认 queryId、features 开关均来自公开资料和对 twillot 公开思路的阅读，可能已经过期。
>
> 已做的验证仅限：
>
> 1. 用手工构造的 fixture 做的单元测试（解析器、搜索、导出、同步引擎、HTTP 客户端等，`npm test`）；
> 2. `npm run e2e`：真实 Chrome 加载 `dist/` + **本地 Mock X 服务**（自签名 HTTPS，`--host-resolver-rules` 把 x.com 映射到本机），冒烟验证扩展自身流水线（凭证捕获、queryId 刷新、分页、429 退避、DNR 改写 Origin、UI 搜索等）。这证明「扩展代码按预期工作」，**不证明真实 X 会接受这些请求**。

**文档导航**

| 文档 | 内容 |
| --- | --- |
| [docs/USAGE.md](./docs/USAGE.md) | 逐步使用指南（安装、首次同步、发帖同步、搜索、导出、设置） |
| [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) | 开发命令、目录、架构落点、e2e |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | 贡献流程 |
| [LICENSE](./LICENSE) | MIT |

---

## 功能

| 功能 | 状态 |
| --- | --- |
| 全量 / 增量同步、断点续传、进度、暂停 / 继续 / 取消 | ✅ 单测 + Mock e2e |
| 按 @handle / 主页链接同步公开发帖 (UserTweets + cursor 翻页) | ✅ 单测；真实接口未验证 |
| 一键同步「我发过的全部帖子」（会话解析 screen_name → UserTweets） | ✅ 单测；真实接口未验证 |
| 发帖与书签分区（`source: timeline\|bookmark`，文件夹 `timeline:@handle`） | ✅ |
| 全量同步报告（内容分布 + Top 作者；完成后自动弹出，也可在「同步」页打开） | ✅ 单测 |
| X 风格深色/浅色主题（可切换，默认深色；设置页 + 列表工具栏） | ✅ |
| 书签列表页：表格列（#/用户/文件夹/帖子/媒体/浏览/转发/喜欢/回复/时间）、列显示开关与重置 | ✅ |
| 列表页筛选面板（日期快捷范围、最旧优先、文件夹/内容/帖子类型/@用户/可用性、标签复选框「任一」） | ✅ |
| 列表页导出面板（帖子|媒体、全部/已选、CSV/JSON/Markdown/PDF、自定义文件名；走现有 export/batch） | ✅ |
| 列表 Dexie/搜索分页（默认 50 行/页），不整库载入 | ✅ |
| 同步 X 书签文件夹（BookmarkFoldersSlice + BookmarkFolderTimeline） | ✅ 单测 + Mock e2e |
| 本地自建文件夹、重命名、删除、手动移动（可选推送到 X，实验性） | ✅ 本地逻辑已测；**推送到 X 未验证** |
| 保留已删除推文 / 已取消的书签（`status`: `active` / `tweet_deleted` / `unbookmarked`） | ✅ 单测 + e2e |
| 全文搜索（MiniSearch + `Intl.Segmenter('zh')`、前缀/模糊、相关性排序、高亮、分页） | ✅ 单测 + e2e |
| 查询语法 `from: since: until: folder: has:image/video/link/quote tag: is: source: "短语" -排除` | ✅ 单测 |
| 过滤面板（作者/日期/文件夹/媒体/标签/状态）+ 多种排序 | ✅ 手动构造 + e2e 部分 |
| 标签增删改（单条编辑、批量加/去、全局重命名/删除） | ✅ 单测 |
| 批量取消 X 书签（DeleteBookmark，默认二次确认，可选同时删本地） | ✅ Mock e2e；**真实接口未验证** |
| 导出 JSON / CSV（带 BOM）/ Markdown（单文件）/ Obsidian（zip，每条带 frontmatter 的 .md） | ✅ 单测 |
| 分批导出（默认每批 1000，可配置；优先一个总 zip 内含多批文件，每 10 批再拆 zip） | ✅ 单测 |
| PDF：打印友好页 + `window.print()`（另存为 PDF） | ⚠️ 已实现，未做自动化验证 |
| 媒体批量下载（`chrome.downloads`，图片取 `:orig`，视频取较高码率 mp4） | ⚠️ 文件名/URL 生成有单测；实际下载未验证 |
| AI 内容多标签（0.7.15）：OpenAI 兼容 endpoint；按主题打一个或多个标签；预览确认后才写入；可手动增删改；复选框为「或」、`tag:` 查询为「与」；中英提示词；本机 Ollama 可空 key | ✅ 提示词/解析/分批/合并/筛选单测；**未对真实 LLM 实测** |
| 更大的备份恢复（0.7.16）：设置页「从备份恢复」接受最大 512 MiB 的本机 JSON，包括大约 115 MB 的旧 bookmark-keeper 文件。超过上限仍拒绝。条数上限不变。不上传 | ✅ 大小门单测；**没有用真实大备份在真实 X 上验证** |
| 收藏账号标记（0.7.17）：同步前确认检测到的登录账号，或手选 / 手填 @handle。这次同步看到的书签标到该账号，列表徽章和「收藏账号」筛选列出它们。全量同步只取消「这个账号自己没再见到」的书签，不动其他账号。误标的用正确账号再全量同步会恢复 | ✅ 同步与取消标记单测；**没有在真实 X 上验证登录检测** |
| 书签页铺满窗口、可调字号（0.7.17）：选项页不再限 1280px，宽窗口右侧不再留空。设置里的界面字号默认 15（原来是 14），书签、列表、同步和弹窗一起变 | ✅ 字号档位单测；宽窗口布局用无头 Chrome 量过 |
| 按账号导出书签，书签页和列表页一键切换收藏账号（0.7.18）：设置 → 数据可以只导出一个收藏账号的书签库子集（含标签、文件夹和笔记），用「从备份恢复」合并回来。书签页和列表页的搜索栏下有「收藏账号」一排按钮：全部、每个 @handle、未知账号。它和筛选面板里的「收藏账号」是同一个条件，当前结果的导出跟着变。全量备份仍是整包替换 | ✅ 按账号过滤与合并恢复单测；账号切换在无头 Chrome 里点过；**没有在真实 X 上验证** |
| 线程抓取（TweetDetail，同作者自回复链；同步时可选开关，也可对选中项手动抓取） | ✅ 单测 + Mock e2e；真实响应结构未验证 |
| 设置页：主题、同步选项、页间延迟、中/英语言、LLM 配置、备份导入导出、清空数据 | ✅ |
| 侧边栏（sidePanel）+ popup + options 完整页 | ✅ 渲染冒烟 |
| 多账号书签归属（v0.5）：`accounts` 记录收藏者；删除只动当前登录账号；其他账号的帖子跳过 | ✅ 单测 |
| 库视图（v0.6）：侧栏、媒体画廊、按引用原文归组、重复项（不自动删除） | ✅ 归组单测；界面随构建 |
| 打击账本 / Strike Ledger：时间线标记、本地折叠、阈值、关键词黄标、可选 BYOK；静音/屏蔽走 X 菜单且默认关闭 | ✅ 账本纯逻辑单测；**菜单点击未对真实 X 验证** |
| 静音/屏蔽队列（0.7.1）：抖动、每日上限、可识别的限流退避、暂停/继续、失败重试；打击账本页的队列面板 | ✅ 队列纯逻辑单测；**菜单点击未对真实 X 验证** |
| 关键词包（0.7.2）：启用/停用、编辑、文本导入导出；从帖子「标记」或右键把选中词加入词库；可选命中记录。命中只出黄标 | ✅ 词库纯逻辑单测；**右键菜单未对真实 X 验证** |
| AI 建议蒸馏（0.7.3）：垃圾/营销建议可经确认存为短关键词或紧规则，一次写入所选词库。不自动记一笔，不批量请求模型 | ✅ 蒸馏纯逻辑单测；**建议芯片未对真实 X / 真实 LLM 验证** |
| 保护徽章 + 标签芯片（0.7.4）：已关注/白名单在时间线上显示保护徽章；已有标签显示成「垃圾×2」。点芯片打开标记 | ✅ 展示模型单测；**真实时间线注入未验证** |
| 已关注软保护（0.7.5）：关键词/黄标/AI 建议仍不自动入队；你手动记满阈值后按自动/确认/仅提示处理。白名单仍不自动入队。标记面板的排队静音/屏蔽对已关注账号可用 | ✅ 队列策略单测；**真实时间线注入未验证** |
| 书签库作者芯片（0.7.6）：常营销 / 常垃圾写在打击账本 `xsl` 的作者上。次数达到书签芯片阈值，或你在书签/时间线上手动标作者，已有和以后的书签都显示芯片。默认不记一笔、不静音、不屏蔽。搜索 `author:marketing` / `strike:spam` | ✅ 纯逻辑单测；**真实时间线与真实书签同步未验证** |
| 评论区扫描（0.7.7）：推文详情页的回复单独开关。沿用关键词包和黄色「可疑」，可确认记一笔。默认关闭；打开后默认折叠这一条或只提示。评论命中不自动静音/屏蔽。白名单不折叠，已关注不自动折叠也不自动入队。排队仍走标记里的 X 菜单 | ✅ 纯逻辑单测；**真实详情页注入未验证** |
| 误判反馈（0.7.8）：黄标或 AI 建议上点「不像 / Not spam」，本地停用命中的词，或按冷却天数降低敏感度；可选记下例外短语（仅该作者或任何作者）。不撤销已确认的记一笔，不静音、不屏蔽。设置里可查看并撤销。白名单仍是硬保护，已关注仍是软保护 | ✅ 纯逻辑单测；**真实时间线未验证** |
| 折叠条原因（0.7.9）：时间线本地折叠和评论区折叠的条上写出命中的词，或已有的「AI 建议垃圾 / 营销」。多条只留最主要的一条，其余 +N。点条展开，再点收起。选项「折叠条显示原因」默认开。不改记账、静音/屏蔽、白名单、已关注、误判 | ✅ 纯逻辑单测；**真实时间线未验证** |
| 社区名单（0.7.10）：可选。导入或订阅 JSON / 文本名单后自行打开。命中出黄色「可疑」，或按折叠策略折叠，条上可写「社区名单 · 名称」。不记 strike，不入静音/屏蔽队列，点黄标也不记账。白名单不折叠，已关注不折叠。订阅失败用上次缓存 | ✅ 纯逻辑单测；**真实时间线未验证** |
| 单规则入队（0.7.11）：词库里每一条规则有「可入队」，默认开。关掉后仍黄标、仍可折叠，但仅因这条记满的次数不进静音/屏蔽队列。其它可入队规则自己记满后仍按自动/确认/仅提示。白名单、已关注、社区名单不变 | ✅ 纯逻辑单测；**真实时间线未验证** |
| 标签效果（0.7.12）：每种内置或自定义标签可选芯片着色、无特殊效果、帖子轻描边或折叠条配色。默认是现在的芯片颜色。时间线、评论区和书签里的作者芯片读同一份设置。只改展示 | ✅ 纯逻辑单测；**真实时间线未验证** |
| 一键全量备份（0.7.13）：设置页导出一个本机 JSON，含打击账本、词库、误判、社区名单、静音/屏蔽队列和书签库。密钥默认不含。恢复前看摘要，确认后整包替换。不上传 | ✅ 纯逻辑与存储替换单测；**没有在真实 X 上验证** |
| 悬停浮卡（0.7.14）：时间线和评论区悬停头像或名字，看账本摘要、白名单/已关注，以及可选的近约 30 天原创帖付费合作占比。只读 UserTweets，本机缓存。拿不到字段就写「暂无法统计」。不记账、不入队、不静音、不屏蔽 | ✅ 抽样与浮卡文案单测；**没有在真实 X 上验证** |
| For You 自动筛选（M1–M4，未发布）：For You 时间线自动滚动、规则 + 向量混合打分（本地 bge-m3 画像）、分数徽章、低分折叠、自动收藏（默认进 `auto-foryou` 文件夹，每日上限试跑期 5 条）；离线验证给建议阈值；「不喜欢」调画像 + veto 14 天，不自动取消收藏，误藏在 For You 面板决策日志里手动撤销。Strike 记满的作者一票否决。默认关闭；**先离线验证、再小流量试跑** | ✅ 打分 / 画像 / 验证 / 反馈与 dispatch 单测（386 个）；**真实时间线与 CreateBookmark 未验证** |

---

## 安装

### 方式一：从源码构建

```bash
git clone <仓库 URL>   # 由维护者提供
cd bookmark-keeper
npm install
npm run build          # 类型检查 + 构建到 dist/
npm test               # 建议先跑通单元测试
```

1. 打开 `chrome://extensions`，开启右上角「开发者模式」；
2. 点击「加载已解压的扩展程序」，选择本项目的 **`dist/`** 目录（不是仓库根目录）；
3. 按下一节完成首次使用。

源码仓默认**不提交** `dist/`（见 `.gitignore`）。日常开发可用 `npm run dev`（`vite build --watch`），改完在扩展页点「重新加载」。

### 方式二：直接加载发布包中的 `dist/`

若你通过 **GitHub Releases**（或作者提供的 `bookmark-keeper.zip`）获得构建产物：

1. 解压 zip，确认内含 `dist/manifest.json`；
2. 同样在开发者模式下「加载已解压的扩展程序」→ 选择其中的 **`dist/`**。

### Releases 思路（维护者）

- **Git 仓库**：只提交源码与文档，忽略 `node_modules/`、`dist/`、`*.zip`、`.env*`。
- **GitHub Releases**：打 tag（如 `v0.2.0`）时附带 zip，内含源码 + 已构建的 `dist/`（仍排除 `node_modules`），方便用户免 Node 环境加载。
- 本仓库可用 `zip` 脚本或 CI 生成该产物；本地亦可参考文末「打包」说明。

可选：`npm run e2e` 需要本机 Chrome（`CHROME_BIN` 可指定路径）和 `openssl`，会启动本地 Mock X 做冒烟测试。

---

## 打击账本 / Strike Ledger

在 x.com 时间线上给账号记垃圾 / 营销次数，达到你设的阈值后按自动 / 确认 / 仅提示处理；本地折叠，不自动静音或屏蔽。静音/屏蔽默认关闭，打开后只进本地队列，再由时间线逐条点 X 自己的“更多”菜单执行，不是官方 API。

关键词命中只出黄色“可疑”，不自动记一笔；AI 建议可选，需自带 key；白名单是硬保护，已关注是软保护；悬停头像或名字可看只读摘要；一键全量备份在设置页，密钥默认不写进文件。

每个版本的详细步骤、验证方法和注意事项见 [docs/USAGE.md](./docs/USAGE.md)，这里不再逐版本重复。

---

## 首次使用

1. **在同一 Chrome 配置中登录** <https://x.com>；
2. 打开 <https://x.com/i/bookmarks> 并**刷新一次**，让扩展从页面自己的 GraphQL 请求中捕获 Bearer / csrf / uuid / txn-id，并学习 queryId（**切勿**手动复制 cookie/token 到任何地方）；
3. 点击扩展图标打开 popup，或打开侧边栏 / 选项页 → **同步**；
4. 先点 **增量同步** 试跑；需要完整库与「已取消书签」检测时再用 **全量同步**（会有确认提示）。

详细逐步说明（含排错）：[docs/USAGE.md](./docs/USAGE.md)。

---

## 发帖同步（handle / 我的发帖）

在同步页的「公开发帖」面板：

- 输入 `@handle` 或 `https://x.com/xxx` → **同步此账号**（UserTweets + cursor 翻页）；
- 或点 **同步我的发帖**（从当前会话解析 screen_name 再拉 UserTweets）。

写入本地时 `source: timeline`，文件夹为 `timeline:@handle`，与书签分区；搜索可用 `source:timeline` / `folder:timeline:@handle`。若同 `tweet_id` 已是书签则不降级。

**强烈建议**：页间延迟调大（如 3–8 秒）、先少量试跑、不要并行多开。连续翻页极易限流，极端情况下有账号风险。接口形状未经真实验证。

---

## 搜索语法

词间默认 AND。示例：

| 语法 | 示例 |
| --- | --- |
| 关键词 / 短语 / 排除 | `rust async` · `"精确短语"` · `-广告` |
| 作者 | `from:alice` |
| 日期 | `since:2024-01-01` `until:2024-06-30`（亦支持 `YYYY-MM` / `YYYY`） |
| 文件夹 | `folder:"My Folder"` · `folder:none` |
| 媒体等 | `has:image` `has:video` `has:link` `has:quote` `has:media` |
| 标签 / 状态 / 来源 | `tag:todo` · `tag:none` · `is:active\|deleted\|unbookmarked` · `source:bookmark\|timeline` |

多个 `tag:` 是 AND（必须同时有这些标签）。`tag:none` 表示还没有标签。列表和书签页的标签复选框是 OR（有其中任一即可），再和搜索语法 AND。其它过滤面板条件仍与语法 AND。排序可选相关性 / 收藏时间 / 发布时间 / 点赞 / 浏览量等。

---

## 分批导出

大数据量时请勿指望「一次导出整库到单个巨大文件」：

- 书签页导出菜单：**分批导出当前结果 / 全库**（JSON / CSV / Markdown / Obsidian）；
- 批次大小在工具栏或**设置 → 导出每批条数**配置（默认 **1000**，约 100–10000）；
- 优先打成**一个总 zip**（内含 `bookmarks_001_of_059_00001-01000.json` 等及 `.meta.json`）；超过约 10 批再拆多个 zip；
- 过程显示「正在导出第 x/y 批」。

另支持单次：JSON / CSV / Markdown / Obsidian zip / 打印 PDF / 媒体下载。这些是帖子摘出，不能恢复扩展。换机请用设置页的**一键全量备份**（会读全库，大库请等待完成）。

---

## 设置

选项页可配置：

- 是否同步 X 书签文件夹、是否标记已删除/已取消、同步时抓线程、实验性「推文件夹到 X」、批量取消二次确认；
- 页间延迟 min/max、每页条数、导出批次、界面中/英；
- LLM：OpenAI 兼容 endpoint、API Key（仅存本机 `chrome.storage.local`，全量备份默认不含）、模型、批次与间隔、是否允许新标签。云端需要 Key 才显示「AI 打标签」。本机 Ollama 示例：`http://127.0.0.1:11434/v1`，模型如 `qwen2.5:7b`，Key 可留空或填任意占位符（空 key 不发送 `Authorization`）。保存或运行时会申请该来源的可选主机权限（manifest 已声明 `http://*/*` 与 `https://*/*`）。这把 key 与打击账本 `xslSecret` 分开。
- 一键全量备份（本机 JSON，整包替换；密钥默认不含）、按一个收藏账号导出书签库子集（可再合并回来）、清空本地书签库。

---

## 大数据量说明

此前侧边栏/书签库在约 5–6 万条时会卡住：根因是打开 UI 时 `getAllPosts()`（`db.posts.toArray()`）整库入内存再同步建 MiniSearch。

**当前策略：**

1. **打开即显**：只读 count、文件夹/标签名；列表 Dexie 索引分页（默认每页约 40）；缩略图 `loading="lazy"`。
2. **空查询/仅过滤**：`orderBy` + `offset/limit`，或先用索引缩小范围。
3. **全文搜索**：优先加载 IndexedDB 中持久化的 MiniSearch；否则后台分批建索引并显示进度，浏览不阻塞。
4. **同步中**：`dbVersion` 触发的 reload 节流，避免反复全量重建。
5. **文件夹/标签 count**：`where(...).count()` / `uniqueKeys()`，避免全表 `toArray`。
6. **分批导出**：见上一节。

### 升级

1. `npm run build`（或使用发布 zip 内 `dist/`）；
2. `chrome://extensions` → 「重新加载」；
3. 库名 `bookmark-keeper` 不变则 **IndexedDB 保留**（如 schema v3 增加 `source`；旧书签缺省为 `bookmark`）。一般无需重新全量同步。

### 已知限制

- 索引未建完前关键字搜索可能走分批子串扫描，首次较慢；
- 「选择全部结果」在超大匹配集上以当前页为主，避免一次勾选数万 id；请用分批导出；
- 备份导出仍读全库；持久化 MiniSearch 占额外空间，清空数据时一并清除。

---

## 架构

```mermaid
flowchart LR
  subgraph Browser["Chrome (用户已登录 x.com)"]
    XTab["x.com 页面<br/>自己发 GraphQL 请求"]
  end

  subgraph BG["Service Worker (src/background)"]
    AC["auth-capture<br/>webRequest.onSendHeaders<br/>抓 Bearer / csrf / uuid / txn-id<br/>学习 queryId"]
    DNR["dnr<br/>declarativeNetRequest<br/>Origin/Referer → x.com"]
    QID["queryids<br/>学到的 > bundle 扫描 > 默认值"]
    SE["sync-engine / timeline-engine<br/>书签或 UserTweets<br/>暂停/取消/断点/429 退避"]
    ACT["actions<br/>批量取消书签 / 推文件夹 / 抓线程"]
    MSG["messaging<br/>runtime.onMessage 路由"]
  end

  subgraph API["src/api"]
    CL["client<br/>fetch + credentials:include<br/>15s 超时 / 限流头 / 404 刷新 queryId<br/>400 补 features"]
    PA["parser (纯函数)<br/>GraphQL JSON → Post"]
    DISC["queryid-discovery<br/>扫 x.com JS bundle"]
  end

  DB[("IndexedDB (Dexie)<br/>posts / folders")]
  ST[("chrome.storage.local<br/>auth / settings / progress / queryIds")]

  subgraph UI["src/ui (React)"]
    OPT["options 完整页"]
    SP["sidePanel"]
    POP["popup"]
    PR["print (PDF)"]
  end

  SRCH["src/search<br/>MiniSearch + Intl.Segmenter<br/>query-parser / highlight"]
  EXP["src/export<br/>json / csv / md / obsidian zip / media"]
  AI["src/ai<br/>OpenAI 兼容归类"]

  XTab -- 请求头/URL --> AC --> ST
  MSG --> SE --> CL --> PA --> DB
  CL -. 404/400 .-> QID --> DISC
  CL --> X[("x.com/i/api/graphql")]
  DNR -. 改写请求头 .-> X
  SE --> ST
  ACT --> CL
  UI -- sendMessage --> MSG
  UI -- 直接读写 --> DB
  UI -- storage.onChanged --> ST
  OPT & SP --> SRCH
  OPT & SP --> EXP
  OPT & SP --> AI
  PR --> DB
```

### 关键设计

- **鉴权**：不用 X 官方付费 API。`webRequest.onSendHeaders` 监听 x.com 页面自己发出的 `/i/api/graphql/*`（忽略扩展自己的请求），抓取 `authorization`、`x-csrf-token`、`x-client-uuid`、`x-client-transaction-id` 存 `chrome.storage.local`；后续 `fetch(..., { credentials: 'include' })` 带 cookie，并附 `X-Twitter-Auth-Type: OAuth2Session`、`X-Twitter-Active-User: yes`。`declarativeNetRequest` 仅对「扩展发起 → x.com/i/api/」改写 `Origin`/`Referer` 为 `https://x.com`。
- **queryId 失效兜底**：页面学习优先；404/400（unknown query）时从书签页 HTML → `abs.twimg.com` JS bundle 扫描 `queryId`+operationName，更新后重试；仍失败报 `query_id`。同步页可手动「重新扫描」。默认值写在 `src/api/endpoints.ts`。
- **features 兜底**：400 且报 `features cannot be null: a, b` 时自动补 `false` 并记住。
- **分页与断点**：解析 `TimelineAddEntries` 的 Bottom cursor；游标写入进度，取消/出错/SW 回收后可同 `run_id` 续传。增量同步遇到已存在且 active 的书签后，本页处理完即停。
- **限流**：读 `X-Rate-Limit-*`；429 按 Reset 等待（期间保活 + `chrome.alarms`）；页间随机延迟可配；403/401 视为鉴权问题；15s 超时，网络错误退避重试。
- **保留已删除**：tombstone → `tweet_deleted`；**仅完整全量成功结束后**，本次未见的 active → `unbookmarked`（抓取数异常偏少则跳过标记）。本地不丢弃；再现则恢复 `active`。
- **存储**：Dexie `posts` / `folders` / `searchMeta`；schema v3 增加 `source`（`bookmark`|`timeline`）。
- **搜索**：打开 UI **不再**全库 `toArray()`；空查询索引分页；有关键字时优先持久化 MiniSearch，否则 idle 分批建索引。
- **多入口构建**：手写 manifest + Vite（background → `background.js`；四个 HTML 入口）。不依赖 crxjs。

更细的目录说明见 [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)。

---

## 风险与免责

1. **X 内部接口随时变动**：`/i/api/graphql/*` 非公开；queryId、features、响应结构都会变 → 404 / 400 /「无法识别响应结构」。
2. **queryId 失效**：① 打开书签页并刷新；② 同步页「从 x.com 脚本重新扫描」；③ 仍不行则更新 `DEFAULT_QUERY_IDS` 并重新构建。
3. **`x-client-transaction-id` 重放**：扩展复用最近捕获值，将来可能被拒绝（403/400）。
4. **服务条款与账号风险**：自动化访问内部接口**可能违反 X ToS**，存在限流、临时锁定或账号受限风险。请自行评估；保持默认或更大延迟，避免频繁全量与多处并行同步。
5. **文件夹推送、批量取消书签**等 mutation 未经真实验证；取消 X 端书签不可撤销（本地默认仍保留记录）。
6. Chrome 回收 service worker 时，进行中同步会标为暂停，可「继续」断点恢复。
7. 数据存本机 IndexedDB；清浏览器数据/卸载扩展会丢失，请定期「备份导出」。
8. **UserTweets 翻页账号风险**：连续请求极易限流，极端情况下锁号/封号。调大延迟、用小号、先试几页；与书签同步共用鉴权会话。
9. **UserByScreenName / account/settings**：解析 handle 与当前账号依赖未公开/半公开接口，形状可能变化。

**免责声明**：本软件按「现状」提供，作者与贡献者不对账号处罚、数据丢失、接口失效或任何间接损失负责。使用即表示你已阅读并自行承担风险。

---

## 与 twillot 的差异

| 项目 | twillot | X Toolkit |
| --- | --- | --- |
| 范围 | 书签 + 自己的 post/likes/following、发布、授权/付费 | **书签 + 可选 UserTweets 公开发帖**；无授权/付费墙/多账号 |
| 搜索 | 子串匹配 | MiniSearch + `Intl.Segmenter('zh')`、相关性、前缀/模糊、查询语法、高亮 |
| 构建/UI | 自有 monorepo | Vite 多入口 + 手写 manifest，React，sidePanel + options + popup |
| queryId | 写死 | 页面学习 + bundle 扫描 + 默认值三级兜底，404/400 自动恢复 |
| 同步 | — | 断点续传、暂停/取消、429 按 Reset 退避、已取消/已删除标记保留 |
| 导出 | — | JSON/CSV/Markdown/Obsidian zip / 打印 PDF / 媒体下载 / **分批导出** |
| AI | — | 自配 OpenAI 兼容 LLM（含本机 Ollama）按内容打多个标签，预览确认后应用 |
| 测试 | — | vitest 单测 + Mock X 端到端冒烟 |
| 代码 / 许可 | MPL-2.0 | **全部重写**；本项目 **MIT** |

---

## 开发

```bash
npm install
npm run typecheck
npm test
npm run build        # → dist/
npm run dev          # vite build --watch
npm run e2e          # 需先 build；本机 Chrome + openssl
```

详见 [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) 与 [CONTRIBUTING.md](./CONTRIBUTING.md)。

**请勿**在仓库、Issue、测试夹具中提交真实 cookie、token、API Key 或个人书签数据。

---

## 许可证

[MIT](./LICENSE) — Copyright (c) 2026 X Toolkit contributors / applepiemj。
