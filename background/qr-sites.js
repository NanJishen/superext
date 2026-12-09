// 扫码服务：「右键前预览」网站（后台，由 background.js 通过 importScripts 加载）
// 按设置页登记的网站动态注册 content/qr-pixels.js + content/qr-site.js，只在这些网站注入（做法同 dark-registry.js）。
// 总开关（qrMenu）关闭或名单为空时不注册任何脚本。
const QRS_ID = 'xl-qr-sites';
const QRS_FILES = ['content/qr-pixels.js', 'content/qr-site.js'];
let qrsQueue = Promise.resolve();
const qrSitesSync = () => (qrsQueue = qrsQueue.then(qrsDo).catch(() => {})); // 串行执行，避免连续修改时互相覆盖

async function qrsDo() {
  await qrReady;
  const matches = qrCfg.menu ? xlHostPatterns(qrCfg.sites) : [];
  const cur = (await chrome.scripting.getRegisteredContentScripts({ ids: [QRS_ID] }).catch(() => []))[0];
  if (cur && cur.matches.length === matches.length && matches.every((m) => cur.matches.includes(m))) return;

  // 被移出名单的网站：让页面里已经在运行的脚本停下来
  const dropped = cur ? await chrome.tabs.query({ url: cur.matches }).catch(() => []) : [];
  if (!matches.length) {
    if (cur) await chrome.scripting.unregisterContentScripts({ ids: [QRS_ID] });
  } else if (cur) {
    await chrome.scripting.updateContentScripts([{ id: QRS_ID, matches }]);
  } else {
    await chrome.scripting.registerContentScripts([{ id: QRS_ID, js: QRS_FILES, matches, runAt: 'document_start', allFrames: true, persistAcrossSessions: true }]);
  }
  for (const tab of dropped) {
    let host = '';
    try {
      host = new URL(tab.url).hostname;
    } catch (e) {}
    if (!host || !xlHostIn(host, qrCfg.menu ? qrCfg.sites : [])) chrome.tabs.sendMessage(tab.id, { type: XL_MSG.QR_SITE, op: 'detach' }).catch(() => {});
  }

  // 动态注册只对之后打开的页面生效：给已经打开的匹配标签页补注入（脚本自带防重复）
  if (!matches.length) return;
  for (const tab of await chrome.tabs.query({ url: matches }).catch(() => [])) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: QRS_FILES }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => qrSitesSync());
chrome.runtime.onStartup.addListener(() => qrSitesSync());
