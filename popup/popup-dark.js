// 弹出菜单：当前网站深色样式开关
/* ---------- 深色样式：为当前网站一键开关（和设置页「深色网站」共用同一份列表） ---------- */
const dk = $('dk');
let dkHost = '';
const hostMatch = (host, d) => host === d || host.endsWith('.' + d);

async function dkInit() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const u = new URL((tab && tab.url) || '');
    if (/^https?:$/.test(u.protocol)) dkHost = u.hostname.toLowerCase();
  } catch (e) {}
  dk.disabled = !dkHost;
  if (!dkHost) return;
  const { darkSites } = await chrome.storage.sync.get('darkSites');
  dk.classList.toggle('on', Array.isArray(darkSites) && darkSites.some((d) => hostMatch(dkHost, d)));
}

dk.onclick = async () => {
  if (!dkHost) return;
  const { darkSites } = await chrome.storage.sync.get('darkSites');
  let sites = Array.isArray(darkSites) ? [...darkSites] : [];
  const removed = sites.filter((d) => hostMatch(dkHost, d));
  if (removed.length) {
    sites = sites.filter((d) => !hostMatch(dkHost, d)); // 父域名（如 bilibili.com）也一并移除，否则关不掉
  } else {
    const name = dkHost.replace(/^www\./, '');
    sites.push(name);
  }
  try {
    await chrome.storage.sync.set({ darkSites: sites });
    dk.classList.toggle('on', !removed.length);
  } catch (e) {
    note('保存失败');
  }
};
