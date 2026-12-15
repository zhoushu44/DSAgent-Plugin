/**
 * account-relogin.mjs —— 掉登录自愈（Accio 式第 3、4 层）
 *
 * ══════════════════════════════════════════════════════════════
 *  流程
 * ══════════════════════════════════════════════════════════════
 *   1. 读第二轨凭据（account-logins.js，AES 信封）
 *   2. 用该账号自己的 Chrome Profile 打开登录页
 *   3. 填账号 / 密码 → 提交
 *   4. 拿到关键 Cookie（PDD=PASS_ID / 淘宝=unb+cookie2）
 *        ├─ 成功  → 回写 dsagent-accounts.json（第一轨）→ 打印 cookie_str
 *        └─ 遇滑块 → 不硬试，标记 need_human，窗口留着等你拖一次
 *                    （拖完继续轮询，最多 humanWait 秒）
 *   5. 结果记到凭据（lastOkAt / failCount），失败 3 次后暂停自动重登
 *
 * ══════════════════════════════════════════════════════════════
 *  CLI
 * ══════════════════════════════════════════════════════════════
 *   node account-relogin.mjs add --shop pdd_mms_800050996 --user 13800000000 --pass **** --auto
 *   node account-relogin.mjs list
 *   node account-relogin.mjs remove --shop pdd_mms_800050996
 *   node account-relogin.mjs relogin --shop pdd_mms_800050996 [--human-wait 240] [--visible]
 *   node account-relogin.mjs status --shop pdd_mms_800050996
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

import {
  getLogin, upsertLogin, removeLogin, listLogins, markResult, shouldAutoRelogin, platformOf, LOGIN_STORE,
} from './account-logins.js'
import { decodeCredentialsFile, encodeCredentials } from './secure-store.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..', '..')
const ACCOUNTS_STORE = path.join(os.homedir(), '.dsh', 'dsagent-accounts.json')
const RESULT_DIR = path.join(os.homedir(), '.dsh')

const require = createRequire(path.join(PLUGIN_ROOT, 'package.json'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ── 平台适配器：登录页 + 选择器 + 成功判定 ─────────────────── */
const ADAPTERS = {
  pdd_mms: {
    label: '拼多多商家后台',
    url: 'https://mms.pinduoduo.com/login/',
    user: 'input[type="text"], input[placeholder*="手机"], input[placeholder*="账号"]',
    pass: 'input[type="password"]',
    submit: 'button[type="submit"], button',
    okCookies: ['PASS_ID'],
    slider: '.nc-container, .nc_iconfont, iframe[src*="nc"], [class*="captcha"]',
  },
  taobao: {
    label: '淘宝',
    url: 'https://login.taobao.com/member/login.jhtml',
    user: '#fm-login-id, input[name="fm-login-id"]',
    pass: '#fm-login-password, input[name="fm-login-password"]',
    submit: '.fm-button, button[type="submit"]',
    okCookies: ['unb', 'cookie2'],
    slider: '#nc_1_n1z, .nc_iconfont, .baxia-dialog, #baxia-dialog-content',
  },
}

function adapterFor(platform) {
  if (ADAPTERS[platform]) return ADAPTERS[platform]
  if (/^pdd/.test(platform)) return ADAPTERS.pdd_mms
  return null
}

/* ── Cookie 回写第一轨 ─────────────────────────────────────── */
function writeBackCookies(shopKey, jar, platform) {
  const r = decodeCredentialsFile(ACCOUNTS_STORE, (o) =>
    o && typeof o === 'object' ? o : null
  )
  const data = r.ok && r.data ? r.data : { accounts: {} }
  if (!data.accounts) data.accounts = {}

  const cookieStr = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
  const prev = data.accounts[shopKey] || {}
  const accountId = shopKey.slice(platform.length + 1)

  data.accounts[shopKey] = {
    ...prev,
    shop_key: shopKey,
    platform,
    account_id: accountId,
    display_label: prev.display_label || accountId,
    cookies: jar,
    cookie_str: cookieStr,
    tb_token: jar._tb_token_ || prev.tb_token || '',
    csrf_id: prev.csrf_id || '',
    status: 'valid',
    bound_agent_ids: prev.bound_agent_ids || ['default'],
    account_meta: prev.account_meta || {},
    created_at: prev.created_at || new Date().toISOString(),
    last_checked_at: new Date().toISOString(),
    relogin_at: new Date().toISOString(),
  }

  const { payload, encrypted } = encodeCredentials(ACCOUNTS_STORE, data)
  fs.writeFileSync(ACCOUNTS_STORE, payload, { mode: 0o600 })
  return { cookieStr, encrypted, cookieCount: Object.keys(jar).length }
}

/* ── 主流程：密码登录 ─────────────────────────────────────── */
export async function relogin(shopKey, opts = {}) {
  const platform = platformOf(shopKey)
  const ad = adapterFor(platform)
  const flow = []
  const say = (m) => { flow.push(m); if (!opts.quiet) console.log('[relogin] ' + m) }

  if (!ad) return { ok: false, reason: 'unsupported_platform:' + platform, flow }
  const cred = getLogin(shopKey)
  if (!cred || !cred.password) return { ok: false, reason: 'no_credential', flow }

  let puppeteer
  try { puppeteer = require('puppeteer') } catch { puppeteer = require('puppeteer-core') }
  const { launchStealth } = await import(path.join(PLUGIN_ROOT, 'skills', '_shared', 'pdd-launch.mjs'))

  const humanWaitMs = Number(opts.humanWaitMs ?? 240000)
  say(`平台=${ad.label} 账号=${cred.user} 可见窗口=${!!opts.visible}`)

  const browser = await launchStealth(shopKey, puppeteer, {
    headless: !opts.visible,
    defaultViewport: null,
  })
  let page = (await browser.pages())[0] || (await browser.newPage())

  try {
    await page.goto(ad.url, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await sleep(2500)

    const hasOk = async () => {
      const cs = await page.cookies().catch(() => [])
      const m = Object.fromEntries(cs.map((c) => [c.name, c.value]))
      return ad.okCookies.every((n) => m[n]) ? m : null
    }

    let jar = await hasOk()
    if (jar) {
      say('已是登录态，直接取 Cookie')
    } else {
      // 若停在扫码页，先尝试切到「账号密码登录」tab
      for (const t of ['账号密码登录', '密码登录', '账号登录']) {
        const clicked = await page.evaluate((txt) => {
          const el = [...document.querySelectorAll('div,span,a,button')]
            .find((e) => (e.textContent || '').trim() === txt)
          if (el) { el.click(); return true }
          return false
        }, t).catch(() => false)
        if (clicked) { say(`切换到「${t}」`); await sleep(1200); break }
      }

      await page.waitForSelector(ad.user, { timeout: 15000 }).catch(() => null)
      const u = await page.$(ad.user)
      if (u) { await u.click({ clickCount: 3 }); await u.type(String(cred.user), { delay: 40 }) }
      const p = await page.$(ad.pass)
      if (p) { await p.click({ clickCount: 3 }); await p.type(String(cred.password), { delay: 40 }) }
      say('账号密码已填，提交')

      const btn = await page.$(ad.submit)
      if (btn) await btn.click()
      else await page.keyboard.press('Enter')

      await sleep(4000)
      jar = await hasOk()

      if (!jar) {
        const sliderSeen = await page.evaluate((sel) => {
          const el = document.querySelector(sel)
          return !!(el && (el.offsetWidth || el.offsetHeight))
        }, ad.slider).catch(() => false)

        say(sliderSeen ? '命中滑块验证 → 需要人工拖一次（窗口已留）' : '未见滑块，继续等登录结果')

        const deadline = Date.now() + humanWaitMs
        while (Date.now() < deadline) {
          await sleep(3000)
          jar = await hasOk()
          if (jar) break
        }
        if (!jar) {
          const errText = await page.evaluate(() => {
            const e = document.querySelector('[class*="error"],[class*="tip"],[class*="err"]')
            return e ? (e.textContent || '').trim().slice(0, 120) : ''
          }).catch(() => '')
          markResult(shopKey, { ok: false, reason: sliderSeen ? 'need_human_slider' : 'login_failed' })
          return {
            ok: false,
            reason: sliderSeen ? 'need_human_slider' : 'login_failed',
            detail: errText,
            flow,
            hint: sliderSeen
              ? '请在已打开的窗口里手动拖动滑块，然后重跑一次 relogin（无需再输密码）'
              : '密码或二次验证未通过，请确认凭据',
          }
        }
      }
    }

    const wb = writeBackCookies(shopKey, jar, platform)
    markResult(shopKey, { ok: true })
    fs.mkdirSync(RESULT_DIR, { recursive: true })
    fs.writeFileSync(
      path.join(RESULT_DIR, `relogin-${shopKey}.json`),
      JSON.stringify({ shopKey, platform, at: new Date().toISOString(), cookieCount: wb.cookieCount, encrypted: wb.encrypted }, null, 1),
      'utf8'
    )
    say(`成功：${wb.cookieCount} 个 Cookie 已回写（加密=${wb.encrypted}）`)
    return { ok: true, flow, cookieCount: wb.cookieCount, cookieStrPreview: wb.cookieStr.slice(0, 60) + '…' }
  } catch (e) {
    markResult(shopKey, { ok: false, reason: String(e && e.message).slice(0, 120) })
    return { ok: false, reason: 'exception', detail: String(e && e.message), flow }
  } finally {
    await browser.close().catch(() => {})
  }
}

/* ── 第 3/4 层落地：把任意命令包成「掉了就自愈」───────────────
 *  用法：node account-relogin.mjs run --shop pdd_mms_xxx -- node steps/index.mjs ...
 *  行为：命令正常结束 → 原样返回；
 *        输出里出现登录态失效 → 自动密码重登 → 成功后**重试一次**；
 *        重登被滑块挡住 → 返回 need_human_slider，命令不重试（避免白跑）。
 */
const EXPIRED_PAT = /token_expired|登录态失效|请重新登录|needRelogin|凭证已过期|PASS_ID\s*未出现/

function runOnce(argv) {
  return new Promise((resolve) => {
    const p = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    let buf = ''
    const onData = (d) => { const s = d.toString(); buf += s; process.stdout.write(s) }
    p.stdout.on('data', onData)
    p.stderr.on('data', onData)
    p.on('close', (code) => resolve({ code, buf }))
  })
}

export async function runWithRelogin(shopKey, argv, opts = {}) {
  if (!argv || !argv.length) return { ok: false, phase: 'no_command' }
  const say = (m) => console.log('[wrap] ' + m)

  say(`第 1 次执行（${argv.length} 个参数）`)
  const first = await runOnce(argv)

  if (!EXPIRED_PAT.test(first.buf)) {
    return { ok: first.code === 0, phase: 'no_relogin_needed', code: first.code }
  }

  say('检测到登录态失效 → 尝试自动重登')
  const can = shouldAutoRelogin(shopKey)
  if (!can.ok) {
    return { ok: false, phase: 'cannot_relogin', reason: can.reason, code: first.code }
  }

  const rl = await relogin(shopKey, opts)
  if (!rl.ok) {
    return { ok: false, phase: 'relogin_failed', reason: rl.reason, hint: rl.hint, code: first.code }
  }

  say('重登成功，重试原命令')
  const second = await runOnce(argv)
  return { ok: second.code === 0, phase: 'relogined_and_retried', relogined: true, code: second.code }
}

/* ── CLI ─────────────────────────────────────────────────── */
function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name)
  return i > 0 ? process.argv[i + 1] : def
}
const has = (name) => process.argv.includes('--' + name)

async function main() {
  const cmd = process.argv[2]
  if (cmd === 'add') {
    const r = upsertLogin(arg('shop'), {
      user: arg('user'),
      password: arg('pass'),
      autoRelogin: has('auto'),
    })
    console.log(JSON.stringify(r, null, 1))
  } else if (cmd === 'list') {
    console.log('凭据库:', LOGIN_STORE)
    console.log(JSON.stringify(listLogins(), null, 1))
  } else if (cmd === 'remove') {
    console.log(JSON.stringify(removeLogin(arg('shop')), null, 1))
  } else if (cmd === 'status') {
    const s = arg('shop')
    console.log(JSON.stringify({ login: getLogin(s) ? { ...getLogin(s), password: '***' } : null, can: shouldAutoRelogin(s) }, null, 1))
  } else if (cmd === 'relogin') {
    const r = await relogin(arg('shop'), {
      visible: has('visible'),
      humanWaitMs: Number(arg('human-wait', '240000')),
    })
    console.log(JSON.stringify(r, null, 1))
    process.exit(r.ok ? 0 : 1)
  } else if (cmd === 'run') {
    const sep = process.argv.indexOf('--')
    const rest = sep > 0 ? process.argv.slice(sep + 1) : []
    const r = await runWithRelogin(arg('shop'), rest, {
      visible: has('visible'),
      humanWaitMs: Number(arg('human-wait', '240000')),
    })
    console.log(JSON.stringify(r, null, 1))
    process.exit(r.ok ? 0 : 1)
  } else {
    console.log(`用法：
  node account-relogin.mjs add --shop <shopKey> --user <账号> --pass <密码> [--auto]
  node account-relogin.mjs list
  node account-relogin.mjs remove --shop <shopKey>
  node account-relogin.mjs relogin --shop <shopKey> [--visible] [--human-wait 240000]
  node account-relogin.mjs run --shop <shopKey> -- <要执行的命令>
  node account-relogin.mjs status --shop <shopKey>`)
  }
  process.exit(0)
}

if (process.argv[1] && process.argv[1].endsWith('account-relogin.mjs')) main()
