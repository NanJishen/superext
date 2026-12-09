// 扫码服务：右键菜单里的「二维码内容」预览（后台，由 background.js 通过 importScripts 加载）
// Chrome 在派发页面的 contextmenu 事件之前就画好了原生右键菜单，所以只能在安装时预留几行隐藏的菜单项，
// 网页脚本（content/qr-site.js）在鼠标移到图片上时提前识别，再把结果「登记」到某一行上：
// 这一行只在「这个页面 + 这张图片」同时匹配时才显示（documentUrlPatterns + targetUrlPatterns）。
// 只对设置页登记的网站生效；切换标签页 / 窗口失焦 / 页面刷新 / 设置变化都会清空登记。

const QRP_SLOTS = Array.from({ length: 8 }, (_, index) => 'xl-qr-preview-' + index);
// 一个永远匹配不上的网址，让隐藏的行不会出现在任何菜单里
const QRP_HIDDEN = { visible: false, title: '二维码内容', targetUrlPatterns: ['https://invalid.invalid/'], documentUrlPatterns: ['https://invalid.invalid/'] };
const qrpEntries = new Map(); // JSON([页面, 图片]) → { id, text, href, tabId }
let qrpChain = Promise.resolve();

const qrpIsRow = (id) => QRP_SLOTS.includes(id);

// 所有登记 / 撤销排成一队，避免同时修改同一行
function qrpChange(operation) {
  const next = qrpChain.then(operation);
  qrpChain = next.catch(() => {});
  return next;
}

function qrpCreateRows() {
  for (const id of QRP_SLOTS) chrome.contextMenus.create({ id, contexts: ['image'], ...QRP_HIDDEN });
}

// 把网址整理成「只匹配它自己」的匹配模式；带通配符 / 账号密码 / 过长的不接受
function qrpExact(value, allowData = false) {
  const url = new URL(value);
  if (!(allowData && url.protocol === 'data:') && !['http:', 'https:'].includes(url.protocol)) return;
  if (url.username || url.password || url.href.includes('*') || url.href.length > 131072) return;
  // 匹配模式不区分 #片段：data 地址带片段时放弃，免得放宽成别的图片
  if (allowData && url.hash) return;
  url.hash = '';
  return url.href;
}

function qrpContent(values) {
  return { text: values.join('  ·  '), href: values.length === 1 ? xlQrWebUrl(values[0])?.href : undefined };
}

// 点了预览行：优先用登记表里的结果；后台睡着又醒来登记表丢了，就向页面要回已识别的结果
async function qrpClicked(info, tabId) {
  let key;
  try {
    key = JSON.stringify([qrpExact(info.frameUrl || info.pageUrl), qrpExact(info.srcUrl, true)]);
  } catch (e) {}
  const entry = key && qrpEntries.get(key);
  if (entry && entry.id === info.menuItemId && entry.tabId === tabId) return entry;
  const values = await chrome.tabs.sendMessage(tabId, { type: XL_MSG.QR_SITE, op: 'cached-values', src: info.srcUrl }, { frameId: info.frameId ?? 0 }).catch(() => null);
  if (values?.length) return qrpContent(values);
}

// 网页脚本识别完一张图：登记（values 非空）或撤销（values 为空）
function qrpPublish(sender, src, values) {
  return qrpChange(async () => {
    await qrReady;
    if (!sender.tab || !qrSiteOn(sender.url)) return;
    let page, image;
    try {
      page = qrpExact(sender.url);
      image = qrpExact(src, true);
    } catch (e) {
      return;
    }
    if (!page || !image) return;
    if (values !== undefined && !Array.isArray(values)) return;
    if (values) values = values.filter((v) => typeof v === 'string' && v).slice(0, 32);
    const key = JSON.stringify([page, image]);
    const previous = qrpEntries.get(key);
    if (!values?.length) {
      if (previous && previous.tabId === sender.tab.id) {
        await qrMenuUpdate(previous.id, QRP_HIDDEN);
        qrpEntries.delete(key);
      }
      return;
    }
    // 只给「当前窗口的当前标签页」登记：原生菜单是全局的，别的标签页的结果不该显示出来
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id !== sender.tab.id) return;
    const { text, href } = qrpContent(values);
    const title = text.replace(/[\r\n\t]+/g, ' ');
    if (previous?.text === text && previous.href === href && previous.tabId === active.id) return;
    let id = previous?.id || QRP_SLOTS.find((slot) => ![...qrpEntries.values()].some((entry) => entry.id === slot));
    if (!id) {
      // 8 行都用完了：回收最早登记的那一行
      const [oldKey, oldest] = qrpEntries.entries().next().value;
      id = oldest.id;
      qrpEntries.delete(oldKey);
    }
    await qrMenuUpdate(id, { title, visible: true, documentUrlPatterns: [page], targetUrlPatterns: [image] });
    qrpEntries.set(key, { id, text, href, tabId: active.id });
  });
}

// 全部撤销（Chrome 在后台重启后可能还留着原生菜单项，所以启动时也要清一遍）
function qrpForgetAll() {
  return qrpChange(async () => {
    await Promise.all(QRP_SLOTS.map((id) => qrMenuUpdate(id, QRP_HIDDEN).catch(() => {})));
    qrpEntries.clear();
  });
}
qrpForgetAll();
chrome.tabs.onActivated.addListener(qrpForgetAll);
chrome.windows.onFocusChanged.addListener(qrpForgetAll);
chrome.tabs.onRemoved.addListener((tabId) => {
  if ([...qrpEntries.values()].some((entry) => entry.tabId === tabId)) qrpForgetAll();
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && [...qrpEntries.values()].some((entry) => entry.tabId === tabId)) qrpForgetAll();
});
