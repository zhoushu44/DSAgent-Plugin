/**
 * publish-by-copy.mjs — 拼多多主发布路径：复制本店商品 → 改包 → 提交
 *
 * ═══════════════════════════════════════════════════════════════════
 *  这是拼多多上架的【首选】方式。核心思路：
 *    不从空白发布页走，而是「复制本店已有商品」，再改 SKU / 标题 / 图 / 价格。
 *
 *  为什么这样做：
 *    ① 免选类目        —— 类目跟着源商品走
 *    ② 免填属性        —— 属性结构继承源商品
 *    ③ 免填品牌        —— 品牌继承源商品（解决 brand_limit=true 类目的必填问题）
 *    ④ 快              —— 复制 1-3 秒，全流程 40-90 秒
 *    ⑤ 通用            —— 不限于某个类目，店里有什么类目就能发什么类目
 *
 * ═══════════════════════════════════════════════════════════════════
 *  使用前提（缺一不可）
 *    ① 本店必须已有【同类目】商品作为复制源
 *       跨店复制会报「该商品不属于该店铺」
 *    ② 源商品复制一次后会被锁，再复制报 600102「该商品已被新建过,请勿连续新建」
 *       → 需轮换多个源商品
 *    ③ 账号需已登录拼多多商家后台（浏览器 profile 有效）
 *
 * ═══════════════════════════════════════════════════════════════════
 *  用法
 *    # 1. 列出本店可用的复制源（按类目筛）
 *    node publish-by-copy.mjs --shop <shopKey> --list [--catId 16675]
 *
 *    # 2. 预览（不写任何数据）
 *    node publish-by-copy.mjs --shop <shopKey> --product p.json --source <goodsId> --dry
 *
 *    # 3. 真实发布（L2，需用户确认）
 *    node publish-by-copy.mjs --shop <shopKey> --product p.json --source <goodsId> --confirm
 *
 * ═══════════════════════════════════════════════════════════════════
 *  商品 JSON（product）
 *    {
 *      "title":     "≤30 汉字 / 60 字符",       ← 超长会被平台拦（错误：商品标题最多填写30个汉字）
 *      "images":    ["本地绝对路径", ...],        ← 1~5 张，可选；不传则沿用源商品图
 *      "price":     "参考价",                     ← 可选，默认取 SKU 最大单买价 + 1
 *      "stock":     "默认库存",
 *      "specs": [                                 ← 规格维度，1~2 维
 *        { "name": "款式", "values": [{"value":"A"},{"value":"B"}] }
 *      ],
 *      "skus": [                                  ← SKU 行，需覆盖全部维度
 *        { "specs": {"款式":"A"}, "price":"19.9", "stock":"100", "itemNo":"A1" }
 *      ]
 *    }
 *
 * ═══════════════════════════════════════════════════════════════════
 *  实测记录（2026-11）
 *    门贴（空空商行 cat 9683）: 1维1值 / 1维3值 / 2维2×2 / 2维3×3 全部成功，最快 3 秒
 *    纸杯（爱绿森 cat 16675）: 1维2值 / 2维2×2 成功（页面提交路径）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN = path.resolve(__dirname, '..', '..', '..')

const argv = process.argv.slice(2)
const arg = (n, d = '') => { const i = argv.indexOf(`--${n}`); return i >= 0 ? String(argv[i + 1] ?? d) : d }
const has = n => argv.includes(`--${n}`)

const shopKey = arg('shop', '')
const productFile = arg('product', '')
const sourceId = Number(arg('source', '0'))
const catId = Number(arg('catId', '0'))
const LIST = has('list')
const DRY = has('dry')
const CONFIRM = has('confirm')

if (!shopKey) { console.error('❌ 必须传 --shop <shopKey>'); process.exit(1) }
const PROFILE = path.join(os.homedir(), '.dsh', 'browser-profiles', 'accounts', shopKey)

const LOGPATH = path.join(__dirname, '..', '..', '..', 'artifacts', 'pdd-publish-by-copy', `run-${Date.now()}.log`)
const lines = []
const log = (...a) => {
  const s = `[${new Date().toISOString().slice(11, 19)}] ` + a.join(' ')
  console.log(s); lines.push(s)
  try { fs.mkdirSync(path.dirname(LOGPATH), { recursive: true }); fs.writeFileSync(LOGPATH, lines.join('\n')) } catch { }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

const { default: puppeteer } = await import(pathToFileURL(`${PLUGIN}/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js`).href)
const hook = await import(pathToFileURL(`${PLUGIN}/skills/_shared/pdd-shadow-hook.mjs`).href).catch(() => null)
const antiban = await import(pathToFileURL(`${PLUGIN}/skills/_shared/pdd-antiban.mjs`).href).catch(() => null)

// ★ --cdp <port>：直接连已经开着的浏览器（profile 被别的进程锁住时唯一可行的方式）
const CDP_PORT = arg('cdp', '')
const browser = CDP_PORT
  ? await puppeteer.connect({
      browserURL: `http://127.0.0.1:${CDP_PORT}`,
      defaultViewport: null, protocolTimeout: 600000,
    })
  : await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: false, userDataDir: PROFILE, defaultViewport: null,
  args: [
    '--no-sandbox', '--disable-blink-features=AutomationControlled', '--start-maximized',
    // ★ 防后台节流：窗口失焦/遮挡时 Chrome 会冻结渲染器，导致 page.evaluate 超时
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
  ],
  ignoreDefaultArgs: ['--enable-automation'], protocolTimeout: 600000,
})
// ★ connect 模式不能 close（会把用户正开着的浏览器关掉），只 disconnect
const done = async (code = 0) => {
  try {
    if (CDP_PORT) await browser.disconnect()
    else await browser.close()
  } catch { }
  process.exit(code)
}

const _pages = await browser.pages()
const page = CDP_PORT
  ? (_pages.find(p => (p.url() || '').includes('mms.pinduoduo.com'))
     || _pages.find(p => /^https?:/.test(p.url() || ''))
     || _pages[0] || await browser.newPage())
  : (_pages[0] || await browser.newPage())
if (hook) await hook.installShadowHook(page)   // 防 closed shadow DOM 滑块

// ★ Node 直连（带浏览器 Cookie）：页面内 evaluate 会被 Chrome 渲染器节流，
//   实测 commit/submit 会挂死 120s+，而 Node 直连 167ms 就返回。
let COOKIE_CACHE = null
async function refreshCookies() {
  const _join = cks => cks.map(c => `${c.name}=${c.value}`).join('; ')
  // 新版 puppeteer（v23+）用 browser.cookies(urls)，老版才有 page.cookies(url)。
  // 三条路都试：browser.cookies → page.cookies()（当前域）→ defaultBrowserContext。
  try {
    const cks = await browser.cookies('https://mms.pinduoduo.com')
    if (cks && cks.length) { COOKIE_CACHE = _join(cks); return COOKIE_CACHE }
  } catch (e) { }
  try {
    const cks = await page.cookies()
    if (cks && cks.length) { COOKIE_CACHE = _join(cks); return COOKIE_CACHE }
  } catch (e) { }
  try {
    const ctx = browser.defaultBrowserContext()
    const cks = await ctx.cookies('https://mms.pinduoduo.com').catch(() => [])
    if (cks && cks.length) { COOKIE_CACHE = _join(cks); return COOKIE_CACHE }
  } catch (e) { }
  return COOKIE_CACHE
}
async function nodePost(url, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!COOKIE_CACHE) await refreshCookies()
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cookie': COOKIE_CACHE,
          'origin': 'https://mms.pinduoduo.com',
          'referer': 'https://mms.pinduoduo.com/goods/goods_list',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      })
      const data = await resp.json()
      return { status: resp.status, data }
    } catch (e) {
      const msg = String(e?.message || e)
      if (attempt === 0) { await refreshCookies(); continue }
      return { err: msg.slice(0, 150) }
    }
  }
  return { err: 'nodePost failed' }
}

// 带节流的 post（账号级 4-6s / 接口级 1.8s / 40002 冷却 240s）
async function post(url, body, label = '') {
  const ep = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]
  const MAXR = 2
  for (let attempt = 0; attempt <= MAXR; attempt++) {
    if (antiban) {
      const slot = await antiban.reserveSlot(shopKey, ep)
      if (slot.waitMs > 0) {
        if (slot.cooling) log(`   ⏳ 冷却 ${Math.ceil(slot.waitMs / 1000)}s（${slot.reason}）`)
        await sleep(slot.waitMs)
      }
    }
    let r = null
    for (let i = 0; i < 3; i++) {
      try { await page.waitForFunction(() => document.readyState === 'complete', { timeout: 20000 }) } catch { }
      // ★ 用 Node 直接 fetch（带浏览器 Cookie）——页面内 evaluate 会被渲染器节流拖死
      r = await nodePost(url, body)
      if (!/detached Frame|Execution context|Target closed/.test(String(r.err || ''))) break
      await sleep(2500)
    }
    const ok = !!r?.data?.success
    const ec = r?.data?.error_code
    if (ok) { antiban?.recordResult(shopKey, 'ok'); if (label) log(`   ${label} → ✅`); return r }
    if (ec === 40002) {
      antiban?.recordResult(shopKey, 'rate_limit')
      log(`   ${label} → ⚠ 40002 高频（${attempt + 1}/${MAXR + 1}）`)
      if (attempt < MAXR) { await sleep(240000); continue }
    } else if (ec === 54001) {
      antiban?.recordResult(shopKey, 'captcha')
      log(`   ${label} → ⚠ 54001 风控（${attempt + 1}/${MAXR + 1}）`)
      if (attempt < MAXR) { await sleep(60000); continue }
    } else if (ec === 43001 || ec === 40001) {
      antiban?.recordResult(shopKey, 'session')
      log(`   ${label} → ❌ 会话失效，请到「账号连接」重新登录`)
      return r
    }
    if (label) log(`   ${label} → ❌ ${r?.data?.error_msg || r?.err || ''}`)
    if (ec !== 40002 && ec !== 54001) return r
  }
  return null
}
const BASE = 'https://mms.pinduoduo.com'

// 启动：确认登录
await page.goto(`${BASE}/goods/goods_list`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
await sleep(12000)
if (/login/.test(page.url())) { log('❌ 未登录，请先在「账号连接」绑定/重新登录拼多多商家后台'); await done(1) }
log('✅ 已进入商家后台')
await refreshCookies()   // ★ 预热 Cookie，后续全部走 Node 直连
// ★ 工场复用浏览器时会「关掉旧页面 + 新建空白页」，此时 page 是 about:blank，
//   page.cookies() 拿不到 mms 的 Cookie → 后面 Node 直连全 401。先跳到 mms 再取一次。
if (!COOKIE_CACHE && !/mms\.pinduoduo\.com/.test(page.url() || '')) {
  await page.goto(`${BASE}/goods/goods_list`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => { })
  await sleep(4000)
  await refreshCookies()
}
log(`   Cookie 已缓存（${(COOKIE_CACHE || '').length} 字符）`)
if (!COOKIE_CACHE) log('   ⚠ 没拿到 mms Cookie：后续 Node 直连会 401，先确认浏览器已登录')

// ── 模式一：列出复制源 ────────────────────────────────────────────────
if (LIST) {
  const rows = await page.evaluate(() => {
    const trs = [...document.querySelectorAll('table tbody tr')]
    return trs.map(tr => {
      const t = (tr.innerText || '').replace(/\s+/g, ' ').trim()
      const id = (t.match(/(\d{12,})/) || [])[1] || ''
      return { id, name: t.slice(0, 50) }
    }).filter(x => x.id)
  }).catch(() => [])
  log('')
  log('=== 本店可复制商品 ===')
  if (!rows.length) {
    log('未读到商品（可能页面未加载完或触发了验证码）')
  } else {
    rows.forEach(r => log(`  ${r.id}  ${r.name}`))
  }
  await done(0)
}

// ── 商品校验 ────────────────────────────────────────────────────────
if (!productFile || !fs.existsSync(productFile)) { log('❌ 缺 --product <json>'); await done(1) }
// ── --peek <goodsId>：只读源商品装修字段（不复制、不写）─────────────────
const PEEK = String(arg('peek', '') || '').trim()
if (PEEK) {
  const rp = await post(`${BASE}/glide/v2/mms/query/commit/on_shop/detail`, { goods_id: PEEK }, 'on_shop/detail')
  const res = rp.data?.result || {}
  log('商品:', (res.goods_name || '').slice(0, 40), '| cat=', res.cat_id)
  log('字段数:', Object.keys(res).length)
  for (const k of Object.keys(res)) {
    if (/decoration|detail|floor|desc|gallery|mobile/i.test(k)) {
      const v = res[k]
      const str = JSON.stringify(v)
      log('  ' + k + ' = ' + (str === undefined ? 'undefined' : str.slice(0, 400)))
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
        log('      [0] = ' + JSON.stringify(v[0]).slice(0, 700))
      }
    }
  }
  await done(0)
}

const REUSE = String(arg('reuse', '') || '').trim()   // "goodsId:commitId"
if (!sourceId && !REUSE) { log('❌ 缺 --source <goodsId>（本店已有商品 ID），或用 --reuse goodsId:commitId 复用草稿'); await done(1) }
const product = JSON.parse(fs.readFileSync(productFile, 'utf8'))

const cjk = (product.title.match(/[\u4e00-\u9fa5]/g) || []).length
if (cjk > 30) { log(`❌ 标题 ${cjk} 个汉字，超过平台上限 30 个。请缩短标题。`); await done(1) }
if (!product.specs?.length) { log('❌ product.specs 不能为空'); await done(1) }
if (product.specs.length > 2) { log('❌ 最多 2 个规格维度'); await done(1) }

log('')
log('商品:', product.title, `(${cjk}汉字)`)
log('规格:', product.specs.map(d => `${d.name}(${d.values.length})`).join(' × '), '→', product.skus.length, '行')
log('源商品:', sourceId, '| 模式:', DRY ? '预览' : (CONFIRM ? '真实发布' : '需 --confirm'))

// ── ①/② 拉源 + 复制（--reuse 时全部跳过）──────────────────────────
let goodsId, commitId, srcCat = 0
if (REUSE) {
  const _rp = String(REUSE).split(/[:,]/).map(x => x.trim())
  goodsId = Number(_rp[0]); commitId = Number(_rp[1])
  if (!goodsId || !commitId) { log('❌ --reuse 格式应为 goodsId:commitId'); await done(1) }
  log(`   复用草稿 goods_id=${goodsId} commit_id=${commitId}（不消耗源商品）`)
} else {
  const r1 = await post(`${BASE}/glide/v2/mms/query/commit/on_shop/detail`, { goods_id: sourceId }, 'on_shop/detail')
  const src = r1.data?.result
  if (!src) { log('❌ 源商品读取失败（可能不属于本店）'); await done(1) }
  srcCat = Number(src.cat_id)
  log(`   源: ${(src.goods_name || '').slice(0, 28)} | cat=${srcCat}`)
  if (catId && catId !== srcCat) log(`   ⚠ 传了 --catId=${catId} 但源商品属于 ${srcCat}，以源为准`)

  const r2 = await post(`${BASE}/glide/v2/mms/edit/commit/copyGoodsCommit`, { goods_id: sourceId, goods_commit_id: Number(src.goods_commit_id) }, 'copyGoodsCommit')
  const cp = r2.data?.result
  if (!cp) { log('   ❌ 复制失败。若提示 600102，说明该源已被复制过，请换 --source'); await done(1) }
  goodsId = cp.goods_id; commitId = cp.goods_commit_id
  log(`   新草稿 goods_id=${goodsId} commit_id=${commitId}`)
}

// ── ③ 拉草稿 body（打开草稿页抓 commit/detail）──────────────────────
let capturedDetail = null
page.on('response', async r => {
  if (/commit\/detail/.test(r.url())) { try { const t = await r.text(); if (t.length > 3000) capturedDetail = t } catch { } }
})
// ★ 抓页面自己发的所有 glide POST：URL+长度进日志，≥2000B 的落盘前 8 个
if (process.env.PDD_DUMP_EDIT === '1') {
  let _dumpN = 0
  page.on('request', req => {
    try {
      if (req.method() !== 'POST') return
      const u = req.url()
      if (!/glide/.test(u)) return
      const pd = req.postData()
      if (!pd) return
      _dumpN++
      log(`   [页面POST] ${u.replace(/^https?:\/\/[^/]+/, '')} (${pd.length}B)`)
      if (pd.length >= 2000 && _dumpN <= 8) {
        const out = path.join(PLUGIN, 'artifacts', 'pdd-publish-by-copy', `real-post-${_dumpN}.json`)
        fs.mkdirSync(path.dirname(out), { recursive: true })
        fs.writeFileSync(out, '# url: ' + u + '\n\n' + pd)
      }
    } catch { }
  })
}
await page.goto(`${BASE}/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
await sleep(20000)
let draft = null
if (capturedDetail) { draft = (JSON.parse(capturedDetail).result || JSON.parse(capturedDetail)); log('   草稿 body ✅（页面响应）') }
else {
  for (let i = 0; i < 2; i++) {
    const r = await post(`${BASE}/glide/v2/mms/query/commit/detail`, { goods_commit_id: Number(commitId), goods_id: Number(goodsId) })
    if (r.data?.success) { draft = r.data.result; break }
    await sleep(6000)
  }
  if (draft) log('   草稿 body ✅（API）')
}
if (!draft) { log('   ❌ 拿不到草稿 body'); await done(1) }
// ★ --reuse 时 srcCat 还是 0，后面 spec/name/list 会传 cat_id:0 → 拿不到维度表 → 缺 spec_id。
//   草稿 body 里就带着 cat_id，从这里补。
if (!srcCat) { srcCat = Number(draft.cat_id || draft.catId || 0); if (srcCat) log('   类目: ' + srcCat + '（取自草稿）') }
if (!srcCat) { log('❌ 拿不到类目 ID（草稿里也没有）'); await done(1) }
if (process.env.PDD_DUMP_RAW === '1') {
  const _rawOut = path.join(PLUGIN, 'artifacts', 'pdd-publish-by-copy', 'raw-draft.json')
  fs.mkdirSync(path.dirname(_rawOut), { recursive: true })
  fs.writeFileSync(_rawOut, JSON.stringify(draft, null, 2))
  log('   原始草稿已存 → ' + _rawOut)
  // 顺手打印所有含 detail/decoration/gallery 的字段概览
  for (const _k of Object.keys(draft)) {
    if (/detail|decoration|gallery|desc/i.test(_k)) {
      const _v = draft[_k]
      const _str = JSON.stringify(_v)
      log(`   [raw] ${_k} = ${_str === undefined ? 'undefined' : _str.slice(0, 200)}`)
    }
  }
}

// ★ 草稿页会持续重定向（autosave/装修加载），必须离开它再发 API
log('   离开草稿页，回到稳定页面…')
await page.goto(`${BASE}/goods/goods_list`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => { })
await sleep(7000)
try { await page.waitForFunction(() => document.readyState === 'complete', { timeout: 25000 }) } catch { }
// 确认页面稳定：连续两次 readyState 都完整
for (let i = 0; i < 3; i++) {
  try { await page.evaluate(() => 1) ; break } catch { await sleep(3000) }
}
log('   页面已稳定')

// ── ④ 换 spec_id（任意自定义名 → 真实 spec_id）───────────────────────
const specIdMap = {}
let nl = await post(`${BASE}/glide/v2/mms/query/spec/name/list`, { cat_id: srcCat }, 'spec/name/list')
if (!nl?.data?.success) {
  log('   重试 spec/name/list…')
  await sleep(4000)
  nl = await post(`${BASE}/glide/v2/mms/query/spec/name/list`, { cat_id: srcCat }, 'spec/name/list(重试)')
}
const dimId = {}
for (const d of (nl?.data?.result || [])) dimId[d.label] = d.id
if (!Object.keys(dimId).length) { log('   ❌ 拿不到维度表（页面可能正在跳转）'); await done(1) }
for (const dim of product.specs) {
  const pid = dimId[dim.name] || 0
  if (!pid) { log(`   ❌ 维度「${dim.name}」不在该类目候选表（可用: ${Object.keys(dimId).slice(0, 12).join('/')}）`); await done(1) }
  const r = await post(`${BASE}/glide/v2/mms/query/batch/spec/by/name`, {
    cat_id: srcCat, spec_vos: dim.values.map(v => ({ parent_id: pid, spec_name: v.value })),
  })
  const res = r.data?.result || {}
  for (const it of (res.success_result || [])) specIdMap[it.spec_name] = { spec_id: it.spec_id, parent_id: it.parent_id }
  log(`   [${dim.name}] pid=${pid} 成功 ${res.success_cnt} 失败 ${res.fail_cnt}`)
}
const missing = product.specs.flatMap(d => d.values.map(v => v.value)).filter(v => !specIdMap[v])
if (missing.length) { log('   ❌ 缺 spec_id:', missing.join(',')); await done(1) }

// ── ⑤ 重建 body ─────────────────────────────────────────────────────
// ★ 关键：commit/detail 与 action/edit 是两个不同 schema。
//   必须用「原生抓取的 action/edit body」做模板（157 字段），
//   不能用 commit/detail（174 字段，含大量展示字段，会报「请求body错误」）。
// ★ 类目原生模板（harvest-edit-template.mjs 采的）两种落盘格式都认：
//   新: cat<catId>_<shop>.json             = {goods_properties_tpl, propertys_tid, full_body_tpl}
//   旧: cat<catId>_<shop>_native-body.json = 原生 action/edit body 原样
// 模板模式才带得动 decorationDetail 装修楼层（详情图校验认这个）和 11 项类目属性。
let body = null
let TPL_FILE = ''
{
  const _tplDir = path.join(PLUGIN, 'artifacts', 'pdd-native-props')
  for (const _fn of [`cat${srcCat}_${shopKey}.json`, `cat${srcCat}_${shopKey}_native-body.json`]) {
    const _f = path.join(_tplDir, _fn)
    if (!fs.existsSync(_f)) continue
    try {
      const _d = JSON.parse(fs.readFileSync(_f, 'utf8'))
      body = (_d && _d.full_body_tpl) ? JSON.parse(JSON.stringify(_d.full_body_tpl)) : _d
      TPL_FILE = _fn
    } catch (e) { log('   ⚠ 模板读不出来（' + _fn + '）：' + String(e).slice(0, 60)); continue }
    break
  }
}
if (body) {
  log('   body: 用类目原生模板 ' + TPL_FILE + '（' + Object.keys(body).length
    + ' 字段，属性 ' + (body.goods_properties || []).length + ' 项，tid='
    + (body.propertys_tid === undefined || body.propertys_tid === null ? '-' : body.propertys_tid) + '）')
  // 清掉这次不该带的（crawlerInfo 页面层重新注入；id 换成本单的）
  delete body.crawlerInfo
  for (const _k of ['reject_reason', 'reject_status', 'check_status', 'last_commit_check_status']) delete body[_k]
  // 装修楼层：保留模板结构（详情图校验认这个）
  if (!Array.isArray(body.decorationDetail) || !body.decorationDetail.length) {
    body.decorationDetail = draft.decorationDetail || draft.detail_gallery || []
  }
  log(`   decorationDetail: ${(body.decorationDetail || []).length} 个楼层（详情图校验认这个）`)
} else {
  // 退化：直接用 commit/detail（去掉纯展示字段），并补齐提交必需字段
  body = JSON.parse(JSON.stringify(draft))
  for (const k of ['id','commit_deleted','owner','goods_sn','fabric','fabric_content','mall_id','share_desc','list_desc','thumb_url','hd_thumb_url','allowed_region','region_limit','sub_goods_type','country','origin_country_name','event_type','is_app','is_wms','is_bangdan','quick_refund','commit_extension','mall_info','paper_net_weight','paper_length','paper_width','paper_plies_num','source','is_card_secret','client_id','sf_markup_template_sn','min_group_price','max_group_price','must_check_type','goods_property_list','is_small_group','submit_time','oversea_type','is_general_trade','bad_claim_text','goods_trade_attr','goods_travel_attr','sku_type','is_goods_decoration','out_source_type','out_source_goods_id','shop_group_name','created_at','size_spec_url','chance_protocol_types','owner_name','show_activity_price','appeal_status','can_appeal','estimate_quantity','last_commit_check_status','is_deposit','gold_price_type','shoes_template_id','spu_id','spu_version','promised_delivery_seconds','community_group_buying','purchase_info_supply','business_source_type','creator_name','reason','app_id','app_name','user_source','package_label_type','experiment_key','check_type']) delete body[k]
  // 补提交必需字段（原生 body 里有的）
  const mustHave = ['carousel_video','detail_video','spu','isbn_properties_related','propertys_standard','hasBatchEnter','ai_carousel_gallery','explanation_video','tag_price_gallery','pack_label_image','medical_device_image','ingredient_gallery','nutrition_gallery','ai_goods_video','booking_notes','instruction_template_id','propertys_tid','propertys_edit_search_spu','service_time','electric_status','isGoodsLock','is_billion_subsidy','title_keywords','title_recommend','imageEnhanceGray','hide_apply','showGoodsInstruction','decorationCanEdit','decorationDetail','decorationPreview','extendedMainPropertys','must_have_spu','can_not_change_cat','can_not_change_spu','is_transfer_spu','hasFillDefaultBrand','prescriptionWhiteGraph','weight','home_delivery_template_name','promise_delivery_template_name','isAddLocalCityGoods','isCoupon','allow_purchase_info_supply','effect_logistics_weight_limit','is_default_template_id','cost_template_error','origin_is_pre_sale','default_template_gray','shipment_limit_second_origin_value','out_goods_sn','dead_line_seconds','processing_charges_in_yuan','is_auto_save','validate_message','validate_message_v2']
  for (const k of mustHave) if (body[k] === undefined) body[k] = (k.includes('gallery')||k.includes('video'))?[]:(k==='isbn_properties_related'?{isInit:true}:(k==='spu'?{}:null))
  log('   body: 用 commit/detail + 补必需字段（退化模式）')
  log('   ⚠ 该类目无原生模板，属性校验可能失败。建议先跑 harvest-native-props.mjs')
}

// 统一 skus / gallery
body.skus = (draft.sku || []).map(s => ({ ...s }))
if (body.skus.length) body.skus = body.skus  // 后面会被重建覆盖
delete body.sku

const galSrc = draft.galleries || draft.gallery || []
body.gallery = galSrc.map(g => ({ url: g.url || g.img_url, type: g.type || 2, file_id: g.file_id || null })).filter(x => x.url)
delete body.galleries

// 笛卡尔积
let combos = [{}]
for (const d of product.specs) {
  const next = []
  for (const c of combos) for (const v of d.values) next.push({ ...c, [d.name]: v })
  combos = next
}

const galleryUrls = (body.gallery || []).map(g => g.url).filter(Boolean)
const tplSku = (draft.sku || draft.skus || [])[0] || {}
const newSkus = combos.map((combo, idx) => {
  const row = JSON.parse(JSON.stringify(tplSku))
  for (const k of ['id', 'sku_id', 'ref_sku_commit_id', 'batch_id', 'cspu_id', 'child_skus', 'ware_id']) delete row[k]
  // spec 只保留 5 个字段（页面实测格式）
  row.spec = product.specs.map(dn => {
    const rec = specIdMap[combo[dn.name].value]
    return { parent_id: rec.parent_id, parent_name: dn.name, spec_id: rec.spec_id, spec_name: combo[dn.name].value, is_custom: 0 }
  })
  const want = {}
  for (const d of product.specs) want[d.name] = combo[d.name].value
  const hit = product.skus.find(k => product.specs.every(d => String(k.specs[d.name]) === want[d.name]))
  const p = Number(hit?.price || product.price || 9.9)
  row.multi_price = Math.round(p * 100)
  row.price = Math.round((p + 1) * 100)
  row.multi_price_in_yuan = p.toFixed(2)
  row.price_in_yuan = (p + 1).toFixed(2)
  const q = Number(hit?.stock || product.stock || 100)
  row.quantity = q; row.quantity_delta = q; row.init_quantity = 0
  row.out_sku_sn = hit?.itemNo || ''
  row.is_onsale = 1
  // ★ SKU 预览图必须是本店图片空间文件：优先沿用源商品对应行的 thumb_url
  const srcSkus = draft.sku || draft.skus || []
  const srcThumb = srcSkus[idx % Math.max(1, srcSkus.length)]?.thumb_url
  row.thumb_url = srcThumb || ''
  return row
})
let G_THUMB = null
let G_DETAIL_URLS = []   // 详情图（gallery type=2），给 decorationDetail 换图用
// ── SKU 值图（纸杯/纸杯+盖子…每值一张）：先传图，行和 spec.values 都用它 ──
const SKU_IMG_SRC = product.skuImages || {}   // {维度名: {值: 本地路径}}
const specImages = {}                          // {值: {url, fileId}}
const _skuLocalPaths = []
for (const _dim of Object.keys(SKU_IMG_SRC)) {
  for (const [_val, _p] of Object.entries(SKU_IMG_SRC[_dim] || {})) {
    if (_p && !/^https?:/.test(_p) && fs.existsSync(_p)) _skuLocalPaths.push({ dim: _dim, val: _val, path: _p })
    else if (/^https?:/.test(_p)) specImages[_val] = { url: _p, fileId: null }
  }
}
if (_skuLocalPaths.length) {
  try {
    const { preuploadProductImages } = await import(pathToFileURL(`${PLUGIN}/lib/pdd-image-preupload.js`).href)
    const upSku = await preuploadProductImages(page, { images: _skuLocalPaths.map(x => x.path) }, {})
    const _urls = (upSku.product?.images || []).filter(u => /^https?:/.test(u))
    _skuLocalPaths.forEach((x, i) => {
      if (_urls[i]) specImages[x.val] = { url: _urls[i], fileId: (upSku.files?.[i]?.fileId || null) }
    })
    const _miss = _skuLocalPaths.length - _urls.length
    log(`   SKU 值图: 传 ${_urls.length}/${_skuLocalPaths.length} 张` + (_miss ? `（失败 ${_miss} 张，对应行退回主图）` : ''))
  } catch (e) {
    log('   ⚠ SKU 值图上传失败（' + String(e).slice(0, 60) + '），行图退回主图')
  }
}

body.skus = newSkus
// ── ★ 规格属性清单同步（600123 的真根因，DSAgent 知识库 12-10 真机验证）──
//   提交体里规格出现两次：skus[].spec（本次的）+ goods_properties 里带 parent_spec_id 的第二份清单
//   （模板原样带的旧规格值）。SKU 2 行 + 清单 3 行 → commit/submit 回 600123「规格信息不合法」。
//   这里按本次 SKU 的规格值重建清单，两处必须逐项一致（名称 + spec_id）。
{
  const allProps = Array.isArray(body.goods_properties) ? body.goods_properties : []
  const proto = allProps.find(p => Number(p.parent_spec_id) > 0)
  const skuSpecs = []
  const seen = new Set()
  for (const sk of body.skus) for (const sp of (sk.spec || [])) {
    const key = sp.parent_id + '|' + sp.spec_name
    if (seen.has(key)) continue
    seen.add(key)
    skuSpecs.push(sp)
  }
  if (skuSpecs.length && !proto) {
    log('   ⚠ 模板没有规格属性原型，goods_properties 规格清单未同步（可能仍报 600123）')
  } else if (skuSpecs.length) {
    const nonSpec = allProps.filter(p => !(Number(p.parent_spec_id) > 0))
    const specProps = skuSpecs.map(sp => ({
      ...JSON.parse(JSON.stringify(proto)),
      value: sp.spec_name,
      parent_spec_id: sp.parent_id,
      spec_id: sp.spec_id ?? null,
    }))
    body.goods_properties = [...nonSpec, ...specProps]
    log('   规格清单已同步 ' + specProps.length + ' 条（' + specProps.map(x => x.value).join(' / ') + '）')
  }
}

// ★ spec.values[].image：值级图（规格弹层里点「纸杯」看到的缩略图）。
//   字段位置按维度名找（body.specs / body.spec_values / body.spec_list 都试一遍）
if (Object.keys(specImages).length) {
  const _vimg = v => ({ url: specImages[v]?.url || '', file_id: specImages[v]?.fileId || null })
  for (const _k of ['specs', 'spec_values', 'spec_list', 'specValues']) {
    const _arr = body[_k]
    if (!Array.isArray(_arr)) continue
    let _touched = 0
    for (const _dim of _arr) {
      const _dn = _dim?.name || _dim?.label || _dim?.parent_name
      if (!_dn || !SKU_IMG_SRC[_dn]) continue
      const _vals = _dim.values || _dim.spec_values || _dim.list || []
      for (const _vv of _vals) {
        const _vn = _vv?.value || _vv?.spec_name || _vv?.name
        if (_vn && specImages[_vn]) { Object.assign(_vv, { image: _vimg(_vn) }); _touched++ }
      }
    }
    if (_touched) log(`   spec.values[${_k}]: ${_touched} 个值挂图`)
  }
}
body.goods_name = product.title
// ★ 详情图校验实验：is_goods_decoration=1 时 submit 读装修提交态（一直回 100143 详情图0张）。
//   置 0 让它改读 goods 表的 detail_gallery（action/edit 已写入 1 张）。
if (process.env.PDD_TRY_NODECO === '1') {
  body.is_goods_decoration = 0
  log('   实验: is_goods_decoration → 0（详情图走 detail_gallery）')
}

// ★ tiny_name（素材中心短标题）：平台要求加权 8~20，中文算 2 → 实际 4~10 个汉字。
//   源商品 body 里常常是空串，空着提交必回 1000132「短标题长度需介于8~20个字符」。
const _wlen = str => [...String(str || '')].reduce((n, c) => n + (/[\u4e00-\u9fa5]/.test(c) ? 2 : 1), 0)
const _makeTiny = (title, want = 16) => {
  const chars = [...String(title || '').replace(/\s+/g, '')]
  let out = ''
  for (const c of chars) {
    const next = out + c
    if (_wlen(next) > 20) break
    out = next
    if (_wlen(out) >= want) break
  }
  // 兜底：太短就拼到加权 ≥8
  while (_wlen(out) < 8) out += '画'
  return out
}
if (!String(body.tiny_name || '').trim()) {
  body.tiny_name = product.tiny_name || _makeTiny(product.title)
  log(`   短标题: ${body.tiny_name}（加权 ${_wlen(body.tiny_name)}）`)
}
// ★ 装修楼层换图 + floor_id 置 null（老商品的楼层 id，新商品不能带 —— DSAgent 12-10 实测）
if (Array.isArray(body.decorationDetail) && body.decorationDetail.length && G_DETAIL_URLS.length) {
  const _imgFloors = body.decorationDetail.filter(f => Array.isArray(f?.content_list) && f.content_list.some(c => c && c.img_url !== undefined))
  if (_imgFloors.length) {
    const _proto = JSON.parse(JSON.stringify(_imgFloors[0]))
    const _protoItem = JSON.parse(JSON.stringify(_imgFloors[0].content_list.find(c => c && c.img_url !== undefined)))
    _imgFloors.forEach(f => { body.decorationDetail.splice(body.decorationDetail.indexOf(f), 1) })
    const _made = G_DETAIL_URLS.map(d => {
      const f = JSON.parse(JSON.stringify(_proto))
      f.floor_id = null
      f.priority = _proto.priority ?? 0
      f.content_list = [{ ...JSON.parse(JSON.stringify(_protoItem)), img_url: d.url, file_id: d.fileId ?? null }]
      return f
    })
    body.decorationDetail.unshift(..._made)
    log('   装修楼层已换图 ' + _made.length + ' 个（floor_id 置 null）')
  }
}
// ★ 模板残留文案必须清：goods_desc 和装修里的文字楼层是模板那个商品的
{
  body.goods_desc = String(product.description || product.goodsDesc || product.title || '').trim()
  if (Array.isArray(body.decorationDetail)) {
    const _before = body.decorationDetail.length
    body.decorationDetail = body.decorationDetail.filter(f => !Array.isArray(f?.content_list)
      || f.content_list.every(c => c?.text == null || String(c.text).trim() === ''))
    if (body.decorationDetail.length !== _before) log('   已移除 ' + (_before - body.decorationDetail.length) + ' 个模板旧文字楼层')
  }
  if (body.decorationPreview !== undefined) body.decorationPreview = ''
  body.decorationCanEdit = 'True'
}
body.goods_id = goodsId
body.goods_commit_id = String(commitId)
delete body.out_goods_sn

// 参考价：必须 > 最大单买价
const maxSingle = Math.max(...newSkus.map(s => Number(s.price) / 100))
const refP = Number(product.price) > maxSingle ? Number(product.price) : maxSingle + 1
body.market_price = Math.round(refP * 100)
body.market_price_in_yuan = refP.toFixed(2)

// ★ 属性：直接沿用原生 action/edit body 里的 goods_properties（本来就带正确值）
//   body 是以原生 body 为底构造的，所以 goods_properties / propertys_tid 已经是权威值
if (!body.goods_properties || !body.goods_properties.length) {
  const nativeFile = path.join(PLUGIN, 'artifacts', 'pdd-native-props', `cat${srcCat}_${shopKey}.json`)
  if (fs.existsSync(nativeFile)) {
    const tpl = JSON.parse(fs.readFileSync(nativeFile, 'utf8'))
    body.goods_properties = tpl.goods_properties_tpl.map(p => ({ ...p }))
  }
}
log(`   属性: ${(body.goods_properties || []).length} 条 | propertys_tid=${body.propertys_tid}`)

// ★ 主图：可直接用「图片空间已有 URL」（product.imageUrls），避免 file/create 限流
if (Array.isArray(product.imageUrls) && product.imageUrls.length) {
  body.gallery = product.imageUrls.map(u => ({ url: u, type: 1, file_id: null }))
  log(`   主图: 用图片空间已有图 ${product.imageUrls.length} 张（跳过上传）`)
  // SKU 预览图沿用源商品（必须是本店图片空间文件）
}

// 主图：本地图上传（可选）
if (product.images?.length) {
  try {
    const { preuploadProductImages } = await import(pathToFileURL(`${PLUGIN}/lib/pdd-image-preupload.js`).href)
    const up = await preuploadProductImages(page, { images: product.images }, {})
    const urls = (up.product.images || []).filter(u => /^https?:/.test(u))
    if (urls.length) {
      body.gallery = urls.map(u => ({ url: u, type: 1, file_id: null }))
      // ★ 不要覆盖 skus.thumb_url：必须用本店图片空间的图（沿用源商品）
      log(`   主图: 上传 ${urls.length} 张`)

      // 详情图对齐放到 action/edit 之后做（见下）

      // ★ SKU 规格缩略图：平台要求「本店图片空间文件」，thumb_url 与 thumb_url_file_id 必须成对。
    //   只沿用源商品的 thumb_url（file_id 为 null）→ commit/submit 回「请上传规格缩略图」。
    try {
      const _g0 = (up.product?.images || [])[0]
      const _f0 = (up.files || [])[0] || {}
      if (_g0) {
        // ★ 每行按「该行颜色值」取图（9 行都带图，同色行同一张）；取不到的行退回主图
        const _imgOf = _sk => {
          const _names = {}
          for (const _sp of (_sk.spec || [])) _names[_sp.parent_name] = _sp.spec_name
          for (const _dim of Object.keys(SKU_IMG_SRC)) {
            const _hit = specImages[_names[_dim]]
            if (_hit) return _hit
          }
          return null
        }
        for (const _sk of (body.skus || [])) {
          const _hit = _imgOf(_sk)
          _sk.thumb_url = (_hit && _hit.url) || _g0
          _sk.thumb_file_id = (_hit && _hit.fileId) || _f0.fileId || null
          if (_sk.thumb_file_id) _sk.thumb_url_status = 1
        }
        body.gallery = (up.product.images || []).map(u => ({ url: u, type: 1, file_id: (_f0.fileId || null) }))
        log(`   SKU 缩略图: ${body.skus.length} 行都用主图 file_id=${_f0.fileId || '-'}`)
        G_THUMB = { url: _g0, fileId: _f0.fileId || null }
        // ★ 图片字段是**单个 gallery 混排数组**：type 1=轮播主图 / type 2=详情图。
        //   必须保留模板的 type 序列，拆成 carousel_gallery + detail_gallery 平台不认
        //   → commit/submit 回 100143「商品详情图数量必须在1-50张之间」（DSAgent 12-10 实测）。
        const _tplGal = Array.isArray(body.gallery) && body.gallery.length ? body.gallery : (draft.gallery || draft.galleries || [])
        const _types = _tplGal.map(g => (g && g.type) || 1)
        const _wantDetail = _types.filter(t => t === 2).length
        const _urls = (up.product.images || []).filter(u => /^https?:/.test(u))
        const _fids = (up.files || []).map(f => f.fileId || null)
        const _out = []
        // 轮播位：本次上传的图按顺序放（上限 10）
        _urls.slice(0, 10).forEach((u, i) => _out.push({ url: u, type: 1, file_id: _fids[i] || null }))
        // 详情位：有 product.detailImages 就用它；没有就沿用模板的详情位数，拿最后一张主图顶上
        const _detailSrc = Array.isArray(product.detailImages) && product.detailImages.length
          ? product.detailImages : []
        const _detailN = _detailSrc.length ? Math.min(_detailSrc.length, Math.max(0, 50 - _out.length)) : Math.max(1, _wantDetail)
        const _lastMain = _urls[_urls.length - 1] || _urls[0]
        for (let i = 0; i < _detailN; i++) {
          _out.push({ url: _lastMain, type: 2, file_id: _fids[_urls.length - 1] || null })
        }
        body.gallery = _out
        body.image_url = ''
        // 兼容字段清掉（避免服务端按老字段解析）
        delete body.carousel_gallery
        delete body.detail_gallery
        delete body.galleries
        const _mn = _out.filter(g => g.type === 1).length
        const _dn = _out.filter(g => g.type === 2).length
        log('   图片: gallery 混排 ' + _out.length + ' 张（主图 type1 ' + _mn + ' + 详情 type2 ' + _dn + '）')
        G_DETAIL_URLS = _out.filter(g => g.type === 2).map(g => ({ url: g.url, fileId: g.file_id || null }))
      }
    } catch (_e) { log('   ⚠ SKU 缩略图回写失败:', String(_e).slice(0, 60)) }
  } else log('   ⚠ 主图上传失败，沿用源商品图')
  } catch (e) {
    log('   ⚠ 主图上传异常:', e.message.slice(0, 80), '→ 重试一次')
    try {
      await page.goto(`${BASE}/goods/goods_list`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => { })
      await sleep(6000)
      const { preuploadProductImages } = await import(pathToFileURL(`${PLUGIN}/lib/pdd-image-preupload.js`).href)
      const up2 = await preuploadProductImages(page, { images: product.images }, {})
      const urls2 = (up2.product.images || []).filter(u => /^https?:/.test(u))
      if (urls2.length) {
        body.gallery = urls2.map(u => ({ url: u, type: 1, file_id: null }))
        log(`   主图重试成功 ${urls2.length} 张`)
      }
    } catch (e2) { log('   主图重试也失败:', e2.message.slice(0, 60)) }
  }
}

if (DRY) {
  const outFile = path.join(__dirname, '..', '..', '..', 'artifacts', 'pdd-publish-by-copy', 'preview-body.json')
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(body, null, 2))
  log('')
  log('=== 预览 ===')
  log('  标题:', product.title)
  log('  SKU:', newSkus.length, '行')
  log('  图:', (body.gallery || []).length, '张')
  log('  参考价:', refP.toFixed(2))
  log('  属性:', (body.goods_properties || []).length, '条')
  log('  →', outFile)
  log('')
  log('✅ 预览完成（未写入任何数据）。确认后加 --confirm 真实发布。')
  await done(0)
}

if (!CONFIRM) {
  log('')
  log('⚠ 这是 L2 写操作。请先加 --dry 看预览，确认后加 --confirm 执行。')
  await done(0)
}

// ── ⑥ action/edit ───────────────────────────────────────────────────
const r6 = await post(`${BASE}/glide/mms/goodsCommit/action/edit`, body, 'action/edit')
if (!r6.data?.success) {
  const f = path.join(__dirname, '..', '..', '..', 'artifacts', 'pdd-publish-by-copy', 'failed-body.json')
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(body, null, 2))
  log('   ❌ body 已存 →', f)
  await done(1)
}

// ── ⑥.5 详情图：重读草稿 → 用服务端最新 decorationDetail 再写一次 ──────
log('')
if (process.env.PDD_ALIGN_FLOORS === '1') {
log('⑥.5 详情图对齐（重读草稿）')
await sleep(2500)
const fresh = await post(`${BASE}/glide/v2/mms/query/commit/detail`, {
  goods_commit_id: Number(commitId), goods_id: Number(goodsId),
}, 'commit/detail(重读)')
if (fresh?.data?.success && fresh.data.result) {
  const fr = fresh.data.result
  const newFloors = fr.decorationDetail || fr.decoration_detail || []
  const curFloors = body.decorationDetail || []
  log(`   服务端楼层 ${newFloors.length} / 当前 ${curFloors.length}`)
  if (newFloors.length && newFloors.length !== curFloors.length) {
    body.decorationDetail = newFloors
    const rfix = await post(`${BASE}/glide/mms/goodsCommit/action/edit`, body, 'action/edit(对齐详情图)')
    if (rfix.data?.success) log('   已用服务端楼层回写')
  } else {
    log('   楼层数与当前一致，跳过')
  }
} else {
  log('   (跳过：commit/detail 被频控，详情图交给 ⑥.6 页面保存)')
}
} else {
log('⑥.5 跳过（省一次 commit/detail，避免「网络繁忙」）')
}

// ── ⑥.6 兜底：页面点保存草稿（仅在楼层仍为空时）───────────────────────
// ★ 2026-12-10 真发实测：这一步在草稿页点「保存草稿」时，页面会用自己的内存状态
//   重建整个 SKU 表（把我们改好的 skus/规格 覆盖成页面格式），保存后回列表再
//   commit/submit 必然回「规格信息不合法」。详情图对 9829 不是必填，直接跳过。
//   但跳过之后 submit 会回「商品详情图数量必须在1-50张之间」—— 详情图只能靠页面保存生成。
//   所以默认走「保存 + 重读回填」（见 ⑥.7）；确实要跳过时设 PDD_SKIP_SAVE_DRAFT=1
const SKIP_SAVE_DRAFT = process.env.PDD_SKIP_SAVE_DRAFT === '1'
const FORCE_SAVE = process.env.PDD_FORCE_SAVE === '1'
const HAS_DETAIL = !FORCE_SAVE && Array.isArray(body.detail_gallery) && body.detail_gallery.length > 0
if (HAS_DETAIL) {
  log('⑥.6 跳过页面保存（detail_gallery 已有 ' + body.detail_gallery.length + ' 张详情图）')
}
if (!HAS_DETAIL && SKIP_SAVE_DRAFT) {
log('⑥.6 详情图为空 → 跳过页面保存（点保存草稿会重建 SKU，导致「规格信息不合法」）')
}
if (!HAS_DETAIL && !SKIP_SAVE_DRAFT) {
log('⑥.6 详情图为空 → 打开草稿页点保存草稿')
await page.goto(`${BASE}/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
// ★ 详情图（商品详情装修）是懒加载：页面没滚到底就不会初始化，保存时楼层为空 →
//   submit 回「商品详情图数量必须在1-50张之间」。先等够再滚两遍。
await sleep(30000)
for (const _r of [1, 0.5, 1]) {
  try {
    await page.evaluate(f => window.scrollTo(0, document.body.scrollHeight * f), _r)
  } catch { }
  await sleep(4000)
}
try { await page.waitForFunction(() => document.readyState === 'complete', { timeout: 20000 }) } catch { }
let saveBtn = null
for (let i = 0; i < 20; i++) {
  saveBtn = await page.evaluate(() => {
    const c = [...document.querySelectorAll('button')].filter(e => /保存草稿/.test((e.innerText || '').replace(/\s+/g, '')))
    if (!c.length) return null
    c[0].scrollIntoView({ block: 'center' })
    const r = c[0].getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }).catch(() => null)
  if (saveBtn) { log(`   按钮出现（${12 + i * 5}s）`); break }
  await sleep(5000)
}
if (saveBtn) {
  await page.mouse.click(saveBtn.x, saveBtn.y)
  log('   已点保存草稿，等 12s')
  await sleep(12000)
} else {
  log('   ⚠ 90s 内没找到保存草稿按钮')
}
// 回稳定页（Node 直连，不用等页面完全加载）
await page.goto(`${BASE}/goods/goods_list`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => { })
await sleep(4000)
log('   已回到列表页')

// ── ⑥.7 保存后回填：服务端 sku/详情图才是平台认可的结构 ─────────────
// ★ commit/detail 有账号级频控（40002 网络繁忙）。页面刚保存过草稿，这里必须先等够，
//   失败再退避重试 —— 拿不到服务端 sku 就提交，必然回「详情图数量必须在1-50张」。
let f2 = null
// ① 先用页面自己发的那次响应（不吃 API 限流）
if (capturedDetail) {
  try {
    const j = JSON.parse(capturedDetail)
    if ((j.result || j.data?.result) && /\bsku\b|decorationDetail|decoration_detail/.test(capturedDetail)) {
      f2 = { data: { success: true, result: j.result || j.data.result } }
      log('   用页面响应的草稿结构（不走 API，避开 40002）')
    }
  } catch { }
}
// ② 页面响应没抓到才退避打 API
if (!(f2?.data?.success && f2.data.result)) {
  for (let _t = 0; _t < 3; _t++) {
    await sleep(_t === 0 ? 6000 : [10000, 20000][_t - 1] || 20000)
    f2 = await post(`${BASE}/glide/v2/mms/query/commit/detail`, {
      goods_commit_id: Number(commitId), goods_id: Number(goodsId),
    }, `commit/detail(保存后#${_t + 1})`)
    if (f2?.data?.success && f2.data.result) break
  }
}
if (f2?.data?.success && f2.data.result) {
  const r2 = f2.data.result
  const srvSkus = r2.sku || r2.skus || []
  if (Array.isArray(srvSkus) && srvSkus.length) {
    let touched = 0
    for (const sk of srvSkus) {
      const names = {}
      for (const sp of (sk.spec || [])) names[sp.parent_name] = sp.spec_name
      const hit = product.skus.find(k => product.specs.every(d => String(k.specs[d.name]) === String(names[d.name])))
      if (!hit) continue
      const pv = Number(hit.price); const qv = Number(hit.stock || 100)
      sk.multi_price = Math.round(pv * 100)
      sk.price = Math.round((pv + 1) * 100)
      sk.multi_price_in_yuan = pv.toFixed(2)
      sk.price_in_yuan = (pv + 1).toFixed(2)
      sk.quantity = qv; sk.quantity_delta = qv; sk.init_quantity = 0
      const _names2 = {}
      for (const _sp of (sk.spec || [])) _names2[_sp.parent_name] = _sp.spec_name
      let _hit2 = null
      for (const _dim of Object.keys(SKU_IMG_SRC)) {
        if (specImages[_names2[_dim]]) { _hit2 = specImages[_names2[_dim]]; break }
      }
      if (_hit2) {
        sk.thumb_url = _hit2.url; sk.thumb_file_id = _hit2.fileId || null; sk.thumb_url_status = 1
      } else if (G_THUMB) {
        sk.thumb_url = G_THUMB.url; sk.thumb_file_id = G_THUMB.fileId || null; sk.thumb_url_status = 1
      }
      touched++
    }
    body.sku = srvSkus
    body.skus = srvSkus
    log(`   服务端 sku 回填 ${srvSkus.length} 行（改价 ${touched} 行 + 缩略图）`)
  }
  const floors = r2.decorationDetail || r2.decoration_detail || []
  if (Array.isArray(floors) && floors.length) {
    body.decorationDetail = floors
    log(`   服务端详情图楼层 ${floors.length}`)
  }
  // title / tiny_name / 短标题 可能被页面重置，重新压一遍
  body.goods_name = product.title
  if (!String(body.tiny_name || '').trim()) body.tiny_name = _makeTiny(product.title)
  const mx = Math.max(...(body.skus || []).map(x => Number(x.price) / 100 || 0))
  if (mx) { body.market_price = Math.round((mx + 1) * 100); body.market_price_in_yuan = (mx + 1).toFixed(2) }
  const rw = await post(`${BASE}/glide/mms/goodsCommit/action/edit`, body, 'action/edit(保存后回写)')
  if (rw.data?.success) log('   已回写 action/edit')
  else log('   ⚠ 回写失败:', (rw.data?.error_msg || '').slice(0, 80))
} else {
  log('   ⚠ 保存后重读失败（频控？），按原 body 提交')
}
}

// ── ⑦ commit/submit ─────────────────────────────────────────────────
await sleep(1500)
const r7 = await post(`${BASE}/glide/v2/mms/edit/commit/submit`, {
  goods_commit_id: Number(commitId), goods_id: goodsId, is_onsale: 1, if_allow_submit_mall_checking: true,
}, 'commit/submit')

log('')
if (r7.data?.success) {
  log(`✅ 上架成功 goods_id=${goodsId}`)
} else {
  log(`❌ 提交失败: ${r7.data?.error_msg || ''}`)
  log('   提示：若报「属性[X]必填」或「属性值不可用」，说明该类目属性必须由页面重建。')
  log('   可改用页面提交：node publish-flow.mjs --product <json> --source <goodsId>')
}
log('日志 →', LOGPATH)
await sleep(2000)
await done(0)
































