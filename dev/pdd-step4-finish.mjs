// 第4步续跑：复用已创建的草稿，解析 spec_id → action/edit 保存 → 读草稿核对。
// 不新建草稿、不调用 commit/submit（不会上架）。
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const ROOT = process.cwd()
const outDir = path.join(ROOT, 'artifacts/pdd-publish-http')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const [commitId, goodsIdArg] = process.argv.slice(2)
if (!commitId || !goodsIdArg) throw new Error('用法：node dev/pdd-step4-finish.mjs <commitId> <goodsId>')
const goodsId = Number(goodsIdArg)
const tpl = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/pdd-publish/templates/http-template-9829.json'), 'utf8'))
const body = JSON.parse(fs.readFileSync(path.join(outDir, 'step3-candidate-body.json'), 'utf8'))
const product = JSON.parse(fs.readFileSync(path.join(outDir, 'test-distinct-images.json'), 'utf8'))
const names = product.specs[0].values

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 180000 })
const opened = []
let failed = null
try {
  const page = await browser.newPage(); opened.push(page)
  await page.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 })
  await sleep(8000)
  if (/login/.test(page.url())) throw new Error('登录态失效')

  const post = (url, obj) => page.evaluate(async (u, bd) => {
    const r = await fetch(u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: bd })
    return { status: r.status, text: await r.text() }
  }, url, JSON.stringify(obj))
  const json = r => { try { return JSON.parse(r.text) } catch { return null } }

  body.goods_id = goodsId
  body.goods_commit_id = String(commitId)

  const dims = await post('/glide/v2/mms/query/spec/name/list', { cat_id: 9829 })
  const dim = (json(dims)?.result || []).find(d => (d.label || d.value || d.name) === '尺寸' && d.is_recommended === true)
  if (!dim?.id) throw new Error('尺寸维度读取失败：' + dims.text.slice(0, 300))

  const specs = await post('/glide/v2/mms/query/batch/spec/by/name', { cat_id: 9829, spec_vos: names.map(spec_name => ({ parent_id: dim.id, spec_name })) })
  const ids = new Map((json(specs)?.result?.success_result || []).map(x => [`${x.parent_id}|${x.spec_name}`, x.spec_id]))
  if (ids.size !== names.length) throw new Error('规格 ID 解析不完整：' + specs.text.slice(0, 500))

  for (const sku of body.skus) for (const sp of sku.spec) {
    sp.parent_id = dim.id
    sp.spec_id = ids.get(`${dim.id}|${sp.spec_name}`)
    sp.is_custom = 0
  }

  // 第二处规格清单按本次规格重建，和 SKU 保持一致。
  const prototype = (tpl.goods_properties || []).find(p => Number(p.parent_spec_id))
  if (!prototype) throw new Error('模板缺少规格属性原型')
  const nonSpec = (tpl.goods_properties || []).filter(p => !Number(p.parent_spec_id))
  body.goods_properties = [...nonSpec, ...names.map(name => ({ ...structuredClone(prototype), value: name, parent_spec_id: dim.id, spec_id: ids.get(`${dim.id}|${name}`) }))]

  const saved = await post('/glide/mms/goodsCommit/action/edit', body)
  if (!json(saved)?.success) throw new Error('草稿保存失败：' + saved.text.slice(0, 500))
  fs.writeFileSync(path.join(outDir, 'step4-saved-body.json'), JSON.stringify(body, null, 2))

  const reader = await browser.newPage(); opened.push(reader)
  let detail = null
  reader.on('response', async r => {
    try { if (/query\/commit\/detail/.test(r.url())) { const t = await r.text(); if (t.length > 3000) detail = JSON.parse(t).result } } catch { }
  })
  await reader.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${commitId}&goods_id=${goodsId}`, { waitUntil: 'domcontentloaded', timeout: 90000 })
  for (let i = 0; i < 60 && !detail; i++) await sleep(1000)
  if (!detail) throw new Error('保存成功，但 60 秒内没读到草稿详情')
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
      descriptionIsOurs: detail.goods_desc === body.goods_desc,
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
