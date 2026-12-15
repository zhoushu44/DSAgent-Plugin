// 只读诊断：重现类目页卡住时的页面状态；不上传图片、不点击、不创建商品。
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 120000 })
let page = null
try {
  page = await browser.newPage()
  await page.goto('https://mms.pinduoduo.com/goods/category?msfrom=mms_sidenav', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder*="商品标题"]', { timeout: 30000 })
  await sleep(6000)
  const state = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    text: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(-5000),
    buttons: [...document.querySelectorAll('button')].map(b => ({ text: (b.innerText || '').trim().replace(/\s+/g, ''), disabled: !!b.disabled, ariaDisabled: b.getAttribute('aria-disabled') })).filter(b => b.text),
    inputs: [...document.querySelectorAll('input')].map(i => ({ type: i.type, placeholder: i.placeholder, value: i.value })),
  }))
  const out = path.join(ROOT, 'artifacts/pdd-publish-http/step4-category-state.json')
  fs.writeFileSync(out, JSON.stringify(state, null, 2))
  console.log(JSON.stringify({ out, url: state.url, buttons: state.buttons, text: state.text.slice(-2500) }, null, 2))
} finally {
  await page?.close().catch(() => {})
  browser.disconnect()
}
