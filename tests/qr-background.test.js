// 扫码服务（后台）：菜单、消息路由（谁能请求识别）、右键预览的登记、预览网站的脚本注册
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackground } = require('./mock.js');
const X = require('./load.js');

const OWN = 'chrome-extension://testid/popup/popup.html';
const WEB = 'https://evil.example/page';
const SITE = 'https://shop.example.com/pay?id=1';
const PNG = 'data:image/png;base64,AAAA';
const sleep = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const only = (log, id) => log.menuUpdates.filter(([i]) => i === id);
const plain = (x) => JSON.parse(JSON.stringify(x)); // vm 里创建的对象和测试里的原型不同，比较前统一成普通对象

// 假的离屏文档：记录收到的指令，按指令返回结果
function fakeOffscreen(b, values = ['https://a.example/']) {
  const sent = [];
  b.ctx.clients = { matchAll: async () => [{ url: 'chrome-extension://testid/offscreen/qr.html' }] }; // 离屏文档已经存在，不用创建
  b.chrome.runtime.sendMessage = async (m) => (sent.push(m), { ok: true, values });
  return sent;
}

test('菜单：重建时预览用的隐藏行最先建，图片上有「复制二维码内容」，「翻译此页」保留', () => {
  const b = loadBackground();
  const created = [];
  b.chrome.contextMenus.create = (o) => created.push(o);
  b.fire('installed', { reason: 'update' });
  const ids = created.map((o) => o.id);
  assert.deepEqual(ids.slice(0, 8), Array.from({ length: 8 }, (_, i) => 'xl-qr-preview-' + i), '8 个预览行在最前面');
  assert.ok(created.slice(0, 8).every((o) => o.visible === false && o.contexts.join() === 'image'), '预览行默认隐藏');
  assert.equal(created[8].id, 'xl-qr-copy');
  assert.deepEqual(plain(created[8].contexts), ['image']);
  assert.ok(ids.includes('xl-translate') && ids.includes('xl-search'), '原有菜单还在');
  assert.equal(new Set(ids).size, ids.length, 'id 不重复');
});

test('菜单：浏览器启动时菜单丢了就整体重建，没丢就只按设置刷新可见性', async () => {
  for (const lost of [true, false]) {
    const b = loadBackground();
    let rebuilt = 0;
    b.chrome.runtime.lastError = lost ? { message: 'Cannot find menu item' } : undefined;
    b.chrome.contextMenus.removeAll = () => rebuilt++;
    b.fire('startup');
    await sleep();
    assert.equal(rebuilt, lost ? 1 : 0);
  }
});

test('路由：右键点在图片上 → 隐藏「翻译此页」（二维码菜单开着时）；关掉二维码菜单后不再隐藏', async () => {
  const b = loadBackground();
  await b.send({ type: X.XL_MSG.CTX, sel: false, img: true }, WEB);
  await b.send({ type: X.XL_MSG.CTX, sel: false, img: false }, WEB);
  await b.send({ type: X.XL_MSG.CTX, sel: true, img: false }, WEB);
  assert.deepEqual(only(b.log, 'xl-translate').map((u) => u[1].visible), [false, true, false]);

  b.log.menuUpdates.length = 0;
  await b.store.sync.set({ qrMenu: false });
  b.fire('storageChanged', { qrMenu: { newValue: false } }, 'sync');
  await sleep();
  assert.deepEqual(only(b.log, 'xl-qr-copy').pop(), ['xl-qr-copy', { visible: false }], '「复制二维码内容」被隐藏');
  await b.send({ type: X.XL_MSG.CTX, sel: false, img: true }, WEB);
  assert.deepEqual(only(b.log, 'xl-translate'), [['xl-translate', { visible: true }]], '二维码菜单关了，图片上照常显示「翻译此页」');
});

test('路由：弹出菜单的扫码只接受扩展自己的页面；截图交给离屏文档识别', async () => {
  const b = loadBackground();
  const sent = fakeOffscreen(b, ['hello', 'https://a.example/']);
  b.chrome.tabs.get = async (id) => ({ id, url: 'https://news.example/a', active: true, windowId: 9 });
  let shot = null;
  b.chrome.tabs.captureVisibleTab = async (w, o) => ((shot = [w, o]), PNG);
  assert.equal(await b.send({ type: X.XL_MSG.QR_SCAN_TAB, tabId: 1 }, WEB), undefined, '网页不能调用');
  assert.deepEqual(await b.send({ type: X.XL_MSG.QR_SCAN_TAB, tabId: 1 }, OWN), { ok: true, values: ['hello', 'https://a.example/'] });
  assert.deepEqual(plain(shot), [9, { format: 'png' }]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, X.XL_MSG.QR_OFFSCREEN);
  assert.equal(sent[0].op, 'decode');
  assert.equal(sent[0].source, PNG);
});

test('路由：扫码不识别非网页 / 不在前台的标签页，也不会截图', async () => {
  for (const [tab, re] of [[{ url: 'chrome://extensions', active: true }, /不是普通网页/], [{ url: 'https://a.example/', active: false }, /切换到/]]) {
    const b = loadBackground();
    fakeOffscreen(b);
    b.chrome.tabs.get = async () => ({ windowId: 1, ...tab });
    let shots = 0;
    b.chrome.tabs.captureVisibleTab = async () => (shots++, PNG);
    const r = await b.send({ type: X.XL_MSG.QR_SCAN_TAB, tabId: 1 }, OWN);
    assert.equal(r.ok, false);
    assert.match(r.error, re);
    assert.equal(shots, 0);
  }
});

test('路由：离屏文档出错时，扫码给出错误而不是挂起', async () => {
  const b = loadBackground();
  b.ctx.clients = { matchAll: async () => [{ url: 'chrome-extension://testid/offscreen/qr.html' }] };
  b.chrome.runtime.sendMessage = async () => ({ ok: false, message: '无法读取所选图片。' });
  b.chrome.tabs.get = async () => ({ url: 'https://a.example/', active: true, windowId: 1 });
  b.chrome.tabs.captureVisibleTab = async () => PNG;
  assert.deepEqual(await b.send({ type: X.XL_MSG.QR_SCAN_TAB, tabId: 1 }, OWN), { ok: false, error: '无法读取所选图片。' });
});

test('离屏文档不存在时先创建（只创建一次），再发指令', async () => {
  let created = [];
  let open = false;
  const b = loadBackground({ offscreen: { createDocument: async (o) => (created.push(o), await sleep(5), (open = true)) } });
  b.ctx.clients = { matchAll: async () => (open ? [{ url: 'chrome-extension://testid/offscreen/qr.html' }] : []) };
  b.chrome.runtime.sendMessage = async () => ({ ok: true, values: [] });
  b.chrome.tabs.get = async () => ({ url: 'https://a.example/', active: true, windowId: 1 });
  b.chrome.tabs.captureVisibleTab = async () => PNG;
  await Promise.all([1, 2, 3].map(() => b.send({ type: X.XL_MSG.QR_SCAN_TAB, tabId: 1 }, OWN)));
  assert.equal(created.length, 1, '三个并发请求只创建一次');
  assert.equal(created[0].url, 'offscreen/qr.html');
  assert.deepEqual(plain(created[0].reasons), ['BLOBS', 'CLIPBOARD']);
});

test('路由：网页脚本请求识别 — 只有预览名单里的网站、带标签页、data 图片才处理', async () => {
  const b = loadBackground();
  const sent = fakeOffscreen(b, ['x']);
  await b.store.sync.set({ qrSites: ['example.com'] });
  b.fire('storageChanged', { qrSites: {} }, 'sync');
  await sleep();
  const tab = { id: 5 };
  const ask = (m, url, t = tab) => b.send({ type: X.XL_MSG.QR_DECODE, ...m }, url, t);
  assert.deepEqual(await ask({ source: PNG }, SITE), ['x'], '名单里的网站（子域名也算）');
  const before = sent.length;
  assert.equal(await ask({ source: PNG }, WEB), null, '不在名单里');
  assert.equal(await ask({ source: PNG }, SITE, null), null, '没有标签页（不是内容脚本）');
  assert.equal(await ask({ source: 'https://evil.example/x.png' }, SITE), null, '不是 data 图片');
  assert.equal(await ask({ source: 'data:text/html;base64,AAAA' }, SITE), null, '不是图片类型');
  assert.equal(await ask({}, SITE), null);
  assert.equal(sent.length, before, '被拒绝的请求没有到达离屏文档');
});

test('路由：右键预览的登记 — 只给当前标签页登记，菜单行只匹配「这个页面 + 这张图」', async () => {
  const b = loadBackground();
  await b.store.sync.set({ qrSites: ['example.com'] });
  b.fire('storageChanged', { qrSites: {} }, 'sync');
  await sleep();
  b.chrome.tabs.query = async () => [{ id: 5 }];
  b.log.menuUpdates.length = 0;
  const img = 'https://cdn.example.com/qr.png?v=1';
  const label = (values, url = SITE, tab = { id: 5 }, src = img) => b.send({ type: X.XL_MSG.QR_LABEL, src, values }, url, tab);

  await label(['https://pay.example/x']);
  assert.deepEqual(b.log.menuUpdates.at(-1), ['xl-qr-preview-0', { title: 'https://pay.example/x', visible: true, documentUrlPatterns: [SITE], targetUrlPatterns: [img] }]);

  await label(['https://pay.example/x']); // 内容没变：不重复更新
  const n = b.log.menuUpdates.length;
  await label(['https://pay.example/x']);
  assert.equal(b.log.menuUpdates.length, n);

  await label(['a', 'b\nc']); // 多个结果：标题里换行压成空格，用 · 连接
  assert.equal(b.log.menuUpdates.at(-1)[1].title, 'a  ·  b c');
  assert.equal(b.log.menuUpdates.at(-1)[0], 'xl-qr-preview-0', '同一张图复用同一行');

  await label(['z'], SITE, { id: 5 }, 'https://cdn.example.com/other.png');
  assert.equal(b.log.menuUpdates.at(-1)[0], 'xl-qr-preview-1', '另一张图用下一行');

  await label([]); // 撤销
  assert.deepEqual(b.log.menuUpdates.at(-1), ['xl-qr-preview-0', { visible: false, title: '二维码内容', targetUrlPatterns: ['https://invalid.invalid/'], documentUrlPatterns: ['https://invalid.invalid/'] }]);

  const m = b.log.menuUpdates.length;
  await label(['x'], WEB); // 不在名单里
  await label(['x'], SITE, { id: 6 }); // 不是当前标签页
  await label(['x'], SITE, null); // 没有标签页
  await label(['x'], SITE, { id: 5 }, 'https://a.example/*'); // 带通配符的图片地址不接受（会放宽匹配）
  await label(['x'], SITE, { id: 5 }, 'data:image/png;base64,AAAA#frag'); // data 地址带片段不接受
  assert.equal(b.log.menuUpdates.length, m, '以上都没有登记任何菜单行');
});

test('右键预览：切换标签页、窗口失焦、设置变化都会清空登记', async () => {
  const b = loadBackground();
  let onActivated = null;
  await b.store.sync.set({ qrSites: ['example.com'] });
  b.fire('storageChanged', { qrSites: {} }, 'sync');
  await sleep();
  b.log.menuUpdates.length = 0;
  b.fire('storageChanged', { qrMenu: {} }, 'sync');
  await sleep();
  const hidden = b.log.menuUpdates.filter(([id, o]) => id.startsWith('xl-qr-preview-') && o.visible === false);
  assert.equal(hidden.length, 8, '8 行全部撤销');
});

test('预览网站：按名单动态注册脚本（子域名也生效），清空名单或关掉总开关就注销，被移出的页面收到 detach', async () => {
  const reg = [];
  let current = null;
  const sentTo = [];
  const b = loadBackground({
    scripting: {
      getRegisteredContentScripts: async () => (current ? [current] : []),
      registerContentScripts: async ([s]) => (reg.push(['register', s]), (current = s)),
      updateContentScripts: async ([s]) => (reg.push(['update', s]), (current = { ...current, ...s })),
      unregisterContentScripts: async () => (reg.push(['unregister']), (current = null)),
      executeScript: async () => [],
    },
    tabs: {
      onUpdated: { addListener() {} },
      query: async ({ url } = {}) => [{ id: 3, url: 'https://shop.example.com/a' }, { id: 4, url: 'https://other.org/' }].filter((t) => !url || [].concat(url).some((p) => new RegExp('^' + p.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*') + '$').test(new URL(t.url).origin + '/'))), // 只返回匹配的标签页
      sendMessage: async (id, m) => sentTo.push([id, m]),
    },
  });

  await b.store.sync.set({ qrSites: ['example.com'] });
  b.fire('storageChanged', { qrSites: {} }, 'sync');
  await sleep(30);
  assert.equal(reg[0][0], 'register');
  assert.deepEqual(plain(reg[0][1].matches), ['*://example.com/*', '*://*.example.com/*']);
  assert.deepEqual(plain(reg[0][1].js), ['content/qr-pixels.js', 'content/qr-site.js']);
  assert.equal(reg[0][1].allFrames, true);

  await b.store.sync.set({ qrSites: [] });
  b.fire('storageChanged', { qrSites: {} }, 'sync');
  await sleep(30);
  assert.equal(reg.at(-1)[0], 'unregister');
  assert.ok(sentTo.some(([id, m]) => id === 3 && m.type === X.XL_MSG.QR_SITE && m.op === 'detach'), '匹配旧名单的标签页收到 detach');
  assert.ok(!sentTo.some(([id]) => id === 4), '无关的页面不受影响');

  await b.store.sync.set({ qrSites: ['example.com'], qrMenu: false });
  b.fire('storageChanged', { qrMenu: {} }, 'sync');
  await sleep(30);
  assert.equal(current, null, '总开关关闭时不注册');
});

test('设置整理：xlQrCfg 默认开启、名单只留合法域名并去重', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(X.xlQrCfg())), { menu: true, sites: [] });
  assert.equal(X.xlQrCfg({ qrMenu: false }).menu, false);
  assert.equal(X.xlQrCfg({ qrMenu: 'no' }).menu, true, '只有 false 才算关闭');
  assert.deepEqual([...X.xlQrCfg({ qrSites: ['A.com', 'a.com', 'bad host', '*.x.com', 5, 'ok-1.example.org'] }).sites], ['a.com', 'ok-1.example.org']);
  assert.deepEqual([...X.xlQrCfg({ qrSites: 'a.com' }).sites], []);
});

test('二维码内容是不是网页地址：只认 http / https', () => {
  assert.equal(X.xlQrWebUrl(' https://a.example/x?y=1 ').href, 'https://a.example/x?y=1');
  assert.equal(X.xlQrWebUrl('HTTP://a.example').hostname, 'a.example');
  for (const t of ['javascript:alert(1)', 'ftp://a.example', 'weixin://dl/business', 'https://', 'hello', '', null, undefined]) assert.equal(X.xlQrWebUrl(t), null, String(t));
});

test('域名名单：只留合法域名（小写、去重），生成含子域名的匹配模式', () => {
  assert.deepEqual(X.xlHostList(['A.com', 'a.com', 'bad host', '*.x.com', 5, 'ok-1.example.org']), ['a.com', 'ok-1.example.org']);
  assert.deepEqual(X.xlHostList('a.com'), []);
  assert.deepEqual(X.xlHostPatterns(['example.com']), ['*://example.com/*', '*://*.example.com/*']);
  assert.deepEqual(X.xlHostPatterns(undefined), []);
});

test('扩展列表排序：英文在前，中文在后，各组按名称排序', () => {
  const names = X.sortExts([{ name: '中文' }, { name: 'beta' }, { name: 'Alpha' }, { name: '阿里' }]).map((e) => e.name);
  assert.deepEqual(names, ['Alpha', 'beta', '阿里', '中文']);
});
