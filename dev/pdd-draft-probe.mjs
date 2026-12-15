// 只读诊断：打开草稿编辑页，抓页面自己发的 commit/detail 响应，打印 skus 原始结构。
// 不点任何按钮、不发写请求；读完直接关闭。
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const PLUGIN = path.resolve(HERE, '..')
const SHARED = path.join(PLUGIN, 'skills', '_shared')
const [shopKey, commitId, goodsId, mode = 'draft'] = process.argv.slice(2)
const { launchNoWindowStealth } = await import(pathToFileURL(path.join(SHARED, 'pdd-launch.mjs')).href)
const l = await launchNoWindowStealth(shopKey, puppeteer, { visible: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
try {
  const p = await l.browser.newPage()
  const captured = []
  p.on('response', async r => {
    try {
      if (/commit\/detail|on_shop\/detail|goodsCommit\/action\/edit|spec\/by\/name|spec\/name\/list/.test(r.url())) {
        const t = await r.text()
        captured.push({ url: r.url().replace('https://mms.pinduoduo.com', ''), status: r.status(), text: t })
      }
    } catch { }
  })
  const url = mode === 'shop'
    ? `https://mms.pinduoduo.com/goods/goods_add/index?type=edit&goods_id=${goodsId}`
    : `https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
  for (let i = 0; i < 40 && !captured.some(c => /detail/.test(c.url) && c.text.length > 3000); i++) await sleep(1000)
  await sleep(3000)
  console.log('final url', p.url())
  console.log('captured', captured.map(c => `${c.status} ${c.url} len=${c.text.length}`).join('\n  '))
  const det = captured.find(c => /detail/.test(c.url) && c.text.length > 3000)
  if (!det) { console.log('NO DETAIL'); }
  else {
    const j = JSON.parse(det.text)
    const d = j.result || j
    console.log('top keys', Object.keys(d).length, 'cat', d.cat_id, 'propertys_tid', d.propertys_tid, 'goods_commit_id', d.goods_commit_id)
    const arr = d.sku || d.skus || []
    console.log('sku container', d.sku ? 'sku' : (d.skus ? 'skus' : 'NONE'), 'n=', arr.length)
    for (const s of arr) console.log(JSON.stringify(s))
    for (const k of Object.keys(d)) if (/spec|size/i.test(k)) console.log('SPEC-KEY', k, JSON.stringify(d[k]).slice(0, 600))
    console.log('goods_properties', (d.goods_properties || []).map(g => `${g.ref_pid}/${g.template_pid}:${g.vid ?? ''}:${String(g.value ?? g.content ?? '').slice(0, 20)}`).join(' | '))
    console.log('goods_name', d.goods_name, '| tiny', d.tiny_name, '| market', d.market_price, d.market_price_in_yuan, '| gallery', (d.gallery || d.galleries || []).length)
    console.log('ALL KEYS', Object.keys(d).join(','))
  }
} finally { try { await l.close() } catch { } }
