// 第4步诊断：填标题+主图后点下一步，抓取点击后的页面与所有标签页 URL。
// 可能创建草稿，但不调用 action/edit / commit/submit，不会上架。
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
  await sleep(12000)
  const before = await cat.evaluate(() => ({
    url: location.href,
    titleValue: document.querySelector('input[placeholder*="商品标题"]')?.value || '',
    bodyTail: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(-1800),
    buttons: [...document.querySelectorAll('button')].map(b => ({ text: (b.innerText || '').trim().replace(/\s+/g, ''), disabled: !!b.disabled })).filter(b => /下一步/.test(b.text)),
  }))
  const clicked = await cat.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(x => /下一步/.test(x.innerText || ''))
    if (!btn) return 'no-btn'
    if (btn.disabled) return 'disabled'
    const r = btn.getBoundingClientRect()
    return { dom: true, x: r.x + r.width / 2, y: r.y + r.height / 2, text: btn.innerText.trim() }
  })
  if (clicked.dom) await cat.mouse.click(clicked.x, clicked.y); else throw new Error('下一步不可点：' + JSON.stringify(clicked))
  await sleep(25000)
  const pages = await browser.pages()
  const after = await cat.evaluate(() => ({
    url: location.href,
    bodyTail: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(-2200),
    dialogs: [...document.querySelectorAll('[role=dialog],.ant-modal')].map(d => (d.innerText || '').replace(/\s+/g, ' ').slice(0, 600)),
  })).catch(e => ({ error: String(e) }))
  const report = { before, clicked, after, pages: pages.filter(p => !p.isClosed()).map(p => p.url()) }
  const out = path.join(ROOT, 'artifacts/pdd-publish-http/step4-after-click.json')
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  for (const p of opened.reverse()) await p.close().catch(() => {})
  browser.disconnect()
}
