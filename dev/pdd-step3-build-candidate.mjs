// 第3步：仅在本地改模板并核对；不连接平台、不保存草稿、不提交上架。
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const tpl = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/pdd-publish/templates/http-template-9829.json'), 'utf8'))
const uploads = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/pdd-publish-http/step2-image-upload.json'), 'utf8'))
const product = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/pdd-publish-http/test-distinct-images.json'), 'utf8'))
const byRole = Object.fromEntries(uploads.map(x => [x.role, x]))
const title = product.title
const description = '装饰画商品规格图片测试：两个尺寸，分别配独立规格图。'
const body = structuredClone(tpl)

body.goods_name = title
body.goods_desc = description
body.tiny_name = '装饰画规格图片测试'
body.image_url = ''
body.gallery = [
  { url: byRole['主图'].url, type: 1, file_id: byRole['主图'].fileId },
  { url: byRole['详情图'].url, type: 2, file_id: byRole['详情图'].fileId },
]
body.market_price_in_yuan = '90'
body.market_price = 9000

const skuRows = [
  { name: '30x40cm', price: 59, stock: 200, image: byRole['SKU图-30x40cm'] },
  { name: '40x60cm', price: 89, stock: 200, image: byRole['SKU图-40x60cm'] },
]
body.skus = skuRows.map(r => {
  const s = structuredClone(tpl.skus[0])
  delete s.id; delete s.sku_id
  s.spec = [{ parent_id: 1216, parent_name: '尺寸', spec_id: null, spec_name: r.name, is_custom: 0 }]
  s.price_in_yuan = String(r.price); s.price = r.price * 100
  s.multi_price_in_yuan = String(r.price - 1); s.multi_price = (r.price - 1) * 100
  s.limit_quantity = r.stock; s.quantity = r.stock; s.quantity_delta = r.stock; s.init_quantity = 0
  s.thumb_url = r.image.url; s.thumb_file_id = r.image.fileId
  s.is_onsale = 1; s.out_sku_sn = ''
  return s
})

// 同步第二处规格清单：只保留这 2 个尺寸对应的规格项。
body.goods_properties = (body.goods_properties || []).filter(p => !Number(p.parent_spec_id))

// 详情装修只保留本次详情图，不带旧商品文字楼层。
body.decorationDetail = [{
  floor_id: null, key: 'DecImage', type: 'image', priority: 0,
  content_list: [{ img_url: byRole['详情图'].url, file_id: byRole['详情图'].fileId, height: null, width: null, text: null }],
}]
body.decorationPreview = ''
body.decorationCanEdit = true

const out = path.join(ROOT, 'artifacts/pdd-publish-http/step3-candidate-body.json')
fs.writeFileSync(out, JSON.stringify(body, null, 2))
const stale = /测试待删|新中式装饰画 1141|50x70cm|1603054796/
const specProps = (body.goods_properties || []).filter(p => Number(p.parent_spec_id))
const report = {
  output: out,
  title: body.goods_name,
  description: body.goods_desc,
  skus: body.skus.map(s => ({ spec: s.spec[0].spec_name, price: s.price / 100, groupPrice: s.multi_price / 100, stock: s.limit_quantity, image: s.thumb_url, imageId: s.thumb_file_id })),
  gallery: body.gallery.map(g => ({ type: g.type, url: g.url, fileId: g.file_id })),
  staleDataRemaining: stale.test(JSON.stringify(body)),
  specPropertyItemsRemaining: specProps.length,
  distinctSkuImages: new Set(body.skus.map(s => s.thumb_url)).size,
  note: 'spec_id 仍为空，需在平台创建草稿后解析真实 ID；本步骤未写入平台。',
}
fs.writeFileSync(path.join(ROOT, 'artifacts/pdd-publish-http/step3-check.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
if (report.staleDataRemaining || report.specPropertyItemsRemaining || report.distinctSkuImages !== 2) process.exitCode = 2
