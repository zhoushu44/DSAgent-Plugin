// 第2步：仅测试 HTTP 图片上传到图片空间；不上传商品数据、不创建草稿、不提交上架。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = process.cwd()
const DIR = 'E:\\360MoveData\\Users\\Administrator\\Desktop\\newapi\\工场数据\\上架图\\1209_175031_2'
const items = [
  { role: '主图', file: '01_1x1_b6df7f.jpg' },
  { role: 'SKU图-30x40cm', file: '01_1x1_b6df7f.jpg' },
  { role: 'SKU图-40x60cm', file: '02_1x1_dc4d60.jpg' },
  { role: '详情图', file: 'det_01_37ee14.jpg' },
]
for (const it of items) if (!fs.existsSync(path.join(DIR, it.file))) throw new Error('图片不存在：' + it.file)

const { preuploadProductImages } = await import(pathToFileURL(path.join(ROOT, 'lib/pdd-image-preupload.js')).href)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 180000 })
let page = null
try {
  page = await browser.newPage()
  const p = page
  await p.goto('https://mms.pinduoduo.com/goods/goods_list', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(6000)
  if (/login/.test(p.url())) throw new Error('登录态失效')
  const unique = [...new Set(items.map(i => path.join(DIR, i.file)))]
  const up = await preuploadProductImages(p, { images: unique }, { log: m => console.log(m) })
  const byPath = new Map(up.files.map(f => [f.path, f]))
  const report = items.map(it => {
    const f = byPath.get(path.join(DIR, it.file))
    return { role: it.role, file: it.file, ok: !!f?.url, url: f?.url || null, fileId: f?.fileId ?? null }
  })
  const out = path.join(ROOT, 'artifacts/pdd-publish-http/step2-image-upload.json')
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ out, report }, null, 2))
  if (report.some(r => !r.ok)) process.exitCode = 2
} finally { await page?.close().catch(() => {}); browser.disconnect() }
