# X Toolkit Mobile Reader (PWA + Cloudflare Workers & D1)

免费、永不过期的 iPhone / Android 个人书签阅读端，由你个人名下的 **Cloudflare Workers + D1 SQLite** 私有云端镜像（**Cloud Mirror**）驱动。

> 架构决策详见：[ADR-0002](../docs/adr/0002-mobile-reader-pwa-cloudflare-mirror.md) 与 [ADR-0003](../docs/adr/0003-d1-pretokenized-cjk-fts5.md)

---

## 1. 首次免费部署步骤（约 3 分钟）

> 前提：拥有一个免费的 [Cloudflare](https://dash.cloudflare.com/) 账号（无需绑卡即可用免费额度：D1 5 GB 存储 + Workers 每日 10 万次请求）。

### 第 1 步：安装依赖并登录 Wrangler
```bash
cd mobile
npm install
npx wrangler login
```

### 第 2 步：创建个人 D1 数据库并写入 `database_id`
```bash
cp wrangler.toml.example wrangler.toml
npx wrangler d1 create x-toolkit-mirror
```
把终端输出的 `database_id` 填入 `mobile/wrangler.toml`（该文件已被 `.gitignore` 屏蔽，不入 Git）中的 `database_id = "..."`，然后执行远程建表迁移：
```bash
npm run db:migrate:remote
```

### 第 3 步：设置私有鉴权密钥（永不写入 Git）
```bash
# 1) 手机端打开网站时的个人访问口令（支持 iPhone Face ID 自动填充）
npx wrangler secret put READER_PASSPHRASE

# 2) 桌面 Chrome 扩展写入专用 Sync API Key（建议生成 32 位随机串）
npx wrangler secret put SYNC_API_KEY

# 3) Cookie 签名密钥（任意高强度随机串）
npx wrangler secret put SESSION_SECRET
```
> 提示：可用 `openssl rand -hex 24` 快速生成随机高强度密钥。

### 第 4 步：一键构建并发布
```bash
npm run deploy
```
部署完成后终端会打印你的专属地址，例如：
`https://x-toolkit-mobile.<你的子域>.workers.dev`

---

## 2. 一次性灌入现有 1.9 万条精选热库（~30–60 秒）

把本地的 `hot_library_backup.json`（以及可选的 `tldr_patch.json` / `tldr_checkpoint.jsonl`）直接高速灌进云端 D1：

```bash
cd mobile
node scripts/seed-from-backup.mjs \
  --backup ../data_sandbox/out/hot_library_backup.json \
  --tldr ../data_sandbox/out/tldr_patch.json \
  --endpoint https://x-toolkit-mobile.<你的子域>.workers.dev \
  --key "<你设置的 SYNC_API_KEY>"
```
> 可先加 `--dry-run` 预检合格条数与 TLDR 覆盖率。

---

## 3. 配置桌面 Chrome 扩展自动增量同步

1. 在仓库根目录执行 `npm run build`，在 Chrome `chrome://extensions` 重新加载扩展 `dist/`。
2. 打开扩展 **设置 → 手机端云同步**：
   - 勾选 **启用云端镜像单向同步** 与 **自动增量推送**。
   - 填入你的 Worker 地址与 `SYNC_API_KEY`。
   - 点击 **测试连接** → **保存设置**。
3. 此后你在桌面刷 X 增量抓取新书签、导入 **TLDR Patch**、编辑 **Note**、修改分类/标签或删除书签，扩展都会自动 8 秒防抖合并推送至云端，失败自动保留队列重试。

---

## 4. 在 iPhone 上免费安装为全屏 App（永不过期）

1. 在 iPhone 上用 **Safari** 打开你的 Worker 地址。
2. 输入 `READER_PASSPHRASE` 解锁（点按 iOS 提示保存到「密码」，以后 Face ID 自动填充；Cookie 90 天自动续期，基本免重复登录）。
3. 点击 Safari 底部 **分享按钮** → **添加到主屏幕** → 点击 **添加**。
4. 之后直接点主屏幕图标即可全屏像原生 App 一样秒开阅读！

---

## 5. 本地联调命令

```bash
cd mobile
# 1) 本地初始化 D1
npm run db:migrate:local

# 2) 创建本地调试密钥（.dev.vars 已被 .gitignore 屏蔽）
cat <<'EOF' > .dev.vars
READER_PASSPHRASE=demo-pass
SYNC_API_KEY=demo-sync-key
SESSION_SECRET=demo-session-secret
EOF

# 3) 构建前端并启动本地 Worker (http://127.0.0.1:8787)
npm run build:web && npm run dev:worker
```
