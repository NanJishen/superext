// 新标签页：优先读 localStorage（同步，跳转最快）；为空时从同步存储恢复（新设备、清除数据后）
const FALLBACK = 'https://ttti.cc';
let url = '';
try { url = localStorage.getItem('url') || ''; } catch (e) {}
if (url) {
  location.replace(url);
} else {
  chrome.storage.sync.get('newtabUrl')
    .then(({ newtabUrl }) => {
      const u = typeof newtabUrl === 'string' ? newtabUrl : '';
      if (u) { try { localStorage.setItem('url', u); } catch (e) {} }
      location.replace(u || FALLBACK);
    })
    .catch(() => location.replace(FALLBACK));
}
