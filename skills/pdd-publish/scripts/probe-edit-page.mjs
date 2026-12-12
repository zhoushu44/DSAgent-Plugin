// probe-edit-page.mjs —— 看编辑页现在长什么样（平台改版后结构探测）
import p from 'puppeteer-core';
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await p.connect({ browserURL: 'http://127.0.0.1:17755', defaultViewport: null, protocolTimeout: 300000 });
  const pages = await b.pages();
  console.log('现有页面:');
  pages.forEach(pg => console.log('  ' + pg.url().slice(0, 100)));
  const list = pages.find(pg => /goods_list/.test(pg.url()));
  if (!list) { console.error('没有 goods_list'); process.exit(1); }
  await list.bringToFront();

  // 点编辑（这次记录点之前开没开新页）
  const before = (await b.pages()).length;
  const clicked = await list.evaluate(id => {
    const tables = [...document.querySelectorAll('table')];
    let best = null;
    tables.forEach(t => { const n = t.querySelectorAll('tbody tr').length; if (!best || n > best.n) best = { t, n }; });
    const tr = best && [...best.t.querySelectorAll('tbody tr')].find(x => (x.innerText || '').includes(id));
    if (!tr) return 'no-row';
    const btn = [...tr.querySelectorAll('*')].find(e => (e.innerText || '').trim() === '编辑' && e.children.length === 0);
    if (!btn) return 'no-btn';
    btn.scrollIntoView({ block: 'center' }); btn.click(); return 'clicked';
  }, '1038878055603');
  console.log('点编辑:', clicked, '| 点击前页数:', before);

  await sleep(20000);
  const after = await b.pages();
  console.log('点击后页数:', after.length);
  after.forEach(pg => console.log('  ' + pg.url().slice(0, 120)));

  // 找编辑页，dump 按钮/表单骨架
  const edit = after.filter(pg => /goods_add|type=edit/.test(pg.url())).pop();
  if (edit) {
    await edit.bringToFront();
    await sleep(10000);
    const info = await edit.evaluate(() => {
      const btns = [...document.querySelectorAll('button')].map(b => (b.innerText || '').replace(/\s+/g, '')).filter(Boolean);
      const forms = document.querySelectorAll('form, input, select, textarea').length;
      const iframes = [...document.querySelectorAll('iframe')].map(f => f.src.slice(0, 80));
      return { title: document.title, btns: btns.slice(0, 30), forms, iframes, bodyLen: document.body.innerText.length };
    });
    console.log('编辑页:', JSON.stringify(info, null, 1));
  } else {
    console.log('没找到编辑页 —— 可能改成同页跳转/抽屉');
    // 看 list 页本身有没有变化
    const listInfo = await list.evaluate(() => ({
      url: location.href,
      btns: [...document.querySelectorAll('button')].map(b => (b.innerText || '').replace(/\s+/g, '')).filter(Boolean).slice(0, 20),
      drawers: document.querySelectorAll('[class*="drawer"],[class*="modal"],[class*="dialog"]').length,
    }));
    console.log('列表页:', JSON.stringify(listInfo, null, 1));
  }
  await b.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
