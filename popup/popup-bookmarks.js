// 弹出菜单：浏览器书签栏
/* ---------- 书签栏 ---------- */
function favicon(url) {
  const img = document.createElement('img');
  img.src = chrome.runtime.getURL('/_favicon/') + '?pageUrl=' + encodeURIComponent(url) + '&size=32';
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  return img;
}

// newTab：在新标签页里打开（Linkding 书签用）；否则替换当前标签页（浏览器书签栏）。
// Ctrl / Cmd / 中键 = 在后台新标签页打开，并保持弹窗，方便连续打开
function openUrl(url, e, newTab = false) {
  if (e && (e.ctrlKey || e.metaKey || e.button === 1)) {
    chrome.tabs.create({ url, active: false });
    return;
  }
  if (newTab) chrome.tabs.create({ url });
  else chrome.tabs.update({ url });
  window.close();
}

function linkEl(n) {
  const d = document.createElement('div');
  d.className = 'item';
  d.tabIndex = 0;
  d.title = n.url;
  d.append(favicon(n.url));
  const s = document.createElement('span');
  s.textContent = n.title || n.url;
  d.append(s);
  d.onclick = (e) => openUrl(n.url, e);
  d.onauxclick = (e) => {
    if (e.button === 1) { e.preventDefault(); openUrl(n.url, e); }
  };
  d.onkeydown = (e) => { if (e.key === 'Enter') openUrl(n.url, e); };
  return d;
}

function folderEl(n) {
  const wrap = document.createElement('div');
  const head = document.createElement('div');
  head.className = 'item folder';
  head.tabIndex = 0;
  head.innerHTML =
    '<svg class="arrow" viewBox="0 0 16 16"><path d="M6 3.5l4.5 4.5L6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
    '<svg class="fi" viewBox="0 0 16 16"><path d="M2.5 2.5h3.2l1.5 1.5h6.3a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" fill="currentColor"/></svg>' +
    '<span></span>';
  head.querySelector('span').textContent = n.title || '未命名文件夹';
  const box = document.createElement('div');
  box.className = 'children';
  let built = false; // 子项在第一次展开时才生成，书签很多时打开弹窗更快
  const toggle = () => {
    if (!built) {
      built = true;
      (n.children || []).forEach((c) => box.append(nodeEl(c)));
    }
    head.classList.toggle('open');
    box.classList.toggle('open');
  };
  head.onclick = toggle;
  head.onkeydown = (e) => { if (e.key === 'Enter') toggle(); };
  wrap.append(head, box);
  return wrap;
}

function nodeEl(n) {
  if (n.children) return folderEl(n);
  return isLink(n) ? linkEl(n) : document.createDocumentFragment();
}

function flatten(nodes, out = []) {
  for (const n of nodes) {
    if (n.children) flatten(n.children, out);
    else if (isLink(n)) out.push(n);
  }
  return out;
}

function renderBookmarks() {
  const kw = q.value.trim().toLowerCase();
  list.innerHTML = '';
  if (!bmReady) return;
  if (!kw) {
    if (!barNodes.length) return empty('书签栏为空');
    barNodes.forEach((n) => list.append(nodeEl(n)));
    return;
  }
  const hits = flatten(barNodes).filter(
    (n) => (n.title || '').toLowerCase().includes(kw) || n.url.toLowerCase().includes(kw)
  );
  if (!hits.length) return empty('没有匹配的书签');
  hits.forEach((n) => list.append(linkEl(n)));
}

