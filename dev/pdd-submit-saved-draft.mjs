// 仅提交用户确认的既有草稿，不修改草稿内容。
import path from 'node:path'; import {pathToFileURL} from 'node:url'; import puppeteer from 'puppeteer-core';
const root=process.cwd(); const {launchNoWindowStealth}=await import(pathToFileURL(path.join(root,'skills/_shared/pdd-launch.mjs')).href);
const l=await launchNoWindowStealth('pdd_mms_800050996',puppeteer,{visible:true});
try {const p=await l.browser.newPage(); await p.goto('https://mms.pinduoduo.com/goods/goods_list',{waitUntil:'domcontentloaded',timeout:60000}); if(/login/.test(p.url())) throw Error('登录状态失效');
const r=await p.evaluate(async()=>{const resp=await fetch('/glide/v2/mms/edit/commit/submit',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({goods_commit_id:'208390401400',goods_id:1040534123982,is_onsale:true,third_type:0,if_allow_submit_mall_checking:true})});return {status:resp.status,text:await resp.text()}});console.log(JSON.stringify(r));
}finally{await l.close()}
