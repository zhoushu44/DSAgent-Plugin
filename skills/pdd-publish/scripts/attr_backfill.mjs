// 拼多多 · 类目属性回填（独立模块，接口对齐淘宝的 attr_backfill.mjs）
//
// 用法：
//   node attr_backfill.mjs --item-id 1039725637568 [--values-file v.json] [--cat-id 9829]
//                          [--port 17755] [--confirm] [--log x.log] [--dump]
//
// 行为：
//   1) 连上已经开着的拼多多浏览器（PDD_CDP_PORT，默认 17755；不自己 spawn —— exe 里起不了 Chrome）
//   2) 打开该商品的编辑页
//   3) 扫页面上的属性区（复用 steps/step6.mjs 的 mapLabelsToFormIds / step6_fillAttributes）
//      - 属性区存在 → 逐项填（值不在候选里会被 strict 校验丢掉），--confirm 才点保存
//      - 属性区不存在 → 不假装成功，输出 no-attr-area + 当前页面到底有哪些字段，exit 4
//   4) 输出一行 __DSAGENT_RESULT__{...} 给工场解析
//
// ★ 2026-12-08 实测：拼多多「已发布商品」的编辑页
//   （goods/goods_add/index?type=edit&goods_id=X）只渲染 8 个基础 form-item
//   （轮播图/标题/非卡密/商品规格/价格库存/参考价/承诺发货时间/运费模板），
//   **没有类目属性区**，页面上连「风格」「是否带框」「幅数」这些字样都不出现。
//   所以本模块在那种情况下会明确报 no-attr-area，而不是静默返回 ok。
//   真正的属性来源仍然是**发布时那一次**（steps/step6 已能逐项填 + 回读校验）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SKILL = path.resolve(__dirname, '..')                 // …/skills/pdd-publish
const PLUGIN = path.resolve(SKILL, '..', '..')              // …/DSAgent-Plugin

const argv = process.argv.slice(2)
const arg = (k, d = '') => { const i = argv.indexOf('--' + k); return i >= 0 ? (argv[i + 1] ?? d) : d }
const has = k => argv.includes('--' + k)

const LOG = arg('log')
if (LOG) { try { fs.writeFileSync(LOG, '') } catch { /* 日志写不进去不影响主流程 */ } }
const say = (m) => {
  const s = String(m)
  console.log(s)
  if (LOG) { try { fs.appendFileSync(LOG, s + '\n') } catch { /* ignore */ } }
}
const out = (obj) => { console.log('__DSAGENT_RESULT__' + JSON.stringify(obj)) }
const finish = (obj, code = 0) => { out(obj); process.exit(code) }

process.on('unhandledRejection', e => {
  say('[ERR] ' + String((e && (e.stack || e.message)) || e).replace(/\s+/g, ' ').slice(0, 400))
  finish({ ok: false, reason: 'exception', error: String((e && e.message) || e).slice(0, 300) }, 1)
})

const ITEM = String(arg('item-id') || '').trim()
const CAT = String(arg('cat-id') || '').trim()
const PORT = Number(arg('port') || process.env.PDD_CDP_PORT || 17755)
const CONFIRM = has('confirm')
const DUMP = has('dump')

if (!ITEM) {
  say('缺少 --item-id（商品 goodsId）')
  finish({ ok: false, reason: 'no-item-id' }, 2)
}

// 面板值：{属性名: 值}
let VALUES = {}
const vf = arg('values-file')
if (vf) {
  try { VALUES = JSON.parse(fs.readFileSync(vf, 'utf8')) || {} }
  catch (e) { say('values-file 读不了：' + e.message) }
}
const LABELS = Object.keys(VALUES).filter(k => String(VALUES[k]).trim())

// ── 连浏览器（只连，不起） ───────────────────────────────────────────
// 基座根：脚本可能被放到 workspace 的 skills/ 下，也可能在插件里 —— 两个都试
const ROOT_CANDS = [
  PLUGIN,
  process.env.PDD_PLUGIN || '',
  'E:/360MoveData/Users/Administrator/Desktop/DSAgent-Plugin',
  'E:\\360MoveData\\Users\\Administrator\\Desktop\\DSAgent-Plugin'
].filter(Boolean)
const pickRoot = () => ROOT_CANDS.find(r => fs.existsSync(path.join(r, 'node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js')))
       || ROOT_CANDS.find(r => fs.existsSync(path.join(r, 'skills/pdd-publish/steps/step6.mjs')))
const ROOT = pickRoot()
if (!ROOT) {
  say('找不到基座根（puppeteer-core / steps）。试过：' + ROOT_CANDS.join(' | '))
  finish({ ok: false, reason: 'no-plugin-root', tried: ROOT_CANDS }, 3)
}
say('基座根：' + ROOT)
const pptrPath = path.join(ROOT, 'node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js')
const step6Path = path.join(ROOT, 'skills/pdd-publish/steps/step6.mjs')
if (!fs.existsSync(pptrPath)) {
  say('找不到 puppeteer-core：' + pptrPath)
  finish({ ok: false, reason: 'no-puppeteer', tried: pptrPath }, 3)
}
const { default: puppeteer } = await import(pathToFileURL(pptrPath).href)
const step6 = await import(pathToFileURL(step6Path).href)

let browser
try {
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null })
} catch (e) {
  say(`连不上拼多多浏览器（端口 ${PORT}）：请先双击 装饰画工场.bat`)
  finish({ ok: false, reason: 'no-browser', port: PORT, error: String(e.message).slice(0, 200) }, 3)
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
const EDIT_URL = `https://mms.pinduoduo.com/goods/goods_add/index?type=edit&goods_id=${ITEM}`

const page = await browser.newPage()
try {
  say(`打开编辑页：${EDIT_URL}`)
  await page.goto(EDIT_URL, { waitUntil: 'domcontentloaded', timeout: 90000 })
  // 等页面把表单渲染出来（最多 40 秒，滚动触发懒加载）
  // ★ 判据不能只看 form-item 数量：编辑页字段是分批渲染的（先 1 个运费模板，再补轮播图/标题）。
  //   所以「等到商品标题出现」才算页面加载完成，之后再判断有没有属性区 —— 否则会误报 no-attr-area。
  // 页面字段原始清单（含没有下拉的基础字段，用于取证）
  const rawLabels = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="beast-core-form-item"]')]
    .map(it => ({
      label: (it.querySelector('label')?.textContent || '').replace(/[*＊\s]/g, '').replace(/^重要/, '').slice(0, 14),
      sel: !!it.querySelector('[data-testid="beast-core-select"]')
    })).filter(x => x.label))
    .catch(() => [])

  let map = {}
  let raw = []
  for (let i = 0; i < 12; i++) {          // 最多 60 秒
    await sleep(5000)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {})
    map = await step6.mapLabelsToFormIds(page)
    raw = await rawLabels()
    if (raw.length >= 5) break            // 基础字段都渲染出来了 = 页面加载完
  }
  say(`页面字段 ${raw.length} 个：${raw.map(r => r.label + (r.sel ? '(下拉)' : '')).join(',') || '（空）'}`)
  if (raw.length < 5) say('⚠️ 编辑页 60 秒只渲染出 ' + raw.length + ' 个字段，可能是登录态过期或页面卡住')
  const pageLabels = Object.keys(map)
  say(`扫到 form-item ${pageLabels.length} 个：${pageLabels.join(',') || '（空）'}`)

  // 页面上的「属性候选」= form-item 里的 select；基础字段（轮播图/标题/规格…）也在 map 里，
  // 所以判据用「面板值里的属性名，页面有没有」来定，别拿 form-item 总数说事。
  const hitLabels = LABELS.filter(l => pageLabels.includes(l))
  const attrLabelCount = pageLabels.filter(l => /风格|带框|幅数|图案|材质|空间|产地|工艺|品牌|资质|形式/.test(l)).length

  if (!hitLabels.length) {
    const txt = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400)).catch(() => '')
    say('❌ 这个页面上没有我们要填的属性区（no-attr-area）')
    say('   面板值里的属性名：' + (LABELS.join(',') || '（空）'))
    say('   页面字段：' + (pageLabels.join(',') || '（空）'))
    say('   结论：拼多多已发布商品的编辑页不含类目属性；属性只能在**发布那一次**写对。')
    say('   页面文本头：' + txt.slice(0, 200))
    finish({
      ok: false,
      reason: 'no-attr-area',
      goodsId: ITEM,
      url: EDIT_URL,
      pageLabels,
      rawFields: raw.map(r => r.label),
      wantedLabels: LABELS,
      attrLabelCount,
      hint: '拼多多编辑页没有属性区；属性以发布时为准（step6 已逐项回读校验）'
    }, 4)
  }

  say(`属性区命中 ${hitLabels.length}/${LABELS.length} 项：${hitLabels.join(',')}`)
  const res = await step6.step6_fillAttributes(page, { values: VALUES, catId: CAT || undefined, strict: true })
  const okCount = (res.results || []).filter(r => r.ok).length
  say(`填属性：成功 ${okCount} / 目标 ${LABELS.length}` + (res.errors?.length ? `；错误 ${res.errors.join(' / ')}` : ''))
  if (res.unmapped?.length) say('页面没有这些属性：' + res.unmapped.join(','))

  if (!CONFIRM) {
    say('（没加 --confirm，只填不保存）')
    finish({ ok: true, filled: okCount, results: res.results, unmapped: res.unmapped || [], saved: false, goodsId: ITEM }, 0)
  }

  // 保存：拼多多编辑页底部是「保存草稿」/「提交」；优先点「提交」
  const clicked = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button,a')].filter(b => /^(提交|保存|保存草稿|发布)$/.test((b.innerText || '').trim()))
    const b = btns.find(x => (x.innerText || '').trim() === '提交') || btns[0]
    if (!b) return ''
    b.click()
    return (b.innerText || '').trim()
  }).catch(() => '')
  say('点按钮：' + (clicked || '（没找到提交/保存按钮）'))
  await sleep(9000)
  const after = await page.evaluate(() => ({ u: location.href, t: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 220) })).catch(() => ({ u: '', t: '' }))
  const done = /success|goods_list/.test(after.u)
  say((done ? 'OK 已保存 ' : 'WARN 没确认到成功页 ') + after.u)
  finish({ ok: true, filled: okCount, results: res.results, saved: done, goodsId: ITEM, url: after.u }, done ? 0 : 8)
} finally {
  await page.close().catch(() => {})
  await browser.disconnect().catch(() => {})
}
