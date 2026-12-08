# AGENTS.md — X Toolkit v2.0（X bookmarks exten）

> 本文件供 **T3 Code / Antigravity / Codex / Claude Code / Gemini CLI** 在每次新会话自动加载。

## 1. 新账号 / 新会话接手强制流程（首次只读门禁）

在修改任何代码或配置前，必须严格完成以下 3 步：
1. **必读核心文档**：先读 `HANDOFF.md`、`SOP.md`、`project-meta.json`、`GLOSSARY.md` 与 `知识库目录.md`。
2. **机器核验当前状态**：运行 `git status -sb` 与 `git log -n 5 --oneline` 确认当前分支（如 `refactor/v2`）与未提交改动。
3. **只读复述 4 要点后再动工**：用简体中文大白话汇报现状与目标、绝对红线与避坑、核查到的磁盘真实状态、下一步计划，**等 Jason 确认后再动手改文件**。

## 2. 项目绝对红线（严禁触犯）

1. **绝不自动删除书签**：所有清洗流水线（`data-pipeline/`）100% 本地运行且零自动删除；取消 X 书签必须经人工复核清单后，在当前登录账号下限速手动触发。
2. **隐私数据严禁入 Git**：`data_sandbox/` 存放个人真实书签备份与 SQLite 冷库，严禁取消 `.gitignore` 屏蔽、打印明文或推送到 GitHub。
3. **严禁硬编码 Cookie / Token**：扩展应从浏览器打开 `x.com/i/bookmarks` 的自有请求中自动捕获会话凭证，禁止在代码、日志或文档里写入任何 X Cookie。
4. **禁止盲目扩大范围**：当前第一优先级是「真机验收 → 提交发版 → 对外发布」，切忌在发版前继续堆砌新功能。
5. **改动验证门禁**：改动扩展代码后必须运行 `npm test` 与 `npm run build` 验证通过。

## 3. 突然失权 / 断电自动抢救

当任意 Antigravity Gemini 账号突然 429 或失权、来不及更新交接文档时，直接在终端运行：
```bash
python3 "/Users/shunjiemao/Documents/AGY Project/Jason全项目管理页/tools/rescue_transcript.py" \
  --project "X bookmarks exten" --pick 1
```
生成脱敏 `RESCUE_PACKET.md` 后切到副号新开干净线程读取并恢复即可。

## 4. 沟通与收尾规范

- **极简决策简报协议（必选）**：每次阶段性完成、汇报进度或需用户拍板时，回复最顶部先给不超过 5 行的 `【决策简报】`（含 **刚完成** / **待拍板（选项 A / B + AI 推荐项与 1 句理由）** / **不可逆风险**）；冗长的 `git status`、改动清单、测试日志一律放在 `---` 下方并用 `<details><summary>展开详情...</summary>...</details>` 折叠。
- 简体中文大白话，自然保留英文术语，零客套，直接指出潜在隐患。
- 每次阶段完成或额度低于 10% 时，同步更新 `HANDOFF.md` 与 `project-meta.json`，并做一次干净的 `git commit` 留回滚点。
