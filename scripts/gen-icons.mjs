// 双端高精图标生成器
// - Chrome 扩展：方案 1 颜色翻转（极光蓝紫超椭圆底 + 纯白圆润书签 + 蓝紫四芒星，真透明四角，浅/深工具栏通吃）
// - Mobile Reader PWA：方案 A 星芒切口（全出血陶瓷白底 + 极光蓝紫书签 + 纯白四芒星，贴近 Gemini / Google iOS 风格）
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Chrome 扩展主矢量（透明四角 + 极光蓝紫超椭圆底 + 纯白圆润书签 + 蓝紫四芒星）
const EXT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="8%" y1="6%" x2="92%" y2="94%">
      <stop offset="0%" stop-color="#38BDF8" />
      <stop offset="48%" stop-color="#3B82F6" />
      <stop offset="100%" stop-color="#7C3AED" />
    </linearGradient>
    <radialGradient id="gl" cx="28%" cy="18%" r="68%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.34" />
      <stop offset="55%" stop-color="#FFFFFF" stop-opacity="0.04" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
    </radialGradient>
    <filter id="sh" x="-15%" y="-10%" width="130%" height="130%">
      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#1E1B4B" flood-opacity="0.22" />
    </filter>
  </defs>
  <rect x="20" y="20" width="472" height="472" rx="118" fill="url(#bg)" />
  <rect x="20" y="20" width="472" height="472" rx="118" fill="url(#gl)" />
  <g filter="url(#sh)">
    <path d="M192 108 H320 C354 108 376 130 376 164 V372 C376 396 349 409 330 395 L270 351 C261 344 251 344 242 351 L182 395 C163 409 136 396 136 372 V164 C136 130 158 108 192 108 Z" fill="#FFFFFF" />
  </g>
  <path d="M256 154 C261 200 278 217 324 222 C278 227 261 244 256 290 C251 244 234 227 188 222 C234 217 251 200 256 154 Z" fill="url(#bg)" />
</svg>
`

// Mobile Reader PWA 主矢量（全出血陶瓷白底，无透明四角，适配 iOS 自动超椭圆裁切）
const MOBILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" />
      <stop offset="100%" stop-color="#F1F5FB" />
    </linearGradient>
    <linearGradient id="bm" x1="12%" y1="6%" x2="88%" y2="94%">
      <stop offset="0%" stop-color="#38BDF8" />
      <stop offset="48%" stop-color="#3B82F6" />
      <stop offset="100%" stop-color="#7C3AED" />
    </linearGradient>
    <radialGradient id="gl" cx="30%" cy="18%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.34" />
      <stop offset="55%" stop-color="#FFFFFF" stop-opacity="0.04" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
    </radialGradient>
    <filter id="sh" x="-15%" y="-10%" width="130%" height="130%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#3B5BDB" flood-opacity="0.22" />
    </filter>
  </defs>
  <rect width="512" height="512" fill="url(#bg)" />
  <g filter="url(#sh)">
    <path d="M188 100 H324 C362 100 384 122 384 160 V376 C384 402 356 416 335 401 L272 356 C262 349 250 349 240 356 L177 401 C156 416 128 402 128 376 V160 C128 122 150 100 188 100 Z" fill="url(#bm)" />
    <path d="M188 100 H324 C362 100 384 122 384 160 V376 C384 402 356 416 335 401 L272 356 C262 349 250 349 240 356 L177 401 C156 416 128 402 128 376 V160 C128 122 150 100 188 100 Z" fill="url(#gl)" />
  </g>
  <path d="M256 154 C260 202 278 220 326 224 C278 228 260 246 256 294 C252 246 234 228 186 224 C234 220 252 202 256 154 Z" fill="#FFFFFF" />
</svg>
`

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

function renderSvgToPngs(svgContent, targets) {
  const workDir = mkdtempSync(join(tmpdir(), 'x-toolkit-icon-'))
  try {
    const htmlPath = join(workDir, 'render.html')
    const masterPng = join(workDir, 'master.png')
    const html = `<!doctype html><html><head><style>
      html,body{margin:0;padding:0;width:512px;height:512px;overflow:hidden;background:transparent;}
      svg{display:block;width:512px;height:512px;}
    </style></head><body>${svgContent}</body></html>`
    writeFileSync(htmlPath, html)

    if (existsSync(CHROME_BIN)) {
      // 使用 Chromium 真矢量引擎 + 2x 超采样（1024×1024）导出真 Alpha 透明通道 PNG
      execFileSync(
        CHROME_BIN,
        [
          '--headless=new',
          '--disable-gpu',
          '--hide-scrollbars',
          '--default-background-color=00000000',
          '--force-device-scale-factor=2',
          '--window-size=512,512',
          `--screenshot=${masterPng}`,
          `file://${htmlPath}`,
        ],
        { stdio: 'ignore' }
      )
    } else {
      throw new Error('Google Chrome not found at ' + CHROME_BIN)
    }

    for (const { size, out } of targets) {
      copyFileSync(masterPng, out)
      execFileSync('/usr/bin/sips', ['-z', String(size), String(size), out], {
        stdio: 'ignore',
      })
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

mkdirSync('public/icons', { recursive: true })
mkdirSync('mobile/public/icons', { recursive: true })

writeFileSync('public/icons/icon.svg', EXT_SVG)
writeFileSync('mobile/public/icons/icon.svg', MOBILE_SVG)

renderSvgToPngs(EXT_SVG, [
  { size: 16, out: 'public/icons/icon16.png' },
  { size: 32, out: 'public/icons/icon32.png' },
  { size: 48, out: 'public/icons/icon48.png' },
  { size: 128, out: 'public/icons/icon128.png' },
])

renderSvgToPngs(MOBILE_SVG, [
  { size: 128, out: 'mobile/public/icons/icon-128.png' },
  { size: 180, out: 'mobile/public/icons/apple-touch-icon.png' },
  { size: 192, out: 'mobile/public/icons/icon-192.png' },
  { size: 512, out: 'mobile/public/icons/icon-512.png' },
])

console.log('Generated Chrome extension (inverted, true-alpha) & Mobile Reader icons successfully.')
