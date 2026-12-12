/**
 * 拼多多图片空间 · HTTP 上传（页面内 fetch，4 步）
 * ────────────────────────────────────────────────────────────────────
 * 2026-12-10 在图库页（/material/upload）用 CDP 往真实上传控件投文件抓包得到，
 * 每一步的 URL、字段都照页面实际发出的请求写，不要「优化」。
 *
 *   ① POST mms.pinduoduo.com/galerie/business/get_signature
 *        body    {"bucket_tag":"mms-goods-image"}
 *        headers Content-Type + Anti-Content          ← 要带 Anti-Content
 *        → result.signature（约 620 字符，upload_sign 专用）
 *   ② POST file.pinduoduo.com/v3/store_image
 *        FormData: image=<Blob>, upload_sign=<签名>   ← 只有这两个字段
 *        → {url(=pfs.pinduoduo.com 临时地址), width, height, size}
 *   ③ POST mms.pinduoduo.com/garner/mms/file/create
 *        headers Content-Type + Anti-Content          ← 要带 Anti-Content
 *        body    {url, name, extension, create_time}
 *        → result = file_id（数字）
 *   ④ POST mms.pinduoduo.com/garner/mms/file/queryFileDetail
 *        headers Content-Type + Anti-Content
 *        body    {file_id, file_url}
 *        → result.url = img.pddpic.com/mms-goods-image/<日期>/<uuid>.jpeg(.a.jpeg)
 *
 * ★ Anti-Content 是硬要求（2026-12-10 实测 4 组对照）：
 *     ①③ 不带这个头 → 一律 `40002 操作太过频繁，请稍后再试`。
 *     这个报错是假象：跟频率无关，跟 bucket_tag 也无关，就是缺头。
 *     同一个请求体、同一个页面、同一份 cookie，补上头立刻 1000000。
 *
 * ★ Anti-Content 从哪来：
 *     页面 webpack 模块表里的生成器，`new` 出来调 `messagePack()`，约 460 字符。
 *     图库页（独立子应用，669 个模块）里是模块 id **201**；备选 293。
 *     主应用页（/goods/goods_list）里旧代码用的是字符串键 'fbeZ'，本次没验。
 *     每次调用生成一个新值，不要复用旧值（旧值能不能复用没测过）。
 *
 * ★ 必须在已登录的 mms 页面上下文里执行（page.evaluate）。
 *   图库页 /material/upload 实测可用；类目页 / 新建页没单独验过。
 *
 * ★ 性能：单张约 2 秒（含两次 0.5 秒固定间隔 + 三次生成 Anti-Content）。
 */

import { readFileSync } from 'node:fs'

export const PDD_GET_SIGNATURE_URL = 'https://mms.pinduoduo.com/galerie/business/get_signature'
export const PDD_STORE_IMAGE_URL = 'https://file.pinduoduo.com/v3/store_image'
export const PDD_FILE_CREATE_URL = 'https://mms.pinduoduo.com/garner/mms/file/create'
export const PDD_FILE_DETAIL_URL = 'https://mms.pinduoduo.com/garner/mms/file/queryFileDetail'
export const PDD_IMAGE_BUCKET_TAG = 'mms-goods-image'
export const PDD_IMAGE_MAX_BYTES = 3 * 1024 * 1024

/** 页面里生成 Anti-Content 的 webpack 模块 id，按顺序尝试 */
export const PDD_ANTI_MODULE_IDS = ['201', '293']

/** 是否已是拼多多图床地址（可直接用，不用再传） */
export function isPddCdnUrl(u) {
  return /^https?:\/\/(img|pfs|video\d*)\.pddpic\.com\//i.test(String(u || ''))
    || /^https?:\/\/pfs\.pinduoduo\.com\//i.test(String(u || ''))
}

/** 文件名去扩展名（图片空间里显示的「素材名称」） */
export function imageBaseName(filePath) {
  const base = String(filePath || '').replace(/\\/g, '/').split('/').pop() || 'image'
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function mimeOf(filePath) {
  if (/\.png$/i.test(filePath)) return 'image/png'
  if (/\.gif$/i.test(filePath)) return 'image/gif'
  return 'image/jpeg'
}

/**
 * 往页面里装 `window.__pddAnti()`：从 webpack 模块表找出能生成 Anti-Content 的模块。
 * 幂等，重复调用直接返回。只在找不到时才报错。
 *
 * @returns {Promise<{ok:boolean, moduleId?:string, len?:number, error?:string}>}
 */
export async function ensurePddAnti(page) {
  return page.evaluate((ids) => {
    const w = window
    if (typeof w.__pddAnti === 'function') {
      try { return { ok: true, moduleId: w.__pddAntiModuleId, len: String(w.__pddAnti()).length, cached: true } } catch { }
    }
    const wp = w.webpackJsonp
    if (!Array.isArray(wp)) return { ok: false, error: 'webpackJsonp 不存在' }
    const looksLike = (s) => typeof s === 'string' && s.length >= 300 && s.length <= 700 && /^0a[A-Za-z0-9_\-]+$/.test(s)
    for (const id of ids) {
      for (const chunk of wp) {
        const table = chunk && chunk[1]
        if (!table || typeof table !== 'object' || !table[id]) continue
        try {
          const module = { exports: {} }
          table[id](module, module.exports, () => ({}))
          const Fn = module.exports && (module.exports.default || module.exports)
          if (typeof Fn !== 'function') continue
          const probe = new Fn()
          if (typeof probe.messagePack !== 'function') continue
          const s = String(probe.messagePack())
          if (!looksLike(s)) continue
          w.__pddAntiModuleId = id
          w.__pddAnti = function () {
            const inst = new Fn()
            if (typeof inst.updateServerTime === 'function') inst.updateServerTime(Date.now())
            return String(inst.messagePack())
          }
          return { ok: true, moduleId: id, len: s.length }
        } catch { }
      }
    }
    return { ok: false, error: '模块表里没找到 Anti-Content 生成器（试过 id：' + ids.join(', ') + '）' }
  }, PDD_ANTI_MODULE_IDS)
}

/**
 * 上传单张本地图片。
 *
 * @param {import('puppeteer-core').Page} page 已登录的 mms 页面
 * @param {string} filePath 本地图片绝对路径
 * @returns {Promise<{ok:boolean,url?:string,fileId?:number,width?:number,height?:number,size?:number,error?:string,errorCode?:number,steps?:string[],name?:string,ms:number}>}
 */
export async function uploadPddImageFromPath(page, filePath) {
  const t0 = Date.now()
  let b64, mime, name
  try {
    b64 = readFileSync(filePath).toString('base64')
    mime = mimeOf(filePath)
    name = imageBaseName(filePath)
  } catch (e) {
    return { ok: false, error: `读文件失败：${e?.message || String(e)}`, ms: Date.now() - t0 }
  }

  const r = await page.evaluate(async (a) => {
    const out = { ok: false, steps: [] }
    const anti = () => {
      if (typeof window.__pddAnti !== 'function') throw new Error('window.__pddAnti 未注入（先调 ensurePddAnti）')
      return window.__pddAnti()
    }
    const jsonHeaders = () => ({ 'Content-Type': 'application/json', 'Anti-Content': anti() })
    const call = async (url, init) => {
      const res = await fetch(url, { credentials: 'include', ...init })
      const j = await res.json().catch(() => ({}))
      return { status: res.status, j }
    }
    try {
      // ① 签名
      const s = await call(a.sigUrl, { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ bucket_tag: a.bucketTag }) })
      const sig = s.j?.result?.signature
      out.steps.push(`signature:${s.status}/${s.j?.error_code ?? '-'}/${sig ? sig.length : 0}`)
      if (!sig) { out.error = 'get_signature 未返回签名：' + JSON.stringify(s.j).slice(0, 200); out.errorCode = s.j?.error_code; return out }

      // ② 直传
      const bin = atob(a.b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const fd = new FormData()
      fd.append('image', new Blob([bytes], { type: a.mime }), a.name)
      fd.append('upload_sign', sig)
      const st = await call(a.storeUrl, { method: 'POST', body: fd })
      out.steps.push(`store_image:${st.status}/${st.j?.error_code ?? '-'}`)
      const pfsUrl = st.j?.url
      if (!pfsUrl) { out.error = 'store_image 未返回 url：' + JSON.stringify(st.j).slice(0, 200); out.errorCode = st.j?.error_code; return out }

      await new Promise(r => setTimeout(r, 500))

      // ③ 登记
      const cr = await call(a.createUrl, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ url: pfsUrl, name: a.name, extension: 'jpeg', create_time: Date.now() }),
      })
      out.steps.push(`file/create:${cr.status}/${cr.j?.error_code ?? '-'}/${cr.j?.result ?? '-'}`)
      if (!cr.j?.result) { out.error = 'file/create 失败：' + (cr.j?.error_msg || JSON.stringify(cr.j).slice(0, 200)); out.errorCode = cr.j?.error_code; return out }

      await new Promise(r => setTimeout(r, 500))

      // ④ 详情（拿正式 CDN 地址）
      const dt = await call(a.detailUrl, { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ file_id: cr.j.result, file_url: pfsUrl }) })
      out.steps.push(`queryFileDetail:${dt.status}/${dt.j?.error_code ?? '-'}`)
      const d = dt.j?.result
      if (!d?.url) { out.error = 'queryFileDetail 无 url：' + JSON.stringify(dt.j).slice(0, 200); out.errorCode = dt.j?.error_code; return out }

      out.ok = true
      out.url = d.url
      out.fileId = cr.j.result
      out.width = d.width ?? d?.extra_info?.width
      out.height = d.height ?? d?.extra_info?.height
      out.size = d.size ?? d?.extra_info?.size
      return out
    } catch (e) {
      out.error = String(e?.message || e).slice(0, 250)
      return out
    }
  }, {
    sigUrl: PDD_GET_SIGNATURE_URL,
    storeUrl: PDD_STORE_IMAGE_URL,
    createUrl: PDD_FILE_CREATE_URL,
    detailUrl: PDD_FILE_DETAIL_URL,
    bucketTag: PDD_IMAGE_BUCKET_TAG,
    b64, mime, name,
  })

  return { ...r, name, ms: Date.now() - t0 }
}

/**
 * 批量上传（串行；同一本地路径只传一次；已是图床地址的直接放行）。
 *
 * @param {import('puppeteer-core').Page} page
 * @param {string[]} paths 本地图片路径（可重复，会按路径去重）
 * @param {(done:number,total:number,r:object,path:string)=>void} [onProgress]
 * @returns {Promise<Map<string, object>>} 路径 → 上传结果
 */
export async function uploadPddImages(page, paths, onProgress) {
  const uniq = [...new Set(paths)]
  const out = new Map()
  for (let i = 0; i < uniq.length; i++) {
    const p = uniq[i]
    if (isPddCdnUrl(p)) { out.set(p, { ok: true, url: p, fileId: null, reused: true, ms: 0 }); if (onProgress) onProgress(i + 1, uniq.length, out.get(p), p); continue }
    let r = await uploadPddImageFromPath(page, p)
    // 「操作太过频繁」偶发时等一下重试，最多 3 次
    let retry = 0
    while (!r.ok && /频繁|稍后/.test(String(r.error || '')) && retry < 3) {
      retry++
      await new Promise(res => setTimeout(res, 2000 * retry))
      r = await uploadPddImageFromPath(page, p)
    }
    out.set(p, r)
    if (onProgress) onProgress(i + 1, uniq.length, r, p)
  }
  return out
}
