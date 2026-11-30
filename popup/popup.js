// 弹出菜单：标签切换、搜索框事件和启动流程（最后加载，此时所有函数都已定义）
/* ---------- 标签切换与书签搜索（搜索框只在书签页显示） ---------- */
function render() {
  chips.hidden = !(mode === 'bm' && LD.on && !sheetOpen);
  if (mode === 'tr' || mode === 'px' || mode === 'al') return (list.innerHTML = ''); // 翻译页、代理页、闹钟页是独立的面板，不用列表
  if (mode === 'ext') return renderExts();
  if (LD.on) return renderLinkding();
  if (!LD.loaded) return (list.innerHTML = '');
  renderBookmarks();
}

function updatePlaceholder() {
  q.placeholder = LD.on ? (LD.filter === 'tags' ? '搜索标签' : '搜索 Linkding（支持 #标签）') : '搜索书签栏';
}

function setMode(m) {
  if (sheetOpen) closeSheet();
  mode = m;
  localStorage.setItem('mode', m);
  tabBtns.forEach((b) => b.classList.toggle('on', b.dataset.m === m));
  // 翻译页、代理页、闹钟页：只显示各自的面板，隐藏列表；搜索框只在书签页显示
  $('tr').hidden = m !== 'tr';
  $('px').hidden = m !== 'px';
  $('al').hidden = m !== 'al';
  list.hidden = m === 'tr' || m === 'px' || m === 'al';
  q.hidden = m !== 'bm';
  updatePlaceholder();
  q.value = '';
  render();
  if (m === 'bm') q.focus();
  document.dispatchEvent(new CustomEvent('popup:mode', { detail: m })); // 通知各标签页脚本（如翻译页、代理页）
}
tabBtns.forEach((b) => (b.onclick = () => setMode(b.dataset.m)));

// 设置：打开选项页（已打开则切换过去）
$('setbtn').onclick = () => {
  chrome.runtime.openOptionsPage();
  window.close();
};

q.addEventListener('input', () => {
  // Linkding 搜索要请求服务器，停顿 250ms 后再发
  if (mode === 'bm' && LD.on && LD.filter !== 'tags') {
    clearTimeout(LD.timer);
    LD.timer = setTimeout(render, 250);
  } else {
    render();
  }
});
q.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!q.value) return;
    e.preventDefault(); // 有内容时 Esc 先清空搜索词；已空时交给浏览器关闭弹窗
    q.value = '';
    return render();
  }
  if (e.key !== 'Enter') return;
  const first = list.querySelector('.item:not(.folder)');
  if (first) first.click();
});

/* ---------- 侧边栏：panel.html 用 iframe 加载本页（?panel=1）；弹窗里的按钮可以把界面打开到侧边栏 ---------- */
const inPanel = new URLSearchParams(location.search).has('panel');
document.documentElement.classList.toggle('panel', inPanel);
if (inPanel || !chrome.sidePanel) $('side').hidden = true;
else {
  $('side').onclick = async () => {
    try {
      const w = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: w.id });
      window.close();
    } catch (e) {
      note('无法打开侧边栏：' + e.message);
    }
  };
}

/* ---------- 启动 ---------- */
chrome.bookmarks.getTree((tree) => {
  const roots = (tree[0] && tree[0].children) || [];
  const bar = roots.find((r) => r.id === '1') || roots[0];
  barNodes = (bar && bar.children) || [];
  bmReady = true;
  if (mode === 'bm') render();
});

// 排除扩展自身和主题/应用，避免误把自己停用
// 同时排除设置页里勾选为「隐藏」的扩展
Promise.all([chrome.management.getAll(), chrome.storage.sync.get('hiddenExts')]).then(([all, { hiddenExts }]) => {
  const hide = new Set(Array.isArray(hiddenExts) ? hiddenExts : []);
  exts = sortExts(all.filter((e) => e.type === 'extension' && e.id !== chrome.runtime.id && !hide.has(e.id)));
  extReady = true;
  if (mode === 'ext') render();
});

setMode(mode);

ldConfig()
  .then((cfg) => {
    LD.cfg = cfg;
    LD.on = cfg.ready;
    LD.loaded = true;
    tabBtns[0].title = LD.on ? '书签（Linkding）' : '书签栏';
    updatePlaceholder();
    if (mode === 'bm') render();
  })
  .catch(() => {
    LD.loaded = true;
    if (mode === 'bm') render();
  });

dkInit();
