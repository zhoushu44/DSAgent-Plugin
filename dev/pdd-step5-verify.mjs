// 上架后只读核对：在已登录浏览器里查商品在售状态、SKU、价格、库存、缩略图。
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
const ROOT = process.cwd()
const [goodsIdArg] = process.argv.slice(2)
const goodsId = Number(goodsIdArg)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 120000 })
let page = null
try {
  page = await browser.newPage()
  await page.goto('https://mms.pinduoduo.com/goods/goods_list', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(6000)
  if (/login/.test(page.url())) throw new Error('登录态失效')
  const post = (url, obj) => page.evaluate(async (u, bd) => {
    const r = await fetch(u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: bd })
    return await r.text()
  }, url, JSON.stringify(obj))
  const detailText = await post('/glide/v2/mms/query/commit/on_shop/detail', { goods_id: goodsId })
  const skuText = await post('/vodka/v2/mms/query/sku/info', { goodsId })
  let detail = null, sku = null
  try { detail = JSON.parse(detailText).result } catch { }
  try { sku = JSON.parse(skuText).result } catch { }
  const report = {
    goodsId,
    detailOk: !!detail,
    detailError: detail ? null : detailText.slice(0, 300),
    title: detail?.goods_name,
    cat: detail?.cat_id,
    description: detail?.goods_desc,
    onShopSkus: (detail?.sku || []).map(s => ({ spec: (s.spec || []).map(x => `${x.spec_name}#${x.spec_id}`), price: s.price, groupPrice: s.multi_price, quantity: s.quantity, limitQuantity: s.limit_quantity, image: s.thumb_url })),
    galleries: (detail?.galleries || []).map(g => ({ type: g.type, url: g.url, fileId: g.file_id })),
    skuInfo: sku ? (Array.isArray(sku) ? sku : (sku.list || sku.items || sku.skus || [sku])) : null,
    skuInfoRaw: sku ? null : skuText.slice(0, 300),
  }
  const out = path.join(ROOT, 'artifacts/pdd-publish-http/step5-verified.json')
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await page?.close().catch(() => {})
  browser.disconnect()
}
