// 打开草稿编辑页，只抓取页面自己发出的 action/edit 请求体（不点提交、不发任何写请求）。
// 用法：node dev/pdd-capture-edit-body.mjs <shopKey> <commitId> <goodsId>
// 做法：挂 request 监听后，在页面里触发一次「会被前端校验拦下」的动作是不行的；
//      这里改为只等页面自然发出的保存请求（草稿页打开时通常会有一次 autosave/is_auto_save）。
//      若等待期内没有出现，则打印已捕获的接口清单并退出，不做任何点击。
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
  const reqs = []
  const resps = []
  p.on('request', req => {
    try {
      const u = req.url()
      if (!/goodsCommit\/action\/edit|commit\/submit|commit\/save|goodsCommit\/check|validate/i.test(u)) return
      reqs.push({ url: u.replace('https://mms.pinduoduo.com', ''), method: req.method(), postData: req.postData() || '' })
    } catch { }
  })
  p.on('response', async r => {
    try {
      const u = r.url()
      if (!/goodsCommit\/action\/edit|commit\/submit|commit\/save|goodsCommit\/check|validate/i.test(u)) return
      resps.push({ url: u.replace('https://mms.pinduoduo.com', ''), status: r.status(), text: await r.text() })
    } catch { }
  })
  await p.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
  await sleep(25000)
  console.log('final url', p.url())
  console.log('捕获到写请求', reqs.length, '条；响应', resps.length, '条')
  for (const r of reqs) {
    console.log('\n=== REQ', r.method, r.url, 'bodyLen=' + r.postData.length, '===')
    let j = null
    try { j = JSON.parse(r.postData) } catch { }
    if (j) {
      console.log('顶层字段数', Object.keys(j).length, '| skus', (j.skus || j.sku || []).length, '| is_auto_save', j.is_auto_save, '| validate_message', JSON.stringify(j.validate_message).slice(0, 200), '| validate_message_v2', JSON.stringify(j.validate_message_v2).slice(0, 300))
      const out = path.join(PLUGIN, 'artifacts', 'pdd-publish-http', 'page-edit-body.json')
      fs.writeFileSync(out, JSON.stringify(j, null, 1))
      console.log('已落盘 →', out)
    } else console.log(r.postData.slice(0, 500))
  }
  for (const r of resps) console.log('\n=== RESP', r.status, r.url, '===\n' + r.text.slice(0, 600))
  if (!reqs.length) console.log('\n等待期内页面没有自发写请求（没有 autosave）。不做任何点击，退出。')
} finally { try { await l.close() } catch { } }
