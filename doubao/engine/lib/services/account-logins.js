/**
 * account-logins.js —— 账号「第二轨」：用户名 / 密码凭据
 *
 * ══════════════════════════════════════════════════════════════
 *  为什么要有这一层（复刻 Accio 的账号模型）
 * ══════════════════════════════════════════════════════════════
 *  现有 dsagent-accounts.json 只存 Cookie（第一轨）。Cookie 一过期，
 *  整个链路就停在「请到账号连接重新登录」——拼多多商家后台的会话只有几小时，
 *  这就等于每天都要人工扫一次码。
 *
 *  第二轨解决的是「掉登录之后怎么办」：
 *    Cookie 失效 → 自动用保存的账号密码登一次 → 拿到新 Cookie → 回写 → 继续跑
 *
 *  存放位置：~/.dsh/dsagent-logins.json
 *  加密方式：复用 secure-store.js 的同一套信封
 *            HKDF(机器标识, salt) → AES-256-GCM
 *            ★ 拷走文件到别的机器解不开（机器标识参与派生）
 *            ★ 与 dsagent-accounts.json 各自独立 salt，互不影响
 *
 * ══════════════════════════════════════════════════════════════
 *  数据形状
 * ══════════════════════════════════════════════════════════════
 *  {
 *    "pdd_mms_800050996": {
 *      "shopKey": "pdd_mms_800050996",
 *      "platform": "pdd_mms",
 *      "user": "13800000000",
 *      "password": "******",          // 信封加密后落盘，读出来才解密
 *      "autoRelogin": true,
 *      "lastOkAt": "2026-12-06T01:20:00.000Z",
 *      "failCount": 0,
 *      "lastError": null,
 *      "updatedAt": "2026-12-06T01:20:00.000Z"
 *    }
 *  }
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { encodeCredentials, decodeCredentialsFile } from './secure-store.js'

export const LOGIN_STORE = path.join(os.homedir(), '.dsh', 'dsagent-logins.json')

/** 从 shopKey 猜平台前缀：pdd_mms_800050996 → pdd_mms */
export function platformOf(shopKey) {
  const s = String(shopKey || '')
  if (/^pdd_mms_/.test(s)) return 'pdd_mms'
  if (/^pdd_/.test(s)) return 'pdd'
  return s.split('_')[0] || ''
}

function readAll() {
  const r = decodeCredentialsFile(LOGIN_STORE, (o) =>
    o && typeof o === 'object' && !Array.isArray(o) ? o : null
  )
  if (!r.ok) return {}
  return r.data || {}
}

function writeAll(data) {
  const { payload, encrypted } = encodeCredentials(LOGIN_STORE, data)
  fs.mkdirSync(path.dirname(LOGIN_STORE), { recursive: true })
  const tmp = LOGIN_STORE + '.tmp'
  fs.writeFileSync(tmp, payload, { mode: 0o600 })
  fs.renameSync(tmp, LOGIN_STORE)
  return { encrypted }
}

/** 新增 / 覆盖一条凭据。password 为明文入参，落盘即加密。 */
export function upsertLogin(shopKey, patch = {}) {
  if (!shopKey) return { ok: false, error: '缺 shopKey' }
  const all = readAll()
  const prev = all[shopKey] || {}
  const next = {
    ...prev,
    ...patch,
    shopKey,
    platform: patch.platform || prev.platform || platformOf(shopKey),
    updatedAt: new Date().toISOString(),
  }
  if (next.password === undefined && prev.password === undefined) {
    return { ok: false, error: '缺 password' }
  }
  all[shopKey] = next
  const w = writeAll(all)
  return {
    ok: true,
    encrypted: w.encrypted,
    stored: {
      shopKey: next.shopKey,
      platform: next.platform,
      user: next.user,
      autoRelogin: !!next.autoRelogin,
    },
  }
}

export function getLogin(shopKey) {
  return readAll()[shopKey] || null
}

export function removeLogin(shopKey) {
  const all = readAll()
  if (!all[shopKey]) return { ok: false, error: 'not_found' }
  delete all[shopKey]
  writeAll(all)
  return { ok: true }
}

/** 列表：绝不返回密码 */
export function listLogins() {
  return Object.values(readAll()).map((r) => ({
    shopKey: r.shopKey,
    platform: r.platform,
    user: r.user,
    hasPassword: !!r.password,
    autoRelogin: !!r.autoRelogin,
    lastOkAt: r.lastOkAt || null,
    failCount: r.failCount || 0,
    lastError: r.lastError || null,
    updatedAt: r.updatedAt || null,
  }))
}

/** 记录一次重登结果（成功清失败计数，失败累加） */
export function markResult(shopKey, { ok, reason } = {}) {
  const all = readAll()
  const r = all[shopKey]
  if (!r) return { ok: false, error: 'no_login' }
  if (ok) {
    r.lastOkAt = new Date().toISOString()
    r.failCount = 0
    r.lastError = null
  } else {
    r.failCount = (r.failCount || 0) + 1
    r.lastError = String(reason || 'unknown').slice(0, 200)
  }
  writeAll(all)
  return { ok: true, failCount: r.failCount, lastOkAt: r.lastOkAt || null }
}

/**
 * 该账号现在是否应该尝试自动重登。
 *   · 没有凭据 → 不试
 *   · autoRelogin=false → 不试
 *   · 连续失败 ≥3 次 → 暂停自动重登（防止把账号打到风控）
 */
export function shouldAutoRelogin(shopKey) {
  const r = getLogin(shopKey)
  if (!r || !r.password) return { ok: false, reason: 'no_credential' }
  if (!r.autoRelogin) return { ok: false, reason: 'auto_relogin_off' }
  if ((r.failCount || 0) >= 3) return { ok: false, reason: 'too_many_failures' }
  return { ok: true }
}
