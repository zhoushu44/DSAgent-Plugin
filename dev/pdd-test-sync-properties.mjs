// 单变量测试：仅移除现有草稿保存请求中多余规格属性；不调用上架接口。
import fs from 'node:fs'; import path from 'node:path'; import {pathToFileURL} from 'node:url'; import puppeteer from 'puppeteer-core';
const root=process.cwd(), input=path.join(root,'artifacts/pdd-publish-http/sku-preview-2.json');const b=JSON.parse(fs.readFileSync(input,'utf8'));
if(String(b.goods_id)!=='1040534123982'||String(b.goods_commit_id)!=='208390401400')throw Error('草稿身份不匹配');
const keys=new Set(b.skus.flatMap(s=>s.spec.map(p=>`${p.parent_id}:${p.spec_id}`)));const before=b.goods_properties.length;
b.goods_properties=b.goods_properties.filter(p=>!Number(p.parent_spec_id)||keys.has(`${p.parent_spec_id}:${p.spec_id}`));
if(before-b.goods_properties.length!==1||keys.size!==2)throw Error('规格差异不符合预期');
const {launchNoWindowStealth}=await import(pathToFileURL(path.join(root,'skills/_shared/pdd-launch.mjs')).href);const l=await launchNoWindowStealth('pdd_mms_800050996',puppeteer,{visible:true});
try {const p=await l.browser.newPage();await p.goto('https://mms.pinduoduo.com/goods/goods_list',{waitUntil:'domcontentloaded',timeout:60000});if(/login/.test(p.url()))throw Error('登录失效');const r=await p.evaluate(async b=>{const r=await fetch('/glide/mms/goodsCommit/action/edit',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return {status:r.status,text:await r.text()}},b);console.log(JSON.stringify({removed:before-b.goods_properties.length,result:r}));}finally{await l.close()}
