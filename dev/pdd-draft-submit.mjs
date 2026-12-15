// 在既有草稿上完成提交：读平台已落库的 SKU 身份 → 回填 → action/edit → commit/submit。
// 不新开草稿。body 以模板为底，SKU 身份取自平台草稿详情。
// 用法：node dev/pdd-draft-submit.mjs <shopKey> <commitId> <goodsId>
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

// 提交底稿：内置模板 + 本次商品的身份字段
const body = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'skills', 'pdd-publish', 'templates', 'http-template-9829.json'), 'utf8'))
const TITLE = '小清新兔子望月装饰画儿童房卧室奶油风挂画'
const GALLERY_URL = 'https://img.pddpic.com/mms-goods-image/2026-12-10/ae27b483-19ad-46ac-925c-5733206da79f.jpeg'
body.goods_name = TITLE
body.goods_desc = TITLE
body.tiny_name = '小清新兔子望月装饰画'
body.gallery = [{ url: GALLERY_URL, type: 1, file_id: 92689900215 }, { url: GALLERY_URL, type: 2, file_id: 92689900215 }]
body.image_url = ''
body.market_price = 9000
body.market_price_in_yuan = '90'
delete body.reject_reason; delete body.reject_status; delete body.check_status

const l = await launchNoWindowStealth(shopKey, puppeteer, { visible: true })
try {
  const p = await l.browser.newPage()
  await p.goto('https://mms.pinduoduo.com/goods/goods_list', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(8000)
  const post = async (url, obj) => p.evaluate(async (u, bd) => {
    const res = await fetch(u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: bd })
    return await res.text()
  }, url, JSON.stringify(obj))

  // ① 读平台已落库的草稿（抓编辑页自己发的 commit/detail，API 直调会限流）
  let detail = null
  const onResp = async r => {
    try {
      if (/query\/commit\/detail/.test(r.url())) { const t = await r.text(); if (t.length > 3000) detail = JSON.parse(t).result }
    } catch { }
  }
  const ep = await l.browser.newPage()
  ep.on('response', onResp)
  await ep.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => { })
  for (let i = 0; i < 40 && !detail; i++) await sleep(1000)
  await sleep(2000)
  await ep.close().catch(() => { })
  if (!detail) { console.log('没抓到草稿 detail'); process.exit(3) }
  const real = detail.sku || detail.skus || []
  console.log('平台 SKU 行数', real.length)

  // ② 用平台 SKU 行原样作为 skus（身份 + 规格 + 价格库存都是平台已接受的状态）
  body.goods_id = Number(goodsId)
  body.goods_commit_id = String(commitId)
  body.skus = real.map(s => {
    const o = { ...s }
    for (const k of ['sku_sn', 'carnival_price', 'reserve_quantity', 'thumb_url_file_id', 'thumb_url_status', 'thumb_url_is_deleted', 'batch_id', 'priority', 'ware_id', 'ware_biz_type', 'advice_price', 'spec_note_map', 'calendar_rule_id', 'hot_live_group', 'out_source_sku_id', 'dd_grocery_sku_params', 'sku_extended_attribute_dtos', 'sku_basic_property_dtos', 'delivery_schedule_dtos', 'outer_product_url', 'internal_product_url', 'vas_platform_install_convert_id', 'vas_platform_dismantle_and_home_install_convert_id', 'vas_platform_dismantle_taken_and_home_install_convert_id', 'activity_price', 'start_time', 'end_time', 'cspu_id', 'child_skus']) delete o[k]
    o.spec = s.spec.map(x => ({ parent_id: x.parent_id, parent_name: x.parent_name, spec_id: x.spec_id, spec_name: x.spec_name, is_custom: 0 }))
    o.multi_price_in_yuan = String(s.multi_price / 100); o.price_in_yuan = String(s.price / 100)
    o.quantity_delta = 0
    return o
  })
  console.log('提交 SKU：', body.skus.map(s => `${s.spec[0].spec_name} id=${s.id} sku_id=${s.sku_id} ${s.price_in_yuan}/${s.multi_price_in_yuan} qty=${s.quantity} delta=${s.quantity_delta}`).join('\n  '))
  fs.writeFileSync(path.join(PLUGIN, 'artifacts', 'pdd-publish-http', 'probe-submit-body.json'), JSON.stringify(body, null, 1))

  // ③ 暂存
  const r1 = await post('https://mms.pinduoduo.com/glide/mms/goodsCommit/action/edit', body)
  console.log('action/edit →', r1.slice(0, 200))
  await sleep(5200)

  // ④ 提交
  const r2 = await post('https://mms.pinduoduo.com/glide/v2/mms/edit/commit/submit', { goods_commit_id: String(commitId), goods_id: Number(goodsId), is_onsale: true, third_type: 0, if_allow_submit_mall_checking: true })
  console.log('commit/submit →', r2.slice(0, 300))
} finally { try { await l.close() } catch { } }
