// 只读：列出店铺全部商品，按关键词过滤，看 id / 在售状态 / SKU 数。不发任何写请求。
// 复用项目已验证的 listGoodsFull（纯 Node，不走浏览器）。
import * as path from 'node:path'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { pathToFileURL } from 'node:url'
const PLUGIN = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const [shopKey, keyword = ''] = process.argv.slice(2)
const { listGoodsFull } = await import(pathToFileURL(path.join(PLUGIN, 'skills', '_shared', 'pdd-goods-full.mjs')).href)
const { request } = await import(pathToFileURL(path.join(PLUGIN, 'skills', '_shared', 'pdd-request.mjs')).href)
const { CredentialStore } = await import(pathToFileURL(path.join(PLUGIN, 'lib', 'services', 'credential-store.js')).href)
const store = new CredentialStore(path.join(os.homedir(), '.dsh', 'dsagent-accounts.json'))
const acc = store.listAccounts().find(a => a.shop_key === shopKey)
if (!acc?.cookies) { console.log('凭证库里没有该账号的 cookies'); process.exit(2) }
let ls = {}
try { ls = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'pdd-risk-seeds', String(shopKey).replace(/[^\w.-]/g, '_') + '.json'), 'utf8')).localStorage || {} } catch { }
const ACC = { cookies: acc.cookies, localStorage: ls }
const full = await listGoodsFull((p, b, o) => request(p, b, { account: ACC, shopKey, ...o }), ACC, shopKey, { max: 200, concurrency: 5, useCache: false })
const goods = (full.goods || []).filter(g => !keyword || String(g.title || '').includes(keyword))
console.log(`命中 ${goods.length} 条（全店 ${(full.goods || []).length} 条）`)
for (const g of goods) console.log(JSON.stringify({ goods_id: g.id, title: String(g.title || '').slice(0, 28), onSale: g.isOnSale, status: g.status ?? g.goodsStatus, sku: g.skuCount, price: g.price, priceMax: g.priceMax }))
