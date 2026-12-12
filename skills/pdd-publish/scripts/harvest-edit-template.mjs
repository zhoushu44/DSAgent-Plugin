// harvest-edit-template.mjs —— 采类目原生提交体模板
// 打开在售商品的「编辑」页 → 让页面自己点「提交」→ hook action/edit 请求体 → abort（不真发）
// 产物：artifacts/pdd-native-props/cat<catId>_<shopKey>.json（publish_by_copy 的模板模式直接吃）
// 用法：node harvest-edit-template.mjs --goods <在售商品ID> --shop <shopKey> [--cdp 17755]
import puppeteer from 'puppeteer-core'
import * as fs from 'node:fs'
import * as path from 'node:path'

const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const CDP = arg('cdp', '17755')
const goodsId = arg('goods', '')
const shopKey = arg('shop', 'pdd_mms_800050996')
const BASE = 'https://mms.pinduoduo.com'
const OUTDIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..', 'artifacts', 'pdd-native-props')
fs.mkdirSync(OUTDIR, { recursive: true })

if (!goodsId) { console.error('缺 --goods <在售商品ID>'); process.exit(1) }

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${CDP}`, defaultViewport: null, protocolTimeout: 300000 })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log('[harvest]', ...a)

try {
  // 复用已有的 goods_list 页
  const list = (await browser.pages()).find(p => /goods_list/.test(p.url()))
  if (!list) throw new Error('没有 goods_list 页，请先打开商家后台')
  await list.bringToFront()

  const clicked = await list.evaluate(id => {
    const tables = [...document.querySelectorAll('table')]
    let best = null
    tables.forEach(t => { const n = t.querySelectorAll('tbody tr').length; if (!best || n > best.n) best = { t, n } })
    const tr = best && [...best.t.querySelectorAll('tbody tr')].find(x => (x.innerText || '').includes(id))
    if (!tr) return false
    const btn = [...tr.querySelectorAll('*')].find(e => (e.innerText || '').trim() === '编辑' && e.children.length === 0)
    if (!btn) return false
    btn.scrollIntoView({ block: 'center' }); btn.click(); return true
  }, goodsId)
  log('点编辑:', clicked)
  if (!clicked) process.exit(1)
  await sleep(15000)

  const editPage = (await browser.pages()).filter(p => /type=edit/.test(p.url())).pop()
  if (!editPage) throw new Error('编辑页没开')
  log('编辑页:', editPage.url())
  await sleep(15000)

  let tpl = null
  await editPage.setRequestInterception(true)
  editPage.on('request', async req => {
    if (/goodsCommit\/action\/edit/.test(req.url()) && req.method() === 'POST' && !tpl) {
      tpl = req.postData() || ''
      log('★ 抓到 action/edit body:', tpl.length, 'bytes')
      await req.abort('aborted').catch(() => { })
      return
    }
    try { await req.continue() } catch { }
  })

  await editPage.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(x => ['提交', '提交并返回'].includes((x.innerText || '').trim()))
    if (btn) { btn.scrollIntoView({ block: 'center' }); btn.click(); return btn.innerText }
    return null
  })
  log('已点提交（请求会被 abort，不会真发）')
  for (let i = 0; i < 50 && !tpl; i++) await sleep(1000)
  if (!tpl) { console.error('60s 没抓到 action/edit —— 页面可能有校验弹窗'); process.exit(1) }

  await editPage.setRequestInterception(false).catch(() => { })
  const body = JSON.parse(tpl)
  // 从 body 本身取类目（不依赖页面 DOM）
  const catId = body.cat_id || 9829
  const outFile = path.join(OUTDIR, `cat${catId}_${shopKey}.json`)
  fs.writeFileSync(outFile, JSON.stringify({
    harvested_at: new Date().toISOString(),
    from_goods: goodsId,
    cat_id: catId,
    goods_properties_tpl: body.goods_properties || [],
    propertys_tid: body.propertys_tid || null,
    full_body_tpl: body,
  }, null, 2))
  log('✅ 模板已存 →', outFile)
  log('   字段数:', Object.keys(body).length, '| 属性:', (body.goods_properties || []).length, '| propertys_tid:', body.propertys_tid)
  await browser.disconnect()
} catch (e) {
  console.error('❌', e.message)
  try { await browser.disconnect() } catch { }
  process.exit(1)
}
