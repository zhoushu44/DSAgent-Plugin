// 第4步：创建草稿 → 解析真实 spec_id → action/edit 保存 → 读取草稿核对。
// 严禁调用 commit/submit，不会上架。
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const DIR = 'E:\\360MoveData\\Users\\Administrator\\Desktop\\newapi\\工场数据\\上架图\\1209_175031_2'
const MAIN = path.join(DIR, '01_1x1_b6df7f.jpg')
const tpl = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/pdd-publish/templates/http-template-9829.json'), 'utf8'))
const body = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/pdd-publish-http/step3-candidate-body.json'), 'utf8'))
const product = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/pdd-publish-http/test-distinct-images.json'), 'utf8'))
const outDir = path.join(ROOT, 'artifacts/pdd-publish-http')

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 180000 })
const opened = []
let failed = null
try {
  const cat = await browser.newPage(); opened.push(cat)
  await cat.goto('https://mms.pinduoduo.com/goods/category?msfrom=mms_sidenav', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await cat.waitForSelector('input[placeholder*="商品标题"]', { timeout: 30000 })
  await sleep(5000)
  if (/login/.test(cat.url())) throw new Error('登录态失效')

  const titleSet = await cat.evaluate(t => {
    const input = document.querySelector('input[placeholder*="商品标题"]')
    if (!input) return false
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, t)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }, product.title)
  if (!titleSet) throw new Error('找不到商品标题输入框')

  let inputs = await cat.$$('input[type=file]')
  if (!inputs.length) {
    await cat.evaluate(() => [...document.querySelectorAll('div,span,button')].find(e => /上传图片/.test(e.innerText || ''))?.click())
    await sleep(2000)
    inputs = await cat.$$('input[type=file]')
  }
  if (!inputs.length) throw new Error('找不到图片上传控件')
  await inputs[0].uploadFile(MAIN)
  await inputs[0].evaluate(el => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) })
  await cat.waitForFunction(() => /\(1\/10\)|预览|更换/.test(document.body?.innerText || ''), { timeout: 30000 })

  // 平台没给推荐类目时，手动选「家居饰品 > 装饰画 > 现代装饰画」并确认。
  const needsManualCategory = await cat.evaluate(() => /暂无推荐的分类/.test(document.body?.innerText || ''))
  if (needsManualCategory) {
    const picker = await cat.evaluate(() => {
      const btn = document.querySelector('button[data-tracking-viewid="choose_cate_new"]')
      if (!btn) return null
      btn.scrollIntoView({ block: 'center' })
      const r = btn.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    if (!picker) throw new Error('找不到「选择分类」按钮')
    await cat.mouse.click(picker.x, picker.y)
    await sleep(4000)
    const option = await cat.evaluate(() => {
      const el = [...document.querySelectorAll('.choose-category')].find(e => (e.textContent || '').trim() === '家居饰品>装饰画>现代装饰画' && e.getBoundingClientRect().width > 0)
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    if (!option) throw new Error('类目选择器里找不到「家居饰品>装饰画>现代装饰画」')
    await cat.mouse.click(option.x, option.y)
    await sleep(2500)
    const confirm = await cat.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').replace(/\s+/g, '') === '确认' && b.getBoundingClientRect().width > 0 && !b.disabled)
      if (!btn) return null
      const r = btn.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    if (!confirm) throw new Error('类目选择器里找不到可用的「确认」按钮')
    await cat.mouse.click(confirm.x, confirm.y)
    await sleep(3500)
    const selected = await cat.evaluate(() => /现代装饰画/.test(document.body?.innerText || '') && !/暂无推荐的分类/.test(document.body?.innerText || ''))
    if (!selected) throw new Error('手动选择类目后，页面仍未显示已选类目')
  }

  const click = await cat.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(x => /下一步/.test(x.innerText || ''))
    if (!btn) return 'no-btn'
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return 'disabled'
    btn.scrollIntoView({ block: 'center' })
    const r = btn.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (!click?.x) throw new Error('下一步按钮不可用：' + JSON.stringify(click))
  const openedAfterClick = []
  cat.on('popup', p => openedAfterClick.push(p))
  const navResponses = []
  cat.on('response', r => { if (/goods_add|category|predict|goodsCommit/i.test(r.url())) navResponses.push({ status: r.status(), url: r.url().slice(0, 160) }) })
  await cat.mouse.click(click.x, click.y)
  await sleep(12000)
  const clickState = await cat.evaluate(() => ({
    url: location.href,
    bodyTail: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(-1800),
    dialogs: [...document.querySelectorAll('[role=dialog], .ant-modal')].map(d => (d.innerText || '').replace(/\s+/g, ' ').slice(0, 800)),
  })).catch(e => ({ error: String(e) }))
  fs.writeFileSync(path.join(outDir, 'step4-next-click-state.json'), JSON.stringify({ click, clickState, popups: openedAfterClick.map(p => p.url()), navResponses: navResponses.slice(-30) }, null, 2))

  // 平台可能在本页跳转，也可能开新标签页；两种都认。
  const isDraftPage = p => !p.isClosed() && p !== cat && /goods_add/.test(p.url()) && /[?&]goods_id=\d+/.test(p.url())
  let add = null
  for (let i = 0; i < 78 && !add; i++) {
    add = (await browser.pages()).find(isDraftPage)
    if (!add) add = openedAfterClick.find(isDraftPage)
    if (!add) await sleep(1000)
  }
  if (!add) throw new Error('点击下一步后 90 秒没有进入新商品页；状态已写入 step4-next-click-state.json')
  opened.push(add)
  const m = add.url().match(/[?&]id=(\d+).*?[?&]goods_id=(\d+)/)
  if (!m) throw new Error('新商品页 URL 无法解析：' + add.url())
  const commitId = m[1], goodsId = Number(m[2])
  body.goods_id = goodsId; body.goods_commit_id = commitId

  const post = (url, obj) => add.evaluate(async (u, bd) => {
    const r = await fetch(u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: bd })
    return { status: r.status, text: await r.text() }
  }, url, JSON.stringify(obj))
  const json = r => { try { return JSON.parse(r.text) } catch { return null } }

  const dims = await post('/glide/v2/mms/query/spec/name/list', { cat_id: 9829 })
  const dim = (json(dims)?.result || []).find(d => (d.label || d.value || d.name) === '尺寸' && d.is_recommended === true)
  if (!dim?.id) throw new Error('平台尺寸维度读取失败：' + dims.text.slice(0, 300))
  const names = product.specs[0].values
  const specs = await post('/glide/v2/mms/query/batch/spec/by/name', { cat_id: 9829, spec_vos: names.map(spec_name => ({ parent_id: dim.id, spec_name })) })
  const ids = new Map((json(specs)?.result?.success_result || []).map(x => [`${x.parent_id}|${x.spec_name}`, x.spec_id]))
  if (ids.size !== names.length) throw new Error('规格 ID 解析不完整：' + specs.text.slice(0, 500))

  for (const sku of body.skus) for (const sp of sku.spec) {
    sp.parent_id = dim.id
    sp.spec_id = ids.get(`${dim.id}|${sp.spec_name}`)
    sp.is_custom = 0
  }

  // 第二处规格清单：按本次规格重建，平台落库时必须与 SKU 完全一致。
  const nonSpec = (tpl.goods_properties || []).filter(p => !Number(p.parent_spec_id))
  const prototype = (tpl.goods_properties || []).find(p => Number(p.parent_spec_id))
  if (!prototype) throw new Error('模板里没有规格属性原型')
  const specProps = names.map(name => ({ ...structuredClone(prototype), value: name, parent_spec_id: dim.id, spec_id: ids.get(`${dim.id}|${name}`) }))
  body.goods_properties = [...nonSpec, ...specProps]

  const saved = await post('/glide/mms/goodsCommit/action/edit', body)
  const savedJson = json(saved)
  if (!savedJson?.success) throw new Error('草稿保存失败：' + saved.text.slice(0, 500))
  fs.writeFileSync(path.join(outDir, 'step4-saved-body.json'), JSON.stringify(body, null, 2))

  const detailPage = await browser.newPage(); opened.push(detailPage)
  let detail = null
  detailPage.on('response', async r => {
    try { if (/query\/commit\/detail/.test(r.url())) { const t = await r.text(); if (t.length > 3000) detail = JSON.parse(t).result } } catch { }
  })
  await detailPage.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 })
  for (let i = 0; i < 60 && !detail; i++) await sleep(1000)
  if (!detail) throw new Error('草稿保存成功，但 60 秒内没读到平台草稿详情')
  fs.writeFileSync(path.join(outDir, 'step4-draft-detail.json'), JSON.stringify(detail, null, 2))

  const skus = detail.sku || []
  const specItems = (detail.goods_property_list || []).filter(p => Number(p.parent_spec_id))
  const stale = /测试待删|新中式装饰画 1141|50x70cm|1603054796/
  const report = {
    goodsId, commitId, submitted: false,
    title: detail.goods_name,
    description: detail.goods_desc,
    skus: skus.map(s => ({ spec: (s.spec || []).map(x => `${x.spec_name}#${x.spec_id}`), price: s.price, groupPrice: s.multi_price, quantity: s.quantity, quantityDelta: s.quantity_delta, limitQuantity: s.limit_quantity, image: s.thumb_url })),
    galleries: (detail.galleries || []).map(g => ({ type: g.type, url: g.url, fileId: g.file_id })),
    specPropertyItems: specItems.map(p => `${p.value}#${p.spec_id}`),
    staleDataRemaining: stale.test(JSON.stringify(detail)),
    checks: {
      twoSkus: skus.length === 2,
      skuSpecsMatch: JSON.stringify(skus.map(s => s.spec?.[0]?.spec_name).sort()) === JSON.stringify([...names].sort()),
      propertySpecsMatch: JSON.stringify(specItems.map(p => p.value).sort()) === JSON.stringify([...names].sort()),
      distinctSkuImages: new Set(skus.map(s => s.thumb_url)).size === 2,
    },
  }
  fs.writeFileSync(path.join(outDir, 'step4-check.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  if (Object.values(report.checks).some(v => !v) || report.staleDataRemaining) process.exitCode = 2
} catch (e) {
  failed = e
  console.error('STEP4_FAILED', String(e?.message || e))
  process.exitCode = 1
} finally {
  for (const p of opened.reverse()) await p.close().catch(() => {})
  browser.disconnect()
}
if (failed) throw failed
