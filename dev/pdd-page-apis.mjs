// 只读：打开草稿编辑页，抓页面自己拉的类目属性模板与规格接口，对比模板里的属性定义。
// 不点任何按钮、不发任何写请求。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const PLUGIN = path.resolve(HERE, '..')
const SHARED = path.join(PLUGIN, 'skills', '_shared')
const [shopKey, commitId, goodsId] = process.argv.slice(2)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const { launchNoWindowStealth } = await import(pathToFileURL(path.join(SHARED, 'pdd-launch.mjs')).href)
const l = await launchNoWindowStealth(shopKey, puppeteer, { visible: true })
try {
  const p = await l.browser.newPage()
  const captured = []
  p.on('response', async r => {
    try {
      const u = r.url()
      if (!/mms\.pinduoduo\.com/.test(u)) return
      if (/\.(js|css|png|jpg|jpeg|gif|svg|woff2?|ico|map)(\?|$)/i.test(u)) return
      const t = await r.text()
      captured.push({ url: u.replace('https://mms.pinduoduo.com', ''), status: r.status(), text: t })
    } catch { }
  })
  await p.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
  await sleep(20000)
  console.log('final url', p.url())
  console.log('--- 接口清单 ---')
  for (const c of captured) console.log(c.status, c.url.slice(0, 110), 'len=' + c.text.length)
  const out = path.join(PLUGIN, 'artifacts', 'pdd-publish-http', 'draft-page-apis.json')
  fs.writeFileSync(out, JSON.stringify(captured, null, 1))
  console.log('已落盘 →', out, captured.length, '条')
  // 把含 propertys / property 的接口正文摘要打出来
  for (const c of captured) {
    if (!/propert|prop|template/i.test(c.url)) continue
    console.log('\n=== ' + c.url + ' ===')
    console.log(c.text.slice(0, 2500))
  }
} finally { try { await l.close() } catch { } }
