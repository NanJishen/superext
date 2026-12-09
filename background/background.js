// 后台脚本（Service Worker）：
//   · 首次安装时打开设置页；右键菜单：框选文字时是「快捷搜索」（含「翻译」），否则是「翻译此页」
//   · 网页翻译：按需注入 content/translate.js；翻译请求由 translate-service.js 转给各翻译服务
//   · Linkding 快捷键：通过 API 保存当前页面，结果显示在图标角标上
//   · 消息路由：文件末尾的 ROUTES 表
//   · 其他模块（importScripts）：translate-service.js 翻译服务，dark-registry.js 深色网站注册，
//     proxy.js 代理分流，probe.js 页面请求检测，alarm.js 闹钟，
//     qr.js / qr-preview.js / qr-sites.js 扫码服务（本机识别二维码）
importScripts(
  '/shared/shared.js',
  '/shared/schema.js',
  '/shared/linkding.js',
  '/shared/proxy-core.js',
  '/background/proxy.js',
  '/background/probe.js',
  '/background/alarm.js',
  '/background/tr-cache.js',
  '/background/translate-service.js',
  '/background/dark-registry.js',
  '/background/qr.js',
  '/background/qr-preview.js',
  '/background/qr-sites.js'
);

const ENGINES = [
  { id: 'baidu', title: '百度', url: 'https://www.baidu.com/s?wd=' },
  { id: 'google', title: '谷歌', url: 'https://www.google.com/search?q=' },
  { id: 'bing', title: '必应', url: 'https://www.bing.com/search?q=' },
  { id: 'douban', title: '豆瓣', url: 'https://www.douban.com/search?q=' },
  { id: 'rt', title: '烂番茄', url: 'https://www.rottentomatoes.com/search?search=' },
  { id: 'neodb', title: 'NeoDB', url: 'https://neodb.social/search?q=' },
  { id: 'uindex', title: 'Uindex', url: 'https://uindex.org/search.php?c=0&search=' },
];
const PARENT = 'xl-search';
const TRANSLATE = 'xl-translate';
const TRANSLATE_SEL = 'xl-translate-sel';

// 重建全部右键菜单（先清空再建，避免重复）。预览二维码用的隐藏行（qrCreateMenus）必须最先建好
function buildMenus() {
  qrCreateMenus();
  chrome.contextMenus.create({ id: PARENT, title: '快捷搜索', contexts: ['selection'] });
  for (const e of ENGINES) {
    chrome.contextMenus.create({ id: e.id, parentId: PARENT, title: e.title, contexts: ['selection'] });
    // 「翻译」放在必应之后：和搜索引擎并列，点击后在选区旁显示译文
    if (e.id === 'bing') {
      chrome.contextMenus.create({ id: TRANSLATE_SEL, parentId: PARENT, title: '翻译', contexts: ['selection'] });
    }
  }
  chrome.contextMenus.create({
    id: TRANSLATE,
    title: '翻译此页',
    // 不含 selection / editable：框选文字时只出现「快捷搜索」，没有选中文字时才出现「翻译此页」
    contexts: ['page', 'frame', 'link', 'image', 'video', 'audio'],
  });
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
  // 菜单会在浏览器重启后保留，所以安装/更新时先清空再重建，避免重复
  chrome.contextMenus.removeAll(buildMenus);
});
// 解压加载的扩展可能在浏览器关闭期间被更新（不会触发 onInstalled）：启动时发现菜单缺了就整体重建
chrome.runtime.onStartup.addListener(() => qrCheckMenus(() => chrome.contextMenus.removeAll(buildMenus)));

// 网页翻译脚本 translate.js 不再常驻所有页面：第一次触发时才注入（脚本自带防重复注入），再发送指令。
// frameId 为空 = 注入并通知该标签页的所有框架；否则只处理指定框架。注入失败（如 chrome:// 页面）时直接忽略
async function sendTranslate(tabId, msg, frameId) {
  const target = frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] };
  try {
    // translate.js 依赖 shared.js 和 tr-markup.js；没有它们的框架（扩展刚更新/重载前就已打开的页面、about:blank 或 srcdoc 子框架等）先补注入，
    // 否则会报「xlTrCfg is not defined」。已经有的框架不能重复注入（顶层 const 会重复声明报错），所以先探测
    const probe = await chrome.scripting.executeScript({ target, func: () => [typeof xlTrCfg === 'function', typeof xlMkResolve === 'function'] });
    const lacking = (i) => probe.filter((r) => !r.result[i]).map((r) => r.frameId);
    const noShared = lacking(0);
    const noMarkup = lacking(1);
    if (noShared.length) await chrome.scripting.executeScript({ target: { tabId, frameIds: noShared }, files: ['shared/shared.js'] });
    if (noMarkup.length) await chrome.scripting.executeScript({ target: { tabId, frameIds: noMarkup }, files: ['shared/tr-markup.js'] });
    await chrome.scripting.executeScript({ target, files: ['content/translate.js'] });
  } catch (e) {
    return;
  }
  chrome.tabs.sendMessage(tabId, msg, frameId === undefined ? {} : { frameId }).catch(() => {});
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === TRANSLATE_SEL) {
    // 发给选中文字所在的框架，由它在选区旁显示译文
    if (tab && info.selectionText) {
      sendTranslate(tab.id, { type: XL_MSG.TRANSLATE_SELECTION, text: info.selectionText }, info.frameId || 0);
    }
    return;
  }
  if (info.menuItemId === TRANSLATE) {
    if (tab) sendTranslate(tab.id, { type: XL_MSG.TRANSLATE_TOGGLE });
    return;
  }
  const engine = ENGINES.find((e) => e.id === info.menuItemId);
  const text = (info.selectionText || '').trim();
  if (!engine || !text) return;
  chrome.tabs.create({
    url: engine.url + encodeURIComponent(text),
    index: tab ? tab.index + 1 : undefined, // 紧挨当前标签页打开
    openerTabId: tab ? tab.id : undefined,
  });
});

/* ---------- Linkding 快捷键：通过 API 直接保存当前页面 ---------- */
// 结果显示在工具栏图标的角标上：✓ 已保存，= 之前已收藏过（不重复保存），! 失败（鼠标悬停图标可看原因）
function flash(tabId, text, color, tip) {
  const base = (chrome.runtime.getManifest().action || {}).default_title || '';
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  if (tip) chrome.action.setTitle({ tabId, title: tip }).catch(() => {});
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    if (tip) chrome.action.setTitle({ tabId, title: base }).catch(() => {});
  }, 3000);
}

async function saveToLinkding(tab) {
  if (!tab) return;
  const cfg = await ldConfig();
  if (!cfg.ready) return chrome.runtime.openOptionsPage(); // 还没填 API 令牌：去设置页
  // 页面地址和标题由顶层框架提供（在 iframe 里按键时也能保存整个标签页）
  const r = await chrome.tabs.sendMessage(tab.id, { type: XL_MSG.URL }, { frameId: 0 }).catch(() => null);
  const url = r && r.url;
  if (!url || !/^https?:/i.test(url)) return flash(tab.id, '!', '#d93025', '当前页面无法保存到 Linkding');
  try {
    const chk = await ldCheck(cfg, url);
    if (chk && chk.bookmark) return flash(tab.id, '=', '#f9ab00', '这个页面已经在 Linkding 里了');
    await ldSave(cfg, { url, title: (r.title || '').trim(), unread: cfg.unread });
    flash(tab.id, '✓', '#188038', '已保存到 Linkding');
  } catch (e) {
    flash(tab.id, '!', '#d93025', '保存到 Linkding 失败：' + e.message);
  }
}

// 消息是否来自扩展自己的页面（弹出菜单、设置页）；网页里注入的脚本不行
const fromOwnPage = (sender) => (sender.url || '').startsWith(chrome.runtime.getURL(''));

// 消息路由：类型 → { own: 只接受扩展自己的页面, run(msg, sender): 返回 Promise 则作为异步响应, fail(e): 失败时的响应 }
const ROUTES = {
  [XL_MSG.LINKDING]: { run: (m, s) => void saveToLinkding(s.tab).catch(() => {}) },
  // 右键前页面报告是否有框选文字、右键点的是不是图片：有选区时隐藏「翻译此页」；
  // 点在图片上且开着「复制二维码内容」时也隐藏（图片上改为二维码菜单）。
  // 否则同时有两个顶层菜单项时（选区含链接：selection + link；图片：翻译此页 + 复制二维码内容），Chrome 会折叠成「极限扩展」子菜单
  [XL_MSG.CTX]: {
    run: async (m) => {
      if (m.img === true && !m.sel) await qrReady; // 要用二维码总开关的最新值（后台刚被唤醒时可能还没读完）
      const hide = !!m.sel || (m.img === true && qrCfg.menu);
      await Promise.resolve(chrome.contextMenus.update(TRANSLATE, { visible: !hide })).catch(() => {});
    },
  },
  // 快捷键由 content.js 在有焦点的框架里检测；这里按需注入 translate.js 并广播给所有框架，由鼠标所在的框架来翻译段落
  [XL_MSG.HOTKEY]: { run: (m, s) => void (s.tab && sendTranslate(s.tab.id, { type: XL_MSG.TRANSLATE_PARA })) },

  // 划词翻译按钮：由选中文字所在的框架显示译文气泡（和右键菜单「翻译」一样）
  [XL_MSG.SELBTN]: {
    run: (m, s) => {
      const text = typeof m.text === 'string' ? m.text.trim().slice(0, 5000) : '';
      if (text && s.tab) void sendTranslate(s.tab.id, { type: XL_MSG.TRANSLATE_SELECTION, text }, s.frameId || 0);
    },
  },

  // 弹出菜单仪表盘里的「翻译」按钮（翻译 / 恢复当前页）
  [XL_MSG.TRANSLATE_TAB]: { own: true, run: (m) => void (Number.isInteger(m.tabId) && sendTranslate(m.tabId, { type: XL_MSG.TRANSLATE_TOGGLE })) },

  [XL_MSG.TRANSLATE_INFO]: { run: () => xlLoadTranslateCfg().then((c) => ({ target: c.target })), fail: () => ({ target: '' }) },
  [XL_MSG.TRANSLATE]: { run: (m) => translate(m.texts, m.scope, { markup: m.markup === true }).then((r) => ({ ok: true, ...r })) },
  // 页面符合自动翻译的条件（content.js 判断）：注入翻译脚本并开始翻译。translate.js 自己保证已翻译 / 正在翻译时不重复开始
  [XL_MSG.TRANSLATE_AUTO]: { run: (m, s) => void (s.tab && sendTranslate(s.tab.id, { type: XL_MSG.TRANSLATE_START })) },
  [XL_MSG.CACHE_CLEAR]: { own: true, run: () => trCache.clear().then(() => ({ ok: true })), fail: (e) => ({ ok: false, error: e.message }) },
  [XL_MSG.TRANSLATE_TEST]: {
    own: true,
    run: (m) => runTest(xlTranslateCfg(m.cfg), m.service, m.ai).then((lines) => ({ ok: true, lines })),
    fail: (e) => ({ ok: false, lines: ['✗ ' + e.message] }),
  },

  [XL_MSG.PROXY_APPLY]: { own: true, run: () => pxApply(), fail: (e) => ({ ok: false, errors: [e.message] }) },
  [XL_MSG.PROXY_UPDATE]: {
    own: true,
    run: () => pxUpdateGeo().then(async (lines) => ({ lines, apply: await pxApply() })),
    fail: (e) => ({ lines: ['✗ ' + e.message] }),
  },
  [XL_MSG.PROBE_SET]: { own: true, run: (m) => pbSet(m.on).then(() => ({ ok: true })) },
  [XL_MSG.PROBE_GET]: { own: true, run: (m) => pbGet(m.tabId) },

  [XL_MSG.ALARM_ADD]: { own: true, run: (m) => alMessage(m) },
  [XL_MSG.ALARM_DEL]: { own: true, run: (m) => alMessage(m) },
  [XL_MSG.ALARM_SNOOZE]: { own: true, run: (m) => alMessage(m) },
  [XL_MSG.ALARM_EDIT]: { own: true, run: (m) => alMessage(m) },
  [XL_MSG.ALARM_SWITCH]: { own: true, run: (m) => alMessage(m) },

  // 扫码服务（qr.js）：弹出菜单识别当前页；网页脚本（只在登记的网站上有）请求识别 / 登记右键预览
  [XL_MSG.QR_SCAN_TAB]: { own: true, run: (m) => qrScanTab(m.tabId).then((values) => ({ ok: true, values })), fail: (e) => ({ ok: false, error: e.message }) },
  [XL_MSG.QR_DECODE]: { run: (m, s) => qrSiteDecode(m, s), fail: () => null },
  [XL_MSG.QR_LABEL]: { run: (m, s) => qrpPublish(s, m.src, m.values).then(() => null), fail: () => null },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !Object.hasOwn(ROUTES, msg.type)) return;
  const route = ROUTES[msg.type];
  if (route.own && !fromOwnPage(sender)) return;
  let job;
  try {
    job = route.run(msg, sender);
  } catch (e) {
    job = Promise.reject(e);
  }
  if (!job || typeof job.then !== 'function') return; // 不需要响应
  job.then(sendResponse, (e) => sendResponse(route.fail ? route.fail(e) : { ok: false, error: e.message }));
  return true; // 异步响应
});
