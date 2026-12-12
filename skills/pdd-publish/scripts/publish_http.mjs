/**
 * 拼多多「HTTP 改包」上架引擎
 * ────────────────────────────────────────────────────────────────────
 * 与 RPA 引擎（steps/index.mjs 的 16 步点击流）并列的第二条上架路。
 *
 * 【为什么需要它】
 *   RPA 把「填表」拆成 16 个 DOM 动作，每个动作绑一个选择器，拼多多一改版就废：
 *     值框 placeholder 改 → 第 N 个值框不存在（共 0）
 *     Excel 批量填价失效 → 点确认后 25 秒没有成功提示
 *     属性 area 不再渲染 → no-attr-area
 *   HTTP 引擎只做两件页面动作（填标题 / 传一张主图），剩下的全部用请求完成，
 *   页面改版影响面从「16 个控件」缩到「2 个输入框 + 1 个接口」。
 *
 * 【实测链路（2026-12-09 真机验证，4/4 成功，37s/单）】
 *   ① 类目页填标题 + 传主图 → 点「下一步」
 *      → 跳 /goods/goods_add/index?type=add&id=<commitId>&goods_id=<goodsId>
 *      ★ 服务端在这一步就把 goodsId 和 commitId 都发好了，不需要自己造
 *   ② 从任意在售商品抓一份完整 body（155 字段）当模板
 *   ③ 换身份：goods_id / goods_commit_id / goods_name / tiny_name
 *   ④ 页面内 fetch POST /glide/mms/goodsCommit/action/edit  → 1000000 暂存
 *   ⑤ 页面内 fetch POST /glide/v2/mms/edit/commit/submit    → 1000000 真上架
 *
 * 【为什么必须在页面里 fetch，不能在 Node 里发】
 *   mms 域要求 header `Anti-Content`（环境指纹），而页面全局的请求钩子会自动补。
 *   实测：页面内 fetch 不带这个头也是 1000000；Node 直发则依赖手搓签名。
 *   body 里的 `crawlerInfo` 与 header 的 Anti-Content 是同一个串（538 字符），
 *   它不绑定 body 内容 —— 所以改包不会破坏指纹。
 *
 * 【已踩过的业务校验（不是风控，报错信息原样保留）】
 *   1000132 素材中心短标题长度需介于8~20个字符
 *           → tiny_name 按「加权长度」算，中文算 2，所以只能 4~10 个汉字
 *   600114  商品编辑驳回状态, 不能更新商品
 *           → 被驳回的草稿不能复用；同一套标题+主图会拿回旧 commitId，必须换素材
 *   3000000 参数校验失败: goods_commit_id不能为空
 *           → commitId 只能从新建页 URL 拿，不能自己造
 *   600123  规格信息不合法
 *           → 提交体里「两处规格」不一致：skus[].spec 已按你的规格重建，但
 *             goods_properties 里带 parent_spec_id 的规格清单还是模板商品的旧规格值。
 *             代码已按本次 SKU 重建清单；若仍报此错，用 PDD_DUMP_BODY 落盘后核对两处。
 *   类目页点「下一步」不跳转
 *           → 平台没给推荐分类（页面显示「暂无推荐的分类」）。代码会自动点「选择分类」
 *             并按模板的叶子类目名选一项；仍卡住时看日志里的「手动选择类目」一行。
 *   Chrome 未就绪（30000ms）
 *           → 同账号已有 Chrome 在跑（Profile 被占）。用 --cdp-port <端口> 或 PDD_CDP_PORT
 *             复用已运行的浏览器，而不是再起一个。
 *   CHK_SKU_SALE_WITH_PAIR 之类属于 RPA 前端校验，这条链路不经过
 *
 * 【用法】
 *   node publish_http.mjs --product-file p.json --account pdd_mms_xxx --confirm true
 *   不带 --confirm 只跑到「组好 body」为止，打印预览，不发请求。
 *
 * 【参数】
 *   --product-file PATH   统一商品 JSON（title/images/price/stock/specs/skus/attributes/catId）
 *   --product JSON        同上，内联
 *   --account SHOPKEY     必填
 *   --confirm true        真正提交（L2 门禁）
 *   --template-file PATH  直接指定模板 body JSON（省掉 25 秒抓取）
 *   --template-goods ID   强制去哪个在售商品抓模板；省略则自动挑列表第一个「销售中」
 *   --swap-gallery        把主图换成本次上传的图（默认不换：换了会触发 2000000 图片url不合法）
 *   --visible             显示浏览器窗口（默认屏幕外）
 *   --cdp-port PORT       复用已在运行的同账号 Chrome（调试端口）；也可用环境变量 PDD_CDP_PORT
 *   --skip-category-check 跳过类目一致性提示
 *
 * 【模板残留说明】
 *   模板来自别的商品。引擎会换掉：标题、短标题、商品描述、规格/SKU、主图、详情图、
 *   SKU 图、规格属性清单、详情装修的图与文字楼层。其它字段（运费模板、类目属性等）沿用模板。
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SHARED = path.resolve(HERE, '..', '..', '_shared')
const { uploadPddImages, ensurePddAnti, isPddCdnUrl } = await import(pathToFileURL(path.join(HERE, 'lib', 'pdd-image-upload.mjs')).href)
const { validateProduct } = await import(pathToFileURL(path.join(HERE, '..', 'steps', 'helpers', 'product-schema.mjs')).href)
const IMG_MAX_BYTES = 3 * 1024 * 1024

const emit = (obj) => {
  console.log('__DSAGENT_RESULT__' + JSON.stringify(obj))
  process.exit(obj.ok ? 0 : 1)
}
const argOf = (n, d = '') => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d }
const hasFlag = (n) => process.argv.includes('--' + n)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const T0 = Date.now()
const log = (...a) => console.log(`[pdd-http +${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a)

/* ───────────────── 参数 ───────────────── */
let product = null
const pf = argOf('product-file')
const pj = argOf('product')
if (pf) {
  if (!fs.existsSync(pf)) emit({ ok: false, failureKind: 'config_error', text: `找不到 product 文件: ${pf}` })
  product = JSON.parse(fs.readFileSync(pf, 'utf8'))
} else if (pj) {
  product = JSON.parse(pj)
}
if (!product) emit({ ok: false, failureKind: 'config_error', text: '缺少 --product-file / --product' })
const shopKey = argOf('account')
if (!shopKey) emit({ ok: false, failureKind: 'config_error', text: '缺少 --account（shopKey）' })
const confirm = String(argOf('confirm')).toLowerCase() === 'true'
const templateGoodsId = argOf('template-goods')
const keepGallery = hasFlag('keep-gallery')   // 兼容旧参数，现在默认就不换图
const visible = hasFlag('visible') || process.env.PDD_VISIBLE === '1'

// 统一 JSON 的规格值支持字符串和 {value} 两种形态，先归一化再交公共校验。
if (Array.isArray(product.specs)) product.specs = product.specs.map(s => ({ ...s, values: Array.isArray(s?.values) ? s.values.map(v => String(typeof v === 'object' && v !== null ? v.value : v)) : [] }))
if (!product.catId && !product.category) {
  const tf = argOf('template-file')
  const candidates = [tf, ...fs.readdirSync(path.resolve(HERE, '..', 'templates')).filter(n => /^http-template-\d+\.json$/.test(n)).map(n => path.resolve(HERE, '..', 'templates', n))].filter(Boolean)
  for (const f of candidates) {
    try { const t = JSON.parse(fs.readFileSync(f, 'utf8')); if (Number(t.cat_id) > 0) { product.catId = Number(t.cat_id); break } } catch { }
  }
}
// 先走和 RPA 同一套规格/SKU 校验：覆盖全组合、拼单价比单买价低至少 1 元。
// 不传 specs = 沿用模板 SKU（http 引擎的原始模式）：从模板派生 skus 再交校验，不凭空放行。
const hasSpecs = Array.isArray(product.specs) && product.specs.some(s => s && s.name && Array.isArray(s.values) && s.values.length)
if (!hasSpecs && !(Array.isArray(product.skus) && product.skus.length)) {
  const tf = argOf('template-file')
  const tplFile = tf && fs.existsSync(tf) ? tf : path.resolve(HERE, '..', 'templates', `http-template-${product.catId}.json`)
  const tplSkus = fs.existsSync(tplFile) ? (JSON.parse(fs.readFileSync(tplFile, 'utf8')).skus || []) : []
  // 规格维度也从模板派生（保持模板里的维度顺序），这样 skus 行数与规格组合数能对上
  const dims = []
  for (const s of tplSkus) for (const sp of s.spec || []) {
    let d = dims.find(x => x.name === sp.parent_name)
    if (!d) { d = { name: sp.parent_name, values: [] }; dims.push(d) }
    if (!d.values.includes(sp.spec_name)) d.values.push(sp.spec_name)
  }
  product.specs = dims
  product.skus = tplSkus.map(s => {
    const row = { specs: {}, price: Number(s.price_in_yuan), multiPrice: Number(s.multi_price_in_yuan), stock: Number(s.limit_quantity) }
    for (const sp of s.spec || []) row.specs[sp.parent_name] = sp.spec_name
    return row
  })
}
const normalized = validateProduct(product, null, { checkFiles: false })
if (!normalized.ok) emit({ ok: false, failureKind: 'validation_error', text: '商品数据校验失败', errors: normalized.errors })
product = normalized.normalized
const title = String(product.title || '').trim()
if (!title) emit({ ok: false, failureKind: 'validation_error', text: 'product.title 必填' })
if (title.length > 60) emit({ ok: false, failureKind: 'validation_error', text: `标题 ${title.length} 字，拼多多上限 60` })

/** 图片路径校验：必须是存在的本地文件、≤3MB；已是图床地址的直接放行 */
const isCdn = (p) => /^https?:\/\/(img|pfs|video\d*)\.pddpic\.com\/|^https?:\/\/pfs\.pinduoduo\.com\//i.test(String(p || ''))
const badImages = []
const checkImage = (p, label) => {
  if (typeof p !== 'string' || !p) { badImages.push(`${label}：路径为空`); return }
  if (isCdn(p)) return
  if (!path.isAbsolute(p)) { badImages.push(`${label}：必须是绝对路径 → ${p}`); return }
  if (!fs.existsSync(p)) { badImages.push(`${label}：文件不存在 → ${p}`); return }
  const sz = fs.statSync(p).size
  if (sz > IMG_MAX_BYTES) badImages.push(`${label}：超过 3MB（${(sz / 1048576).toFixed(1)}MB）→ ${p}`)
}
const images = Array.isArray(product.images) ? product.images : []
if (!images.length) emit({ ok: false, failureKind: 'validation_error', text: 'product.images 至少 1 张主图' })
images.forEach((p, i) => checkImage(p, `主图[${i}]`))
const detailImages = Array.isArray(product.detailImages) ? product.detailImages : []
detailImages.forEach((p, i) => checkImage(p, `详情图[${i}]`))
const skuRows = Array.isArray(product.skus) ? product.skus : []
skuRows.forEach((r, i) => { if (r && r.image) checkImage(r.image, `SKU[${i}].image`) })
if (product.specs != null && !Array.isArray(product.specs)) badImages.push('specs 必须是数组：[{name, values:[]}]')
if (Array.isArray(product.specs) && product.specs.length > 2) badImages.push(`specs 最多 2 维，给了 ${product.specs.length} 维`)
if (badImages.length) emit({ ok: false, failureKind: 'validation_error', text: `图片/规格校验失败（${badImages.length} 项）`, errors: badImages })

/** 本次要上传的全部本地路径（去重后一次传完） */
const uploadQueue = [...images, ...detailImages, ...skuRows.map(r => r && r.image).filter(Boolean)]

/* ───────────────── 小工具 ───────────────── */
const pick = (o, keys) => { for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined }

/** tiny_name 规则：加权长度 8~20（中文按 2 计）→ 取标题前 N 个汉字，保证 8≤加权≤20 */
function makeTinyName(t) {
  let s = ''
  let w = 0
  for (const ch of t) {
    const cw = /[\u4e00-\u9fa5\uff00-\uffef\u3000-\u303f]/.test(ch) ? 2 : 1
    if (w + cw > 20) break
    s += ch; w += cw
  }
  return s
}

/** 在商品 JSON 里按「顺序」覆盖模板 skus 的价格/库存 */
function applyPrices(skus, product) {
  const rows = Array.isArray(product.skus) ? product.skus : []
  const warn = []
  if (!rows.length) {
    const p = Number(product.price)
    if (p > 0) { for (const s of skus) setPrice(s, p, product.multiPrice != null ? Number(product.multiPrice) : p); }
    return { warn, changed: p > 0 ? skus.length : 0 }
  }
  if (rows.length !== skus.length) {
    warn.push(`product.skus 有 ${rows.length} 行，模板有 ${skus.length} 行 —— 按顺序覆盖前 ${Math.min(rows.length, skus.length)} 行；规格结构沿用模板`)
  }
  let changed = 0
  for (let i = 0; i < Math.min(rows.length, skus.length); i++) {
    const r = rows[i]
    const price = Number(r.price)
    if (!(price > 0)) continue
    const multi = r.multiPrice != null ? Number(r.multiPrice) : price
    setPrice(skus[i], price, multi)
    if (r.stock != null) skus[i].limit_quantity = Number(r.stock) || skus[i].limit_quantity
    if (r.itemNo) skus[i].out_sku_sn = String(r.itemNo)
    changed++
  }
  return { warn, changed }
}
function setPrice(s, price, multi) {
  s.price_in_yuan = String(price)
  s.price = Math.round(price * 100)
  s.multi_price_in_yuan = String(multi)
  s.multi_price = Math.round(multi * 100)
}

/** 属性覆盖：product.attributes {名称: 值} → goods_properties（借 template.json 的 label→vid 映射） */
function applyAttributes(goodsProperties, attributes, catId) {
  const warn = []
  if (!attributes || typeof attributes !== 'object') return { warn, changed: 0 }
  let tpl = null
  try {
    const dir = path.resolve(HERE, '..', '..', '..', 'artifacts', 'pdd-templates')
    if (fs.existsSync(dir)) {
      for (const d of fs.readdirSync(dir)) {
        if (!d.includes('-' + catId)) continue
        const f = path.join(dir, d, 'template.json')
        if (fs.existsSync(f)) { tpl = JSON.parse(fs.readFileSync(f, 'utf8')); break }
      }
    }
  } catch { }
  const byLabel = new Map()
  if (tpl?.attributes) for (const a of tpl.attributes) byLabel.set(a.label, a)
  let changed = 0
  for (const [k, v] of Object.entries(attributes)) {
    const a = byLabel.get(k)
    if (!a) { warn.push(`类目模板里没有属性「${k}」，跳过`); continue }
    const hit = (a.options || []).find(o => String(o.value) === String(v))
    if (!hit) { warn.push(`属性「${k}」没有取值「${v}」，跳过（可选值示例：${(a.options || []).slice(0, 3).map(o => o.value).join(' / ')}）`); continue }
    const gp = (goodsProperties || []).find(g => g.ref_pid === a.refPid || g.template_pid === a.templatePid)
    if (!gp) { warn.push(`模板 body 里没有属性位「${k}」(refPid=${a.refPid})，跳过`); continue }
    gp.vid = hit.vid
    gp.content = hit.value
    changed++
  }
  return { warn, changed }
}

/* ───────────────── 规格 + 图片（2026-12-10：本地图片先传图片空间） ───────────────── */

/**
 * SKU 行里属于「老商品」的身份字段，新建商品时必须清掉。
 * 不清的话 action/edit 会按这些 id 去改模板那个商品的 SKU。
 */
const SKU_IDENTITY_KEYS = ['id', 'sku_id']

/**
 * 按 product.specs 重建 SKU 行。
 *   - 不传 specs：沿用模板的 SKU 行（规格名、spec_id 都不动），只换价格/库存/图
 *   - 传了 specs：规格名用你的；每个 SKU 行的 id / sku_id / spec_id 都清掉，
 *     让服务端当新规格处理（spec_id 清掉后是否被接受，首次实测待验证）
 */
function buildSkus(tplSkus, product) {
  const warn = []
  const specs = Array.isArray(product.specs) ? product.specs.filter(s => s && s.name && Array.isArray(s.values) && s.values.length) : []
  const rows = Array.isArray(product.skus) ? product.skus : []
  const valueOf = v => String(typeof v === 'object' && v !== null ? v.value : v)
  const base = tplSkus[0]
  if (!base) return { skus: [], warn: ['模板里没有 SKU 行'] }

  if (!specs.length) {
    return { skus: tplSkus.map(s => ({ ...s })), warn, rebuilt: false }
  }

  // 展开规格组合（最多 2 维），按顺序对上 product.skus
  const combos = specs.length === 1
    ? specs[0].values.map(v => [{ name: specs[0].name, value: valueOf(v) }])
    : specs[0].values.flatMap(v1 => specs[1].values.map(v2 => [{ name: specs[0].name, value: valueOf(v1) }, { name: specs[1].name, value: valueOf(v2) }]))
  // 按「维度名 → 值」精确配对，不受 SKU 数组顺序影响。
  const rowOf = combo => rows.find(r => combo.every(c => String(r?.specs?.[c.name]) === c.value))
  if (rows.length && combos.some(c => !rowOf(c))) warn.push('有规格组合没有对应的 SKU 行')

  const parentOf = (name, i) => {
    // 模板里同名的维度直接借它的 parent_id；没有的话留空由服务端分配
    const hit = (base.spec || []).find(sp => sp.parent_name === name) || (tplSkus[0]?.spec || [])[i]
    return hit?.parent_id ?? null
  }

  const skus = combos.map((combo) => {
    const src = rowOf(combo) || {}
    const s = JSON.parse(JSON.stringify(base))
    // 新建商品不携带模板商品的 SKU 身份。
    for (const k of SKU_IDENTITY_KEYS) delete s[k]
    s.spec = combo.map((c, j) => ({
      parent_id: parentOf(c.name, j),
      parent_name: c.name,
      spec_id: null,          // 新规格值，服务端分配
      spec_name: c.value,
      is_custom: 0,
    }))
    const price = Number(src.price ?? product.price)
    if (price > 0) {
      const multi = src.multiPrice != null ? Number(src.multiPrice) : price
      s.price_in_yuan = String(price); s.price = Math.round(price * 100)
      s.multi_price_in_yuan = String(multi); s.multi_price = Math.round(multi * 100)
    }
    s.limit_quantity = Number(src.stock ?? product.stock ?? 0)
    s.out_sku_sn = src.itemNo ? String(src.itemNo) : ''
    s.is_default = 0
    s.sku_pre_sale_time = 0
    s.thumb_url = ''          // 稍后由 applySkuImages 填
    s.is_onsale = 1
    s.quantity = s.limit_quantity
    s.quantity_delta = s.limit_quantity
    s.init_quantity = 0
    return s
  })
  return { skus, warn, rebuilt: true }
}

/**
 * 把上传好的图填进 SKU 行的 thumb_url。
 * 优先用该行自己的 image；没给的：单维规格且张数对得上就按顺序取 skuImages；否则留空。
 */
function applySkuImages(skus, product, urlOf) {
  const rows = Array.isArray(product.skus) ? product.skus : []
  const skuImages = Array.isArray(product.skuImages) ? product.skuImages : []
  let filled = 0, missing = 0
  skus.forEach((s, i) => {
    const row = rows.find(r => (s.spec || []).every(sp => String(r?.specs?.[sp.parent_name]) === sp.spec_name))
    const local = row?.image || (skuImages.length === skus.length ? skuImages[i] : '')
    const up = local ? urlOf(local) : null
    if (up && up.ok) { s.thumb_url = up.url; s.thumb_file_id = up.fileId ?? null; filled++; return }
    // 没给该行图：用第 1 张主图兜底（模板的 thumb_url 属于老商品，不能留）
    const fb = urlOf(product.images[0])
    if (fb && fb.ok) { s.thumb_url = fb.url; s.thumb_file_id = fb.fileId ?? null; filled++ }
    else { s.thumb_url = ''; missing++ }
  })
  return { filled, missing }
}

/**
 * 组 gallery：沿用模板的 type 序列（1=轮播主图，2=详情图）。
 *   轮播位 ← product.images（按顺序，不够就循环）
 *   详情位 ← product.detailImages；没给就用主图最后一张
 */
function buildGallery(tplGallery, product, urlOf) {
  const types = (tplGallery || []).map(g => (g && g.type) || 1)
  const mainN = types.filter(t => t === 1).length
  const detailN = types.filter(t => t === 2).length
  const out = []
  const miss = []
  const put = (local, type) => {
    const up = urlOf(local)
    if (up && up.ok) out.push({ url: up.url, type, file_id: up.fileId ?? null })
    else miss.push(String(local))
  }
  // 轮播位：用户给了几张就放几张（上限 10 张），不足模板位数时不循环补位
  product.images.slice(0, 10).forEach((p) => put(p, 1))
  const detail = product.detailImages?.length ? product.detailImages : []
  // 详情位：给了详情图就按给的张数；没给就沿用模板的详情位数，用最后一张主图
  const detailSlots = detail.length ? Math.min(detail.length, 50 - out.length) : detailN
  for (let i = 0; i < detailSlots; i++) put(detail[i] || product.images[product.images.length - 1], 2)
  return { gallery: out, missing: miss, mainN: out.filter(g => g.type === 1).length, detailN: out.filter(g => g.type === 2).length }
}

/** 详情装修里的图（decorationDetail）换成详情图，并清掉属于老商品的 floor_id */
function applyDetailDecoration(body, detailUrls) {
  if (!Array.isArray(body.decorationDetail) || !body.decorationDetail.length) return 0
  const imgFloors = body.decorationDetail.filter(f => Array.isArray(f?.content_list) && f.content_list.some(c => c && c.img_url !== undefined))
  if (!imgFloors.length) return 0
  const first = imgFloors[0]
  // 模板：一个 image floor 里 1 张图。要放多张就按第一张的结构复制 floor
  const proto = JSON.parse(JSON.stringify(first))
  const protoItem = JSON.parse(JSON.stringify(first.content_list.find(c => c && c.img_url !== undefined)))
  imgFloors.forEach(f => { body.decorationDetail.splice(body.decorationDetail.indexOf(f), 1) })
  const made = detailUrls.map((d, i) => {
    const f = JSON.parse(JSON.stringify(proto))
    f.floor_id = null                       // 老商品的装修楼层 id，新商品不能带
    f.priority = proto.priority ?? 0
    f.content_list = [{ ...JSON.parse(JSON.stringify(protoItem)), img_url: d.url, file_id: d.fileId ?? null }]
    return f
  })
  body.decorationDetail.unshift(...made)
  return made.length
}

/* ───────────────── 浏览器 ───────────────── */
const puppeteer = (await import('puppeteer-core')).default
const { launchNoWindowStealth, launchStealth } = await import(pathToFileURL(path.join(SHARED, 'pdd-launch.mjs')).href)
let browser = null
let launcher = null
// 复用已经在跑的同账号 Chrome（调试端口），避免再起一个同 Profile 的浏览器导致「Chrome 未就绪」。
const cdpPort = Number(argOf('cdp-port') || process.env.PDD_CDP_PORT || 0)
try {
  if (cdpPort > 0) {
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${cdpPort}`, defaultViewport: null, protocolTimeout: 180000 })
    launcher = { browser, close: async () => { browser.disconnect() } }
    log(`复用已运行的 Chrome（端口 ${cdpPort}）`)
  } else {
    launcher = visible ? await launchStealth(shopKey, puppeteer) : await launchNoWindowStealth(shopKey, puppeteer)
    browser = launcher.browser
    log('浏览器就绪', visible ? '（可见）' : '（屏幕外）')
  }
} catch (e) {
  emit({ ok: false, failureKind: 'env_error', text: '浏览器起不来：' + String(e?.message || e).slice(0, 200) })
}

const ANTI = await import(pathToFileURL(path.join(SHARED, 'pdd-antiban.mjs')).href).catch(() => null)

let result = { ok: false }
const cleanup = async () => { try { if (launcher?.close) await launcher.close() } catch { } }

/** 每次重新拿一次「活着的」goods_list 页面：跨页导航后旧引用会变成 detached Frame */
async function getListPage() {
  // 现有页面可能已被关掉/变 detached，直接开新页最稳（多花 7 秒，但不会中断）
  for (const p of await browser.pages()) {
    if (/goods_list/.test(p.url()) && !p.isClosed()) {
      try { await p.bringToFront(); return p } catch { }
    }
  }
  const p = await browser.newPage()
  await p.goto('https://mms.pinduoduo.com/goods/goods_list', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(7000)
  try { await p.bringToFront() } catch { }
  return p
}

/** 页面 evaluate 的防 detach 包装：命中 detached Frame / context destroyed 就换新页重试一次 */
async function safeEval(fn, ...args) {
  try {
    const p = await getListPage()
    return await p.evaluate(fn, ...args)
  } catch (e) {
    const msg = String(e?.message || e)
    if (/detached Frame|Execution context was destroyed|Session closed|Target closed/i.test(msg)) {
      log('⚠ 页面上下文失效，换新页重试')
      await sleep(2500)
      const p2 = await getListPage()
      return await p2.evaluate(fn, ...args)
    }
    throw e
  }
}

try {
  /* ───── 段 1：进商品列表 ───── */
  let listPage = await getListPage()
  if (/\/login/.test(listPage.url())) {
    throw Object.assign(new Error('登录态失效（跳到 login 页）'), { kind: 'token_expired' })
  }
  log('商品列表已就绪')

  /* ───── 段 2：取模板 body ─────
   * 优先级：--template-file > 内置模板 templates/http-template-<catId>.json > 去列表抓一个在售商品
   * 内置模板是关键：抓一次要 25 秒，而且列表页偶发拿不到行；内置后单量能压到 35 秒左右。 */
  async function loadTemplate() {
    const tf = argOf('template-file')
    if (tf) {
      if (!fs.existsSync(tf)) throw new Error(`--template-file 不存在: ${tf}`)
      log('用 --template-file：', path.basename(tf))
      return JSON.parse(fs.readFileSync(tf, 'utf8'))
    }
    const catId = String(product.catId || '')
    const builtin = path.resolve(HERE, '..', 'templates', `http-template-${catId}.json`)
    if (catId && fs.existsSync(builtin)) {
      log('用内置模板：', path.basename(builtin))
      return JSON.parse(fs.readFileSync(builtin, 'utf8'))
    }
    log('没有内置模板，去商品列表抓一个在售商品当模板…')
    return await captureTemplate(templateGoodsId)
  }

  async function captureTemplate(goodsId) {
    const picked = await safeEval((want) => {
      const tables = [...document.querySelectorAll('table')]
      let best = null
      tables.forEach(t => { const n = t.querySelectorAll('tbody tr').length; if (!best || n > best.n) best = { t, n } })
      if (!best) return null
      const trs = [...best.t.querySelectorAll('tbody tr')]
      let tr = want ? trs.find(x => (x.innerText || '').includes(want)) : null
      if (!tr) tr = trs.find(x => /销售中/.test(x.innerText || ''))
      if (!tr) return null
      const m = (tr.innerText || '').match(/ID[:：]\s*(\d{10,})/)
      const btn = [...tr.querySelectorAll('*')].find(e => (e.innerText || '').trim() === '编辑' && e.children.length === 0)
      if (!btn) return { err: '该行没有「编辑」按钮' }
      btn.scrollIntoView({ block: 'center' }); btn.click()
      return { goodsId: m ? m[1] : '' }
    }, goodsId)
    if (!picked) throw new Error('商品列表里找不到可用的在售商品当模板')
    if (picked.err) throw new Error('取模板失败：' + picked.err)
    log('模板商品 goodsId =', picked.goodsId, '（点开编辑页中）')
    await sleep(12000)

    const edit = (await browser.pages()).find(p => /type=edit/.test(p.url()))
    if (!edit) throw new Error('编辑页没打开')
    await sleep(12000)

    let body = ''
    await edit.setRequestInterception(true)
    edit.on('request', async req => {
      if (/goodsCommit\/action\/edit/.test(req.url()) && !body) {
        body = req.postData() || ''
        await req.abort('aborted').catch(() => { })
        return
      }
      try { await req.continue() } catch { }
    })
    await edit.evaluate(() => {
      const btn = document.querySelector('#submit_button') || [...document.querySelectorAll('button')].find(x => (x.innerText || '').trim() === '提交')
      if (btn) { btn.scrollIntoView({ block: 'center' }); btn.click() }
    })
    for (let i = 0; i < 45 && !body; i++) await sleep(1000)
    await edit.removeAllListeners('request')
    await edit.setRequestInterception(false).catch(() => { })
    await edit.close().catch(() => { })
    if (!body) throw new Error('没抓到模板 body（编辑页点提交后 45 秒无 action/edit 请求）')
    let j = null
    try { j = JSON.parse(body) } catch { }
    if (!j) throw new Error('模板 body 不是 JSON')
    if (!/^https:\/\/img\.pddpic\.com\//.test(String(j.gallery?.[0]?.url || '')) && !j.gallery) {
      // gallery 缺失不阻断，仅提示
      log('⚠ 模板 body 里没有 gallery 字段，主图将沿用模板原值')
    }
    log('模板 body 抓取完成', body.length, 'bytes，', Object.keys(j).length, '个字段')
    return j
  }

  const tpl = await loadTemplate()

  /* ───── 段 2.5：把所有本地图片先传到图片空间（HTTP，约 2 秒/张） ─────
   * 拿到 url + file_id 之后，主图 / 详情图 / SKU 图都从这里取。
   * 必须在已登录的 mms 页面里发（列表页就行，实测可用）。 */
  const uploaded = new Map()   // 本地路径 → { ok, url, fileId, width, height }
  const urlOf = (local) => uploaded.get(local) || null
  if (uploadQueue.length) {
    // Anti-Content 生成器：先试列表页（主应用），找不到就开一个图库页（独立子应用，模块 201）
    let upPage = listPage
    let anti = await ensurePddAnti(listPage)
    if (!anti.ok) {
      log('列表页里没有 Anti-Content 生成器，开图库页注入…')
      upPage = await browser.newPage()
      await upPage.goto('https://mms.pinduoduo.com/material/upload', { waitUntil: 'domcontentloaded', timeout: 60000 })
      await sleep(6000)
      if (/\/login/.test(upPage.url())) throw Object.assign(new Error('登录态失效（图库页跳到 login）'), { kind: 'token_expired' })
      anti = await ensurePddAnti(upPage)
      if (!anti.ok) throw new Error('图库页注入 Anti-Content 也失败：' + anti.error)
    }
    log(`Anti-Content 就绪（模块 ${anti.moduleId}），上传 ${new Set(uploadQueue).size} 张图片到图片空间…`)
    let fail = 0
    await uploadPddImages(upPage, uploadQueue, (done, total, r, p) => {
      if (r.ok) log(`  [${done}/${total}] ✅ ${path.basename(p)}  fileId=${r.fileId} ${r.width}x${r.height}  ${r.ms}ms`)
      else { fail++; log(`  [${done}/${total}] ❌ ${path.basename(p)}  ${r.error}`) }
      uploaded.set(p, r)
    })
    if (upPage !== listPage) await upPage.close().catch(() => { })
    if (fail) {
      const bad = [...uploaded.entries()].filter(([, r]) => !r.ok).map(([p, r]) => `${path.basename(p)}: ${r.error}`)
      throw new Error(`有 ${fail} 张图片没传上图片空间：\n  ${bad.join('\n  ')}`)
    }
  }

  /* ───── 段 3：类目页填标题 + 传 1 张图过页面校验 → 拿新 commitId / goodsId ─────
   * 类目页的「下一步」要求必须有一张主图，所以这里仍要在页面上传第 1 张主图。
   * 这张图只是用来过页面校验；真正进商品的是段 4 里用图片空间地址拼出来的 gallery。 */
  const catPage = await browser.newPage()
  // 发布页重定向会中断 Runtime.callFunctionOn；让导航安静结束再开始填表。
  await catPage.setDefaultNavigationTimeout(60000)
  await catPage.goto('https://mms.pinduoduo.com/goods/category?msfrom=mms_sidenav', { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => null)
  await catPage.waitForSelector('input[placeholder*="商品标题"]', { timeout: 30000 })
  await sleep(5000)

  const setTitle = await catPage.evaluate(t => {
    const i = document.querySelector('input[placeholder*="商品标题"]')
    if (!i) return 'no-input'
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(i, t)
    i.dispatchEvent(new Event('input', { bubbles: true }))
    i.dispatchEvent(new Event('change', { bubbles: true }))
    return 'ok'
  }, title)
  if (setTitle !== 'ok') throw new Error('类目页找不到「商品标题」输入框（页面结构可能变了）')
  log('标题已填：', title)

  let fileInputs = await catPage.$$('input[type=file]')
  if (!fileInputs.length) {
    await catPage.evaluate(() => {
      const el = [...document.querySelectorAll('div,span,button')].find(e => /上传图片/.test(e.innerText || ''))
      if (el) el.click()
    })
    await sleep(2000)
    fileInputs = await catPage.$$('input[type=file]')
  }
  if (!fileInputs.length) throw new Error('类目页找不到上传控件')
  await fileInputs[0].uploadFile(images[0])
  await fileInputs[0].evaluate(el => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) })
  log('类目页校验图已上传：', path.basename(images[0]))
  await catPage.waitForFunction(() => /\(1\/10\)|预览|更换/.test(document.body?.innerText || ''), { timeout: 30000 })

  let nextClicked = ''
  for (let i = 0; i < 3; i++) {
    // ★ 2026-12-10：平台没给推荐分类时（页面显示「暂无推荐的分类」），点「下一步」不会跳转。
    //   这时手动选类目：优先用 body.cat_ids 的叶子类目名，退回「最近使用」里的同 cat_id 项。
    const needManual = await catPage.evaluate(() => /暂无推荐的分类/.test(document.body?.innerText || '')).catch(() => false)
    if (needManual) {
      const leafName = String((tpl.cat_ids || []).filter(Boolean).length ? tpl.cats?.[(tpl.cat_ids || []).length - 1] : '') || ''
      const picker = await catPage.evaluate(() => {
        const btn = document.querySelector('button[data-tracking-viewid="choose_cate_new"]')
        if (!btn) return null
        btn.scrollIntoView({ block: 'center' })
        const r = btn.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })
      if (!picker) throw new Error('平台未推荐类目，且找不到「选择分类」按钮')
      await catPage.mouse.click(picker.x, picker.y)
      await sleep(4000)
      const option = await catPage.evaluate((leaf) => {
        const all = [...document.querySelectorAll('.choose-category')].filter(e => e.getBoundingClientRect().width > 0)
        const el = (leaf && all.find(e => (e.textContent || '').trim().endsWith(leaf))) || all[0]
        if (!el) return null
        el.scrollIntoView({ block: 'center' })
        const r = el.getBoundingClientRect()
        return { text: (el.textContent || '').trim(), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      }, leafName)
      if (!option) throw new Error('类目选择器里没有可选项')
      await catPage.mouse.click(option.x, option.y)
      await sleep(2500)
      const confirm = await catPage.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').replace(/\s+/g, '') === '确认' && b.getBoundingClientRect().width > 0 && !b.disabled)
        if (!btn) return null
        const r = btn.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })
      if (!confirm) throw new Error('类目选择器里没有可用的「确认」按钮')
      await catPage.mouse.click(confirm.x, confirm.y)
      await sleep(3500)
      const selected = await catPage.evaluate(() => !/暂无推荐的分类/.test(document.body?.innerText || '')).catch(() => false)
      if (!selected) throw new Error(`手动选择类目后页面仍未显示已选类目（选了：${option.text}）`)
      log('手动选择类目：', option.text)
    }
    nextClicked = await catPage.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find(x => /下一步/.test(x.innerText || ''))
      if (!btn) return 'no-btn'
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return 'disabled'
      btn.scrollIntoView({ block: 'center' }); btn.click(); return 'clicked'
    })
    log('点「下一步」：', nextClicked)
    for (let j = 0; j < 12; j++) {
      if ((await browser.pages()).some(p => !p.isClosed() && /goods_add/.test(p.url()) && /[?&]goods_id=\d+/.test(p.url()))) break
      await sleep(1000)
    }
    if ((await browser.pages()).some(p => !p.isClosed() && /goods_add/.test(p.url()) && /[?&]goods_id=\d+/.test(p.url()))) break
  }
  let addPage = null
  // 平台可能新开标签页，也可能在本页跳转；两种都认（只看 URL 里的 commitId + goodsId）。
  const isDraftPage = p => !p.isClosed() && /goods_add/.test(p.url()) && /[?&]goods_id=\d+/.test(p.url()) && /[?&]id=\d+/.test(p.url())
  for (let i = 0; i < 90; i++) {
    addPage = (await browser.pages()).find(isDraftPage)
    if (addPage) break
    await sleep(1000)
  }
  if (!addPage) {
    const state = await catPage.evaluate(() => ({ url: location.href, text: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(-4000) })).catch(e => ({ error: String(e) }))
    log('类目页停留状态：', JSON.stringify(state))
    throw new Error(`下一步后 90 秒仍未进入新商品页：${state.url || catPage.url()}；页面提示：${state.text || state.error || '未读取到'}`)
  }
  const m = addPage.url().match(/[?&]id=(\d+).*?[?&]goods_id=(\d+)/)
  const commitId = m ? m[1] : ''
  const goodsId = m ? Number(m[2]) : 0
  if (!commitId || !goodsId) throw new Error('新商品页 URL 解析失败：' + addPage.url())
  log(`新商品已分配 commitId=${commitId} goodsId=${goodsId}`)

  /* ───── 段 4：组 body ───── */
  const body = JSON.parse(JSON.stringify(tpl))
  body.goods_id = goodsId
  body.goods_commit_id = commitId
  body.goods_name = title
  const tiny = makeTinyName(title)
  body.tiny_name = tiny
  delete body.reject_reason
  delete body.reject_status
  delete body.check_status

  // ── 规格 / SKU ──
  //   不传 specs：沿用模板的 SKU 行和规格名，只换价格、库存、货号、图
  //   传了 specs：按你的规格值重建，SKU 行上老商品的 id / sku_id / spec_id 全部清掉
  const built = buildSkus(body.skus || [], product)
  body.skus = built.skus
  if (!built.rebuilt) {
    // 沿用模板时同样清掉老商品的身份 id（这是新商品，不能带模板商品的 SKU id）
    for (const s of body.skus) for (const k of SKU_IDENTITY_KEYS) delete s[k]
    const priceInfo = applyPrices(body.skus, product)
    built.warn.push(...priceInfo.warn)
  }

  /* ── 段 4.5：规格值换真 spec_id ──
   * 拼多多的规格值是平台字典项，spec_id 必须由平台给，不能编、不能留 null
   * （留 null 时 action/edit 回 `2000000 请检查规格是否有效`，2026-12-10 实测）。
   *   ① /glide/v2/mms/query/spec/name/list  拿「维度名 → parent_id」
   *   ② /glide/v2/mms/query/spec/by/name {parent_id, name} 拿该值的 spec_id
   *      这个接口在 JS 里叫 validateSpecName，但成功时 result 就是数字 spec_id。
   */
  if (built.rebuilt) {
    const postOn = async (url, obj) => {
      const pg = addPage
      try {
        const r = await pg.evaluate(async (u, bd) => {
          try {
            const res = await fetch(u, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: bd })
            return { status: res.status, txt: await res.text() }
          } catch (e) { return { fetchError: String(e?.message || e) } }
        }, url, typeof obj === 'string' ? obj : JSON.stringify(obj))
        let j = null
        try { j = JSON.parse(r.txt) } catch { }
        return { ...r, json: j }
      } catch (e) { return { fetchError: String(e?.message || e), json: null } }
    }

    const dims = await postOn('/glide/v2/mms/query/spec/name/list', { cat_id: Number(body.cat_id || product.catId || 0) })
    const dimList = Array.isArray(dims.json?.result) ? dims.json.result : []
    const dimMap = new Map(dimList.map(d => [d.label || d.value || d.name, d.id || d.parent_id]).filter(x => x[0] && x[1]))
    const missingDims = [...new Set(body.skus.flatMap(s => s.spec.filter(sp => !sp.parent_id && !dimMap.has(sp.parent_name)).map(sp => sp.parent_name)))]
    if (missingDims.length) throw new Error(`规格维度不在平台字典：${missingDims.join('、')}；可用：${[...dimMap.keys()].slice(0, 30).join('、')}`)
    if (!dims.json?.success && !dimList.length) throw new Error(`规格维度读取失败：${dims.json?.error_msg || dims.fetchError || dims.txt || '空结果'}`)
    // 维度 parent_id 空缺的，用平台字典补上
    for (const s of body.skus) for (const sp of s.spec) {
      if (!sp.parent_id && dimMap.has(sp.parent_name)) sp.parent_id = dimMap.get(sp.parent_name)
    }
    log(`规格维度字典 ${dimList.length} 个，本商品用到：` + [...new Set(body.skus.flatMap(s => s.spec.map(sp => `${sp.parent_name}=${sp.parent_id}`)))].join(' , '))

    const cache = new Map()
    let okN = 0
    const miss = []
    // 平台批量规格接口与页面新建规格走同一链路，返回完整 spec 身份。
    for (const dim of product.specs) {
      const sp0 = body.skus.flatMap(s => s.spec).find(sp => sp.parent_name === dim.name)
      const r = await postOn('/glide/v2/mms/query/batch/spec/by/name', {
        cat_id: Number(body.cat_id || product.catId || 0),
        spec_vos: dim.values.map(value => ({ parent_id: sp0?.parent_id, spec_name: value })),
      })
      const rs = r.json?.result || {}
      for (const it of rs.success_result || []) cache.set(`${it.parent_id}|${it.spec_name}`, it.spec_id)
      log(`规格批量解析 ${dim.name}：成功 ${rs.success_cnt ?? 0}，失败 ${rs.fail_cnt ?? 0}`)
      for (const it of rs.fail_result || []) miss.push(`${dim.name}/${it.spec_name || '?'}: ${it.error_msg || JSON.stringify(it)}`)
      if (!r.json?.success) miss.push(`${dim.name}: ${r.json?.error_msg || r.fetchError || r.txt || '批量规格接口失败'}`)
      await sleep(1800)
    }
    for (const s of body.skus) for (const sp of s.spec) {
      const sid = cache.get(`${sp.parent_id}|${sp.spec_name}`)
      if (sid) { sp.spec_id = sid; sp.is_custom = 0; okN++ }
      else if (!miss.some(m => m.startsWith(`${sp.parent_name}/${sp.spec_name}:`))) miss.push(`${sp.parent_name}/${sp.spec_name}: 未返回 spec_id`)
    }
    log(`规格值换真 spec_id：${okN} 个成功` + (miss.length ? `，${miss.length} 个失败` : ''))
    if (miss.length) {
      built.warn.push(...miss.map(m => '规格值拿不到 spec_id → ' + m))
      if (product.strictSpec !== false) throw new Error('规格值 spec_id 解析失败，暂存一定会被拒：\n  ' + miss.join('\n  '))
    }
  }

  // ── 规格属性清单同步（关键）──
  //   goods_properties 里带 parent_spec_id 的条目是「第二处规格清单」。重建 SKU 后这里仍留着
  //   模板商品的旧规格值（实测：SKU 2 行 + 清单 3 行 → commit/submit 回 `600123 规格信息不合法`，
  //   2026-12-10 实测）。这里按本次 SKU 的规格值重建，两处必须完全一致。
  {
    const allProps = Array.isArray(body.goods_properties) ? body.goods_properties : []
    const proto = allProps.find(p => Number(p.parent_spec_id) > 0)
    const skuSpecs = []
    const seen = new Set()
    for (const s of body.skus) for (const sp of s.spec || []) {
      const key = `${sp.parent_id}|${sp.spec_name}`
      if (seen.has(key)) continue
      seen.add(key)
      skuSpecs.push(sp)
    }
    if (skuSpecs.length && !proto) {
      built.warn.push('模板没有规格属性原型，goods_properties 规格清单未同步')
    } else if (skuSpecs.length) {
      const nonSpec = allProps.filter(p => !(Number(p.parent_spec_id) > 0))
      const specProps = skuSpecs.map(sp => ({ ...JSON.parse(JSON.stringify(proto)), value: sp.spec_name, parent_spec_id: sp.parent_id, spec_id: sp.spec_id ?? null }))
      body.goods_properties = [...nonSpec, ...specProps]
      log(`规格属性清单已同步：${specProps.length} 条（${specProps.map(p => p.value).join(' / ')}）`)
    }
  }

  const skuImg = applySkuImages(body.skus, product, urlOf)
  log(`SKU ${body.skus.length} 行（${built.rebuilt ? '按 specs 重建' : '沿用模板规格'}），SKU 图已填 ${skuImg.filled} 张` + (skuImg.missing ? `，${skuImg.missing} 行没图` : ''))

  const attrInfo = applyAttributes(body.goods_properties || [], product.attributes, product.catId || body.cat_id)

  // ── 主图 / 详情图 ──
  //   gallery 是混排数组：type 1 = 轮播主图，type 2 = 详情图。
  //   必须保留模板的 type 序列，否则详情图被清成 0 张 → commit/submit 回
  //   `100143 商品详情图数量必须在1-50张之间`（2026-12-10 实测）。
  const gal = buildGallery(body.gallery || [], product, urlOf)
  if (gal.missing.length) throw new Error(`这些图片没有对应的上传结果：${gal.missing.join(' , ')}`)
  body.gallery = gal.gallery
  body.image_url = ''
  log(`★ 主图 ${gal.mainN} 张 + 详情 ${gal.detailN} 张，全部是本次上传到图片空间的图`)

  // ── 详情装修（decorationDetail）里的图也换，floor_id 属于老商品，清掉 ──
  const detailForDeco = []
  for (const g of body.gallery) if (g.type === 2) { const up = [...uploaded.values()].find(u => u.url === g.url); detailForDeco.push({ url: g.url, fileId: g.file_id ?? up?.fileId ?? null }) }
  const decoN = applyDetailDecoration(body, detailForDeco)
  if (decoN) log(`★ 详情装修已换成 ${decoN} 张详情图`)
  if (body.decorationPreview !== undefined) body.decorationPreview = ''
  body.decorationCanEdit = 'True'

  // ── 清掉模板商品残留的文案 ──
  //   模板来自别的商品，goods_desc 和详情里的文字楼层是那个商品的文案，
  //   直接沿用会让新商品带着旧商品介绍（2026-12-10 实测）。
  {
    const ownDesc = String(product.description || product.goodsDesc || title).trim()
    body.goods_desc = ownDesc
    if (Array.isArray(body.decorationDetail)) {
      const before = body.decorationDetail.length
      body.decorationDetail = body.decorationDetail.filter(f => !Array.isArray(f?.content_list) || f.content_list.every(c => c?.text == null || String(c.text).trim() === ''))
      if (body.decorationDetail.length !== before) log(`已移除 ${before - body.decorationDetail.length} 个模板旧文字楼层`)
    }
  }

  // 参考价需大于最高单买价；与 RPA 一致，默认取最高单买价 + 1。
  const maxPrice = Math.max(...body.skus.map(s => Number(s.price_in_yuan) || 0))
  if (maxPrice > 0) {
    const ref = Number(product.price) > maxPrice ? Number(product.price) : maxPrice + 1
    body.market_price_in_yuan = String(ref)
    body.market_price = Math.round(ref * 100)
  }

  if (process.env.PDD_DUMP_BODY) {
    try { fs.writeFileSync(process.env.PDD_DUMP_BODY, JSON.stringify(body, null, 1)); log('body 已落盘：' + process.env.PDD_DUMP_BODY) } catch (e) { log('body 落盘失败：' + e.message) }
  }

  const preview = {
    commitId, goodsId, title, tinyName: tiny, tinyWeight: [...tiny].reduce((a, c) => a + (/[\u4e00-\u9fa5]/.test(c) ? 2 : 1), 0),
    skus: (body.skus || []).length,
    prices: (body.skus || []).map(s => `${s.price_in_yuan}/${s.multi_price_in_yuan}`),
    skuThumbs: (body.skus || []).map(s => (s.thumb_url || '').split('/').pop().slice(0, 10) || '(空)'),
    gallery: (body.gallery || []).length,
    mainImgs: (body.gallery || []).filter(g => g.type === 1).length,
    detailImgs: (body.gallery || []).filter(g => g.type === 2).length,
    detailFloors: (body.decorationDetail || []).length,
    attrsChanged: attrInfo.changed,
    description: body.goods_desc,
    specPropertyItems: (body.goods_properties || []).filter(p => Number(p.parent_spec_id) > 0).map(p => `${p.value}#${p.spec_id}`),
    skuSpecs: (body.skus || []).map(s => (s.spec || []).map(x => `${x.spec_name}#${x.spec_id}`).join('+')),
    bodyBytes: JSON.stringify(body).length,
    warnings: [...(built?.warn || []), ...attrInfo.warn],
    url: addPage.url(),
  }
  log('=== 预览 ===')
  console.log(JSON.stringify(preview, null, 1))

  if (!confirm) {
    await addPage.close().catch(() => { })
    await cleanup()
    console.log('\n★ 只到预览，没有发任何写请求。带 --confirm true 才会真上架。')
    emit({ ok: true, engine: 'http', stopped: true, needConfirm: true, ...preview, text: `预览完成（未提交）：${title}｜SKU ${preview.skus} 行｜主图 ${preview.gallery} 张` })
  }

  /* ───── 段 5 + 6：两次请求 ───── */
  if (ANTI?.reserveSlot) {
    const slot = await ANTI.reserveSlot(shopKey, 'pdd.mms.commit.submit', { log })
    if (slot?.waitMs) log(`频控等待 ${slot.waitMs}ms`)
  }

  // 页面引用可能变 detached Frame（拼多多换路由/组件重挂），每次发请求前重新抓一次活页
  const liveAddPage = async () => {
    let pg = (await browser.pages()).find(p => !p.isClosed() && /goods_add/.test(p.url()) && /[?&]goods_id=\d+/.test(p.url()))
    if (!pg) pg = addPage
    return pg
  }
  const post = async (url, obj) => {
    let lastErr = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const pg = await liveAddPage()
      try {
        const r = await pg.evaluate(async (u, bd) => {
          try {
            const res = await fetch(u, {
              method: 'POST', credentials: 'include',
              headers: { 'Content-Type': 'application/json' }, body: bd,
            })
            return { status: res.status, txt: await res.text() }
          } catch (e) { return { fetchError: String(e?.message || e) } }
        }, url, obj)
        let j = null
        try { j = JSON.parse(r.txt) } catch { }
        return { ...r, json: j }
      } catch (e) {
        lastErr = e
        if (!/detached|context was destroyed|Target closed|Session closed/i.test(String(e?.message || e))) throw e
        log(`⚠ 页面上下文失效，第 ${attempt + 1} 次重试`)
        await sleep(2500)
      }
    }
    throw lastErr
  }

  const postLegacy = async (url, obj) => {
    const r = await addPage.evaluate(async (u, bd) => {
      try {
        const res = await fetch(u, {
          method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json' }, body: bd,
        })
        return { status: res.status, txt: await res.text() }
      } catch (e) { return { fetchError: String(e?.message || e) } }
    }, url, obj)
    let j = null
    try { j = JSON.parse(r.txt) } catch { }
    return { ...r, json: j }
  }

  log('① action/edit（暂存）…')
  const r1 = await post('https://mms.pinduoduo.com/glide/mms/goodsCommit/action/edit', JSON.stringify(body))
  log('   →', r1.status, String(r1.txt || r1.fetchError || '').slice(0, 200))
  if (!r1.json?.success) {
    await addPage.close().catch(() => { })
    await cleanup()
    const msg = r1.json?.error_msg || r1.fetchError || r1.txt || ''
    const code = r1.json?.error_code ?? null
    emit({
      ok: false, engine: 'http', step: 5, stage: 'action/edit',
      failureKind: code === 600114 ? 'biz_state' : 'api_error',
      errorCode: code, text: `暂存失败（${code}）：${String(msg).slice(0, 200)}`,
      hint: code === 600114 ? '该草稿处于驳回状态，不能更新；换一套标题+主图重开草稿' : '',
      commitId, goodsId,
    })
  }
  if (ANTI?.recordResult) ANTI.recordResult(shopKey, 'ok', { endpoint: 'goodsCommit/action/edit' })

  await sleep(5200)

  const submitBody = {
    goods_commit_id: String(commitId),
    goods_id: goodsId,
    is_onsale: true,
    third_type: 0,
    if_allow_submit_mall_checking: true,
  }
  log('② commit/submit（真上架）…')
  const r2 = await post('https://mms.pinduoduo.com/glide/v2/mms/edit/commit/submit', JSON.stringify(submitBody))
  log('   →', r2.status, String(r2.txt || r2.fetchError || '').slice(0, 260))

  const ok2 = !!r2.json?.success
  if (ANTI?.recordResult) ANTI.recordResult(shopKey, ok2 ? 'ok' : 'bizfail', { endpoint: 'edit/commit/submit', code: r2.json?.error_code })

  await addPage.close().catch(() => { })
  await catPage.close().catch(() => { })
  await cleanup()

  result = {
    ok: ok2, engine: 'http', commitId, goodsId, title, tinyName: tiny,
    skuRows: (body.skus || []).length,
    gallery: (body.gallery || []).length,
    description: body.goods_desc,
    skuSpecs: (body.skus || []).map(s => (s.spec || []).map(x => `${x.spec_name}#${x.spec_id}`).join('+')),
    specPropertyItems: (body.goods_properties || []).filter(p => Number(p.parent_spec_id) > 0).map(p => `${p.value}#${p.spec_id}`),
    actionEdit: { success: !!r1.json?.success, code: r1.json?.error_code ?? null },
    submit: { success: ok2, code: r2.json?.error_code ?? null, msg: r2.json?.error_msg || '' },
    warnings: preview.warnings,
    text: ok2
      ? `上架成功 goodsId=${goodsId}（${(body.skus || []).length} SKU，主图 ${(body.gallery || []).length} 张）`
      : `提交失败 ${r2.json?.error_code ?? ''}：${String(r2.json?.error_msg || r2.fetchError || '').slice(0, 200)}`,
    // 600123 的成因：skus[].spec 与 goods_properties 里的规格清单不一致（SKU 已重建、清单仍是模板旧值）。
    // 上面已同步两处；若仍报 600123，dump 提交体核对 preview.skuSpecs 与 preview.specPropertyItems。
    hint: r2.json?.error_code === 600123
      ? '规格信息不合法：核对 SKU 规格与 goods_properties 规格清单是否完全一致（dump: PDD_DUMP_BODY=path）'
      : '',
  }
  emit(result)
} catch (e) {
  await cleanup().catch(() => { })
  emit({
    ok: false, engine: 'http', failureKind: e?.kind || 'api_error',
    text: String(e?.message || e).slice(0, 300),
    hint: e?.kind === 'token_expired' ? '到「账号连接」页面重新扫码登录该拼多多账号' : '',
  })
}




