// 深色网站（后台，由 background.js 通过 importScripts 加载）
/* ---------- 深色网站：按列表动态注册 dark.js，只在这些网站注入（不再所有页面都加载） ---------- */
const DK_ID = 'xl-dark';
const dkPatterns = (list) => {
  const out = [];
  for (const d of Array.isArray(list) ? list : []) {
    if (typeof d === 'string' && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(d)) out.push(`*://${d}/*`, `*://*.${d}/*`);
  }
  return out;
};
let dkQueue = Promise.resolve();
const dkSync = () => (dkQueue = dkQueue.then(dkDo).catch(() => {})); // 串行执行，避免连续修改时互相覆盖

async function dkDo() {
  const { darkSites } = await chrome.storage.sync.get('darkSites');
  const matches = dkPatterns(darkSites);
  const cur = (await chrome.scripting.getRegisteredContentScripts({ ids: [DK_ID] }).catch(() => []))[0];
  if (!matches.length) {
    if (cur) await chrome.scripting.unregisterContentScripts({ ids: [DK_ID] });
    return;
  }
  if (cur && cur.matches.length === matches.length && matches.every((m) => cur.matches.includes(m))) return;
  if (cur) await chrome.scripting.updateContentScripts([{ id: DK_ID, matches }]);
  else {
    await chrome.scripting.registerContentScripts([
      { id: DK_ID, js: ['content/dark.js'], matches, runAt: 'document_start', allFrames: false, persistAcrossSessions: true },
    ]);
  }
  // 动态注册只对之后打开的页面生效：给已经打开的匹配标签页补注入（dark.js 自带防重复）
  const tabs = await chrome.tabs.query({ url: matches }).catch(() => []);
  for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content/dark.js'] }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => dkSync());
chrome.runtime.onStartup.addListener(() => dkSync());
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'sync' && c.darkSites) dkSync();
});
