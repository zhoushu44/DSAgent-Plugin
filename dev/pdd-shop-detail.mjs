// 只读：调 on_shop/detail 看在售商品的 SKU 结构与 spec_id（pdd-works 已验证的接口）。不发写请求。
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'
const PLUGIN = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const [shopKey, goodsId] = process.argv.slice(2)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const { launchNoWindowStealth } = await import(pathToFileURL(path.join(PLUGIN, 'skills', '_shared', 'pdd-launch.mjs')).href)
const l = await launchNoWindowStealth(shopKey, puppeteer, { visible: true })
try {
  const p = await l.browser.newPage()
  await p.goto('https://mms.pinduoduo.com/goods/goods_list', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(8000)
  const r = await p.evaluate(async (gid) => {
    const res = await fetch('/glide/v2/mms/query/commit/on_shop/detail', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goods_id: Number(gid) }) })
    return await res.text()
  }, goodsId)
  let j = null; try { j = JSON.parse(r) } catch { }
  if (!j?.success) { console.log('FAIL', r.slice(0, 300)) }
  else {
    const d = j.result
    const skus = d.sku || d.skus || []
    console.log('goods_id', d.goods_id, '| cat', d.cat_id, '| propertys_tid', d.propertys_tid, '| market', d.market_price, '| SKU 数', skus.length)
    for (const s of skus) console.log(JSON.stringify({ id: s.id, sku_id: s.sku_id, price: s.price, multi: s.multi_price, limit: s.limit_quantity, qty: s.quantity, delta: s.quantity_delta, spec: (s.spec || []).map(x => `${x.parent_name}(${x.parent_id}):${x.spec_name}#${x.spec_id} custom=${x.is_custom}`) }))
    console.log('goods_properties', (d.goods_properties || d.goods_property_list || []).length)
  }
} finally { try { await l.close() } catch { } }
