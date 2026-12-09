// 扫码服务（后台，由 background.js 通过 importScripts 加载）：在本机识别二维码，不联网、不上传图片。
//   · 识别在离屏文档里完成（offscreen/qr.js + vendor/ 下的 ZXing WASM）：Service Worker 里没有 Image / canvas / 剪贴板
//   · 入口一：图片右键菜单「复制二维码内容」（本文件）
//   · 入口二：弹出菜单仪表盘的「扫码」按钮：识别当前标签页可见区域（XL_MSG.QR_SCAN_TAB）
//   · 入口三：设置页登记的网站上，鼠标移到图片时提前识别，把内容直接显示在右键菜单里（qr-preview.js、qr-sites.js）
// 设置（storage.sync）：qrMenu 总开关（默认开启）、qrSites 预览网站列表；读取后缓存在 qrCfg 里。

const QR_COPY = 'xl-qr-copy';
const QR_OFFSCREEN_URL = 'offscreen/qr.html';

let qrCfg = xlQrCfg();
// 设置读取完成前先不要依赖 qrCfg：需要准确值的地方先 await qrReady
let qrReady = qrLoad();

function qrLoad() {
  return chrome.storage.sync
    .get(['qrMenu', 'qrSites'])
    .then((r) => void (qrCfg = xlQrCfg(r)))
    .catch(() => {});
}

// 页面（网址）所在网站是否在预览名单里
function qrSiteOn(url) {
  try {
    return qrCfg.menu && xlHostIn(new URL(url).hostname, qrCfg.sites);
  } catch (e) {
    return false;
  }
}

// contextMenus.update 的回调写法：旧版 Chrome 没有 Promise 版本；出错（菜单不存在等）时 reject
function qrMenuUpdate(id, props) {
  return new Promise((resolve, reject) =>
    chrome.contextMenus.update(id, props, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    })
  );
}

/* ---------- 右键菜单 ---------- */
// 由 background.js 在重建菜单时调用（安装 / 更新 / 菜单丢失）。预览用的行必须最先建好：
// Chrome 在派发页面的 contextmenu 事件之前就画好了原生菜单，之后才改菜单标题来不及
function qrCreateMenus() {
  qrpCreateRows();
  chrome.contextMenus.create({ id: QR_COPY, title: '复制二维码内容', contexts: ['image'] });
  qrReady.then(qrApplyMenu);
}

// 总开关：关闭时隐藏「复制二维码内容」（预览行本来就只在登记的网站上、识别到二维码时才显示）
function qrApplyMenu() {
  return qrMenuUpdate(QR_COPY, { visible: qrCfg.menu }).catch(() => {});
}

// 浏览器启动时：菜单可能因为扩展在关闭期间被更新而丢失（解压加载的扩展），丢了就整体重建（rebuild 由 background.js 提供）
function qrCheckMenus(rebuild) {
  chrome.contextMenus.update(QR_COPY, { title: '复制二维码内容' }, () => {
    if (chrome.runtime.lastError) rebuild();
    else qrReady.then(qrApplyMenu);
  });
}

/* ---------- 离屏文档 ---------- */
let qrCreating = null;
async function qrOffscreen(message) {
  const url = chrome.runtime.getURL(QR_OFFSCREEN_URL);
  // 不用 runtime.getContexts（Chrome 116+）：本扩展支持 Chrome 114
  const open = (await self.clients.matchAll()).some((c) => c.url === url);
  if (!open) {
    qrCreating ??= chrome.offscreen
      .createDocument({ url: QR_OFFSCREEN_URL, reasons: ['BLOBS', 'CLIPBOARD'], justification: '在本机识别所选图片里的二维码，按用户选择复制结果' })
      .finally(() => (qrCreating = null));
    await qrCreating;
  }
  const r = await chrome.runtime.sendMessage({ type: XL_MSG.QR_OFFSCREEN, ...message });
  if (!r || !r.ok) throw new Error((r && r.message) || '图片处理失败，请重试。');
  return r.values;
}

const qrDecode = (source, crop) => qrOffscreen({ op: 'decode', source, crop });
const qrCopy = (text) => qrOffscreen({ op: 'copy', text });
// 识别用的图片只接受 data 地址（页面脚本、截图都是这种）：不让离屏文档去加载任意网址
const qrIsSource = (s) => typeof s === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(s);

/* ---------- 入口二：识别标签页当前可见区域（弹出菜单「扫码」按钮） ---------- */
async function qrScanTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab || !/^https?:/i.test(tab.url || '')) throw new Error('当前页面不是普通网页，无法识别');
  if (!tab.active) throw new Error('请先切换到要识别的标签页');
  const source = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  return qrDecode(source);
}

/* ---------- 入口三的后半：网页脚本（qr-site.js）请求识别 ---------- */
async function qrSiteDecode(msg, sender) {
  await qrReady;
  if (!sender.tab || !qrSiteOn(sender.url) || !qrIsSource(msg.source)) return null;
  return qrDecode(msg.source);
}

/* ---------- 在页面上显示一条提示（几秒后消失）；注入不了的页面改用图标的悬停提示 ---------- */
async function qrShow(tabId, message) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [message],
      func: (text) => {
        const host = document.createElement('div');
        host.style.cssText = 'all:initial!important;position:fixed!important;top:18px!important;left:50%!important;transform:translateX(-50%)!important;z-index:2147483647!important;pointer-events:none!important';
        const label = document.createElement('div');
        label.style.cssText = 'max-width:min(80vw,560px);padding:10px 16px;border-radius:8px;background:#202124;color:#fff;font:15px/1.5 system-ui,sans-serif;box-shadow:0 2px 12px #0004;word-break:break-all;white-space:pre-wrap';
        label.setAttribute('role', 'status');
        label.textContent = '二维码 · ' + text;
        host.attachShadow({ mode: 'closed' }).append(label);
        document.documentElement.append(host);
        setTimeout(() => host.remove(), 4200);
      },
    });
  } catch (e) {
    await chrome.action.setTitle({ tabId, title: '二维码 · ' + message }).catch(() => {});
  }
}

/* ---------- 入口一：右键点击图片 ---------- */
// 在被点击的框架里运行（序列化后注入，必须自包含）：找到那张图并取像素
function qrReadImage(src, geometryOnly) {
  const matches = [...document.images].filter((img) => img.currentSrc === src || img.src === src);
  const image = matches.find((img) => img.matches(':hover')) || matches.find((img) => img.getClientRects().length);
  return globalThis.xlQrImagePixels(image, geometryOnly);
}

async function qrHandleImage(info, tab) {
  if (qrpIsRow(info.menuItemId)) {
    // 预览行：是网址就在新标签页打开，否则把内容显示出来
    const preview = await qrpClicked(info, tab.id);
    if (!preview) return qrShow(tab.id, '预览已刷新，请重新右键图片。');
    if (preview.href) return chrome.tabs.create({ url: preview.href, windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id });
    return qrShow(tab.id, preview.text);
  }

  const target = { tabId: tab.id, frameIds: [info.frameId ?? 0] };
  const [injected] = await chrome.scripting.executeScript({ target, files: ['content/qr-pixels.js'] });
  const [first] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [injected.documentId] }, func: qrReadImage, args: [info.srcUrl, false] });
  if (!first?.result) throw new Error('无法读取这张图片，请让二维码完整显示后重试。');
  let { source, crop } = first.result;
  if (crop) {
    // 跨域图片读不到像素：截下当前可见区域，再按图片的位置裁出来。截图前后图片位置必须一致，否则裁到的是别处
    const isActive = async () => (await chrome.tabs.query({ active: true, windowId: tab.windowId }))[0]?.id === tab.id;
    if (!(await isActive())) throw new Error('请回到原标签页重试。');
    source = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const [after] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [first.documentId] }, func: qrReadImage, args: [info.srcUrl, true] });
    if (!(await isActive()) || JSON.stringify(after?.result?.crop) !== JSON.stringify(crop)) {
      throw new Error('页面位置已变化，请重新右键点击二维码。');
    }
  }

  const values = await qrDecode(source, crop);
  if (!values.length) return qrShow(tab.id, '这张图片里没有识别到二维码。');
  await qrCopy(values.join('\n'));
  return qrShow(tab.id, values.length === 1 ? '已复制二维码内容' : '已分行复制 ' + values.length + ' 项内容');
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id || (!qrpIsRow(info.menuItemId) && info.menuItemId !== QR_COPY)) return;
  qrHandleImage(info, tab).catch((error) => {
    const detail = /[\u3400-\u9fff]/.test(error.message) ? error.message : '无法读取此图片。可点扩展图标，在仪表盘里用「扫码」识别当前页面。';
    return qrShow(tab.id, detail);
  });
});

/* ---------- 设置变化：开关、网站列表 ---------- */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !(changes.qrMenu || changes.qrSites)) return;
  qrReady = qrLoad();
  qrReady.then(() => {
    qrApplyMenu();
    qrpForgetAll();
    qrSitesSync();
  });
});
