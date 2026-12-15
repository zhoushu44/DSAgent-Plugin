// 保存已预览的商品到指定草稿；仅 action/edit，不执行提交上架。
import fs from 'node:fs'; import path from 'node:path'; import {pathToFileURL} from 'node:url'; import puppeteer from 'puppeteer-core';
const root=process.cwd(); const body=JSON.parse(fs.readFileSync(path.join(root,'artifacts/pdd-publish-http/sku-preview-2.json'),'utf8'));
if(String(body.goods_id)!=='1040534123982'||String(body.goods_commit_id)!=='208390401400') throw Error('草稿 ID 与预览不一致');
const {launchNoWindowStealth}=await import(pathToFileURL(path.join(root,'skills/_shared/pdd-launch.mjs')).href);
const l=await launchNoWindowStealth('pdd_mms_800050996',puppeteer,{visible:true});
try {const p=await l.browser.newPage(); await p.goto('https://mms.pinduoduo.com/goods/goods_list',{waitUntil:'domcontentloaded',timeout:60000});
if(/login/.test(p.url())) throw Error('登录状态失效');
const result=await p.evaluate(async b=>{const r=await fetch('/glide/mms/goodsCommit/action/edit',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return {status:r.status,text:await r.text()}},body);
console.log(JSON.stringify({goodsId:body.goods_id,commitId:body.goods_commit_id,actionEdit:result}));
} finally {await l.close()}
