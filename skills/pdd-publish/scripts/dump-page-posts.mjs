// dump-page-posts.mjs —— 打开在售商品的编辑页，hook 页面全部 glide POST，看「保存」发什么
// 用法：node dump-page-posts.mjs --goods <goodsId> [--cdp 17755]
import puppeteer from 'puppeteer-core'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

const PLUGIN = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..')
const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const CDP = arg('cdp', '17755')
const goodsId = arg('goods', '')
const BASE = 'https://mms.pinduoduo.com'
const OUT = path.join(PLUGIN, 'artifacts', 'pdd-publish-by-copy')
fs.mkdirSync(OUT, { recursive: true })

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${CDP}`, defaultViewport: null })
const page = await browser.newPage()
await page.setViewport({ width: 1440, height: 900 })

let n = 0
page.on('request', req => {
  try {
    if (req.method() !== 'POST') return
    const u = req.url()
    if (!/pinduoduo/.test(u)) return
    const pd = req.postData()
    if (!pd) return
    n++
    console.log(`[POST] ${u.replace(/^https?:\/\/[^/]+/, '')} (${pd.length}B)`)
    if (pd.length >= 300) {
      const f = path.join(OUT, `page-post-${n}.json`)
      fs.writeFileSync(f, '# url: ' + u + '\n\n' + pd)
      console.log('   → ' + f + `  (${Math.round(pd.length / 1024)}KB)`)
    }
  } catch { }
})

console.log('打开编辑页: goods_add/index?goods_id=' + goodsId)
await page.goto(`${BASE}/goods/goods_add/index?goods_id=${goodsId}&from=edit`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
await new Promise(r => setTimeout(r, 25000))

// 滚到底触发懒加载
for (const f of [1, 0.5, 1]) {
  await page.evaluate(f => window.scrollTo(0, document.body.scrollHeight * f), f).catch(() => { })
  await new Promise(r => setTimeout(r, 3000))
}
console.log('=== 25s+滚动完毕。页面里的保存按钮：')
const btns = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => (b.innerText || '').replace(/\s+/g, '')).filter(t => t && t.length < 12))
console.log(JSON.stringify(btns))
console.log('保持 60s 窗口给你手动点保存（或自动点「保存并返回」）：')
const target = await page.evaluate(() => {
  const c = [...document.querySelectorAll('button')].filter(e => /保存并返回|保存/.test((e.innerText || '').replace(/\s+/g, '')))
  if (!c.length) return null
  c[0].scrollIntoView({ block: 'center' })
  const r = c[0].getBoundingClientRect()
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), label: c[0].innerText }
})
if (target) {
  console.log('点按钮:', JSON.stringify(target))
  await page.mouse.click(target.x, target.y)
} else {
  console.log('没找到保存按钮')
}
await new Promise(r => setTimeout(r, 15000))
console.log('done, 共 ' + n + ' 个 POST')
await browser.disconnect()
