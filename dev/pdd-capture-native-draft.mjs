// 捕获并拦截草稿页保存请求；严禁实际发送保存或上架请求。
import fs from 'node:fs'; import path from 'node:path'; import {pathToFileURL} from 'node:url'; import puppeteer from 'puppeteer-core';
const [shop,commit,goods]=process.argv.slice(2); if(!shop||!commit||!goods) throw Error('缺少账号或草稿 ID');
const root=process.cwd();const {launchNoWindowStealth}=await import(pathToFileURL(path.join(root,'skills/_shared/pdd-launch.mjs')).href);const l=await launchNoWindowStealth(shop,puppeteer,{visible:true});
try {const p=await l.browser.newPage();await p.setRequestInterception(true);let found=false;
p.on('request',async req=>{try {const u=req.url();if(/goodsCommit\/action\/edit|edit\/commit\/submit|edit\/commit\/save/i.test(u)){const data=req.postData()||''; if(/goodsCommit\/action\/edit/.test(u)&&data){const dest=path.join(root,'artifacts/pdd-publish-http/native-draft-edit-captured.json');fs.writeFileSync(dest,data);found=true;console.log('拦截 action/edit 并保存：'+dest+' 字节='+data.length)}else console.log('拦截写请求 '+u.split('?')[0]);await req.abort();}else await req.continue()}catch(e){console.log('interception error',e.message)}});
await p.goto(`https://mms.pinduoduo.com/goods/goods_add/index?id=${encodeURIComponent(commit)}&goods_id=${encodeURIComponent(goods)}`,{waitUntil:'domcontentloaded',timeout:90000});await new Promise(r=>setTimeout(r,18000));
const buttons=await p.evaluate(()=>[...document.querySelectorAll('button')].map(e=>({text:(e.innerText||'').trim().replace(/\s+/g,''),disabled:e.disabled,visible:!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length)})).filter(e=>e.visible&&/保存草稿/.test(e.text)));console.log('保存按钮',JSON.stringify(buttons));
if(buttons.length===1&&!buttons[0].disabled){await p.evaluate(()=>{const es=[...document.querySelectorAll('button')].filter(e=>(e.innerText||'').trim().replace(/\s+/g,'')==='保存草稿' && !e.disabled && !!(e.offsetWidth||e.offsetHeight||e.getClientRects().length));if(es.length===1)es[0].click()});await new Promise(r=>setTimeout(r,10000));}else console.log('按钮不唯一或不可用，未点击');
console.log('captured='+found);if(!found)console.log('页面提示:',(await p.evaluate(()=>document.body.innerText)).slice(-1600));
}finally{await l.close()}
