---
status: accepted
---

# Read-Only Mobile Reader PWA Backed by a Cloudflare Workers + D1 Cloud Mirror

To allow seamless, zero-cost bookmark reading on iPhone (and Android) without keeping the desktop Mac awake, the **Mobile Reader** will be built as a Progressive Web App (PWA) hosted on Cloudflare Workers alongside a private Cloudflare D1 (SQLite) **Cloud Mirror** of the **Hot Library**. The desktop Chrome extension remains the sole source of truth and pushes incremental changes one-way to the **Cloud Mirror**.

## Considered Options

- **iOS TestFlight / Native App / Free Sideloading**: Rejected because TestFlight requires a paid \$99/year Apple Developer membership and expires builds every 90 days (plus Xcode is not installed locally), while free Apple ID sideloading expires every 7 days.
- **Self-hosted Mac server + Tailscale / Cloudflare Tunnel**: Rejected because mobile access would depend on the Mac staying awake and online.
- **Supabase Free Tier + Vercel**: Rejected because Supabase pauses free projects after 7 days of inactivity and splits frontend and backend across two platforms.
- **Full-library client-side IndexedDB sync (~63 MB JSON)**: Rejected in favor of server-side D1 queries + lightweight PWA offline reading cache to ensure instant mobile startup, lower memory usage, and immunity to iOS PWA cache eviction.
- **Two-way mobile editing in v1**: Deferred to eliminate write-conflict complexity around **Notes**, **Locked TLDRs**, and folder/tag edits before the core reading loop is proven.

## Consequences

- **Zero ongoing cost and zero expiry** on iPhone via Safari "Add to Home Screen", while remaining trivially wrappable for Android if ever desired.
- **Monorepo isolation**: The Worker API, D1 schema, and Mobile Reader PWA live under a dedicated `mobile/` subdirectory that shares `Post` / `PostTldr` types and tokenization contracts with the extension while keeping Chrome extension builds (`npm run build`) and cloud deployments completely isolated.
- **Strict security and sync boundaries**: Mobile read access uses a personal passphrase exchanging for a long-lived HttpOnly cookie, while desktop write access uses an independent Sync API Key; neither secret nor private bookmark data is ever committed to Git. Desktop live sync pushes only active `source === 'bookmark'` **Hot Library** items (with debounced incremental pushes, offline retry queue, and mirrored deletions); `timeline:@handle` posts, Strike Ledger, and credentials never upload. *(Scope extended by [ADR-0004](./0004-layered-full-library-cloud-mirror.md) to optionally host a static `cold` layer of **Cold Archive** `tier:B` items alongside the live `hot` layer in the **Cloud Mirror**.)*
- **Direct media loading & default domain**: The PWA launches on free `*.workers.dev` (upgradable to a custom domain anytime) and loads X media URLs directly from the client rather than proxying images/videos through the Worker, preserving free-tier request quotas.
