// 页面资源检测（后台）：按域名记录标签页加载过程中资源的请求结果（成功 / 失败原因和资源类型 / 被其他扩展拦截）。
// 默认关闭；在弹出菜单点「检测当前页面」后才开启。只保存域名和计数；仅「被其他扩展拦截」的请求会保存完整网址（最多 PB_MAX_BLOCKED 条）；
// 数据只放在内存和 storage.session（浏览器关闭即清空），不会上传。
const PB_KEY = 'probeOn';
const PB_MAX_HOSTS = 500;
const PB_MAX_BLOCKED = 100;
const PB_FILTER = { urls: ['http://*/*', 'https://*/*'] };

let pbOn = false;
const pbData = new Map(); // tabId -> { url, t, total, ok, more, blocked: [{ url, type }], hosts: { 域名: { ok, fail, blocked, reasons: { 'HTTP 404'|'ERR_xxx': 次数 }, types: { 资源类型: 次数 } } } }
const pbTimers = new Map();

chrome.storage.local.get(PB_KEY).then((r) => {
  pbOn = !!r[PB_KEY];
  if (pbOn) pbAttach(); // 后台脚本被唤醒重启后，检测仍开着就重新挂上监听
}).catch(() => {});

async function pbSet(on) {
  pbOn = !!on;
  await chrome.storage.local.set({ [PB_KEY]: pbOn });
  if (pbOn) pbAttach();
  else {
    pbDetach();
    for (const id of pbData.keys()) chrome.storage.session.remove('pb:' + id).catch(() => {});
    pbData.clear();
  }
}

async function pbGet(tabId) {
  const key = 'pb:' + tabId;
  const rec = pbData.get(tabId) || (await chrome.storage.session.get(key).catch(() => ({})))[key] || null;
  return { on: pbOn, rec };
}

// 后台脚本可能被浏览器休眠后重启，所以内存里没有时先从 storage.session 取回已记录的部分
async function pbLoad(tabId) {
  if (pbData.has(tabId)) return pbData.get(tabId);
  const key = 'pb:' + tabId;
  const saved = (await chrome.storage.session.get(key).catch(() => ({})))[key];
  if (!pbData.has(tabId)) pbData.set(tabId, saved || { url: '', t: Date.now(), total: 0, ok: 0, more: 0, blocked: [], hosts: {} });
  return pbData.get(tabId);
}

function pbFlush(tabId) {
  if (pbTimers.has(tabId)) return;
  pbTimers.set(
    tabId,
    setTimeout(() => {
      pbTimers.delete(tabId);
      const rec = pbData.get(tabId);
      if (rec) chrome.storage.session.set({ ['pb:' + tabId]: rec }).catch(() => {});
    }, 400)
  );
}

// kind：ok 成功 / http 状态码 >= 400 / blocked 被其他扩展拦截 / err 网络错误
async function pbEvent(d, kind, info) {
  if (!pbOn || d.tabId < 0) return;
  let host;
  try {
    host = new URL(d.url).hostname;
  } catch (e) {
    return;
  }
  const rec = await pbLoad(d.tabId);
  rec.total++;
  if (kind === 'ok') rec.ok++;
  if (kind === 'blocked') {
    rec.blocked = rec.blocked || [];
    if (rec.blocked.length < PB_MAX_BLOCKED && !rec.blocked.some((b) => b.url === d.url)) rec.blocked.push({ url: d.url, type: d.type || 'other' });
  }
  let h = rec.hosts[host];
  if (!h) {
    if (Object.keys(rec.hosts).length >= PB_MAX_HOSTS) {
      rec.more++;
      return pbFlush(d.tabId);
    }
    h = rec.hosts[host] = { ok: 0, fail: 0, blocked: 0, reasons: {}, types: {} };
  }
  if (kind === 'ok') h.ok++;
  else if (kind === 'blocked') h.blocked++;
  else {
    h.fail++;
    const reason = kind === 'http' ? 'HTTP ' + info : String(info || '').replace(/^net::/, '');
    h.reasons[reason] = (h.reasons[reason] || 0) + 1;
    const t = d.type || 'other';
    h.types[t] = (h.types[t] || 0) + 1;
  }
  pbFlush(d.tabId);
}

// 请求监听只在「检测」开启时才挂上：webRequest 监听器每个请求都会触发，常驻会让后台脚本无法休眠
const pbHandlers = {
  // 主页面开始新的导航：丢弃上一次的记录
  start: (d) => {
    if (!pbOn || d.type !== 'main_frame' || d.tabId < 0) return;
    pbData.set(d.tabId, { url: d.url, t: Date.now(), total: 0, ok: 0, more: 0, blocked: [], hosts: {} });
    chrome.storage.session.remove('pb:' + d.tabId).catch(() => {});
  },
  done: (d) => pbEvent(d, d.statusCode >= 400 ? 'http' : 'ok', d.statusCode),
  error: (d) => {
    if (d.error === 'net::ERR_ABORTED') return; // 页面主动取消的请求，不算失败
    if (d.error === 'net::ERR_BLOCKED_BY_CLIENT') return pbEvent(d, 'blocked');
    pbEvent(d, 'err', d.error);
  },
};
let pbAttached = false;

function pbAttach() {
  if (pbAttached) return;
  try {
    chrome.webRequest.onBeforeRequest.addListener(pbHandlers.start, PB_FILTER);
    chrome.webRequest.onCompleted.addListener(pbHandlers.done, PB_FILTER);
    chrome.webRequest.onErrorOccurred.addListener(pbHandlers.error, PB_FILTER);
    pbAttached = true;
  } catch (e) {}
}

function pbDetach() {
  if (!pbAttached) return;
  try {
    chrome.webRequest.onBeforeRequest.removeListener(pbHandlers.start);
    chrome.webRequest.onCompleted.removeListener(pbHandlers.done);
    chrome.webRequest.onErrorOccurred.removeListener(pbHandlers.error);
  } catch (e) {}
  pbAttached = false;
}

try {
  chrome.tabs.onRemoved.addListener((id) => {
    pbData.delete(id);
    chrome.storage.session.remove('pb:' + id).catch(() => {});
  });
} catch (e) {}
