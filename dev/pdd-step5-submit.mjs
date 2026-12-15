// 第5步：提交用户已确认的既有草稿上架；不修改草稿内容。
import puppeteer from 'puppeteer-core'
const [commitId, goodsId] = process.argv.slice(2)
if (commitId !== '208398746080' || goodsId !== '1040571932491') throw new Error('草稿 ID 与已确认草稿不一致')
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 120000 })
let page = null
try {
  page = await browser.newPage()
  await page.goto('https://mms.pinduoduo.com/goods/goods_list', { waitUntil: 'domcontentloaded', timeout: 60000 })
  if (/login/.test(page.url())) throw new Error('登录态失效')
  const r = await page.evaluate(async (c, g) => {
    const resp = await fetch('/glide/v2/mms/edit/commit/submit', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goods_commit_id: c, goods_id: Number(g), is_onsale: true, third_type: 0, if_allow_submit_mall_checking: true }) })
    return { status: resp.status, text: await resp.text() }
  }, commitId, goodsId)
  console.log(JSON.stringify(r))
} finally {
  await page?.close().catch(() => {})
  browser.disconnect()
}
