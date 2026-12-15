// 第4步：手动选择类目「现代装饰画」。仅操作类目页，不保存商品、不提交上架。
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const MAIN = 'E:\\360MoveData\\Users\\Administrator\\Desktop\\newapi\\工场数据\\上架图\\1209_175031_2\\01_1x1_b6df7f.jpg'
const TITLE = '装饰画商品规格图片测试'
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 120000 })
const opened = []
try {
  const cat = await browser.newPage(); opened.push(cat)
  await cat.goto('https://mms.pinduoduo.com/goods/category?msfrom=mms_sidenav', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await cat.waitForSelector('input[placeholder*="商品标题"]', { timeout: 30000 })
  await sleep(5000)
  await cat.evaluate(t => {
    const input = document.querySelector('input[placeholder*="商品标题"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, t)
    input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }))
  }, TITLE)
  let inputs = await cat.$$('input[type=file]')
  if (!inputs.length) {
    await cat.evaluate(() => [...document.querySelectorAll('div,span,button')].find(e => /上传图片/.test(e.innerText || ''))?.click())
    await sleep(2000); inputs = await cat.$$('input[type=file]')
  }
  await inputs[0].uploadFile(MAIN)
  await inputs[0].evaluate(el => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) })
  await cat.waitForFunction(() => /\(1\/10\)|预览|更换/.test(document.body?.innerText || ''), { timeout: 30000 })
  await sleep(3000)

  const candidates = await cat.evaluate(() => [...document.querySelectorAll('*')]
    .filter(e => e.children.length === 0 && /选择分类/.test((e.textContent || '').trim()) && e.getBoundingClientRect().width > 0)
    .map(e => ({ tag: e.tagName, cls: e.className, text: (e.textContent || '').trim(), html: e.parentElement?.outerHTML?.slice(0, 700) })))
  const pos = await cat.evaluate(() => {
    const btn = document.querySelector('button[data-tracking-viewid="choose_cate_new"]')
    if (!btn) return null
    btn.scrollIntoView({ block: 'center' })
    const r = btn.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: r.width, h: r.height }
  })
  if (!pos || pos.w < 20 || pos.h < 10) throw new Error('「选择分类」按钮不可见')
  await cat.mouse.click(pos.x, pos.y)
  await sleep(5000)

  const dialog = await cat.evaluate(() => ({
    url: location.href,
    inputs: [...document.querySelectorAll('input')].map(i => ({ placeholder: i.placeholder, value: i.value })).filter(i => i.placeholder || i.value),
    bodyTail: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(-3500),
    modern: [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /现代装饰画/.test((e.textContent || '').trim()) && e.getBoundingClientRect().width > 0).map(e => ({ tag: e.tagName, cls: e.className, text: (e.textContent || '').trim(), parent: e.parentElement?.outerHTML?.slice(0, 500) })).slice(0, 5),
  }))
  const out = path.join(ROOT, 'artifacts/pdd-publish-http/step4-category-picker.json')
  fs.writeFileSync(out, JSON.stringify({ candidates, dialog }, null, 2))
  console.log(JSON.stringify({ out, candidates, dialog }, null, 2))
} finally {
  for (const p of opened.reverse()) await p.close().catch(() => {})
  browser.disconnect()
}
