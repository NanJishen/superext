// 划词翻译按钮：开启后（设置页或弹出菜单「翻译」页），框选文字时在选区旁出现一个翻译按钮，
// 点击后在选区旁显示译文，和右键菜单「快捷搜索 → 翻译」一样（译文气泡由 translate.js 显示，按需注入）。
// 关闭时不挂任何页面事件，只读一次设置。
(() => {
  if (window.__xlSelBtn) return;
  window.__xlSelBtn = true;

  const MAX = 5000; // 最多翻译的字数，和右键菜单一致
  let host = null; // 按钮所在的容器（closed shadow DOM，页面样式影响不到）
  let text = '';
  let on = false;

  function hide() {
    if (host) host.remove();
    host = null;
    text = '';
  }

  // 按钮出现在鼠标松开的位置右下方；放不下就换到上方
  function show(x, y, t) {
    hide(); // 先清掉旧按钮（会把 text 清空），再记下这次选中的文字
    text = t;
    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:absolute;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML =
      '<style>button{all:initial;box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;' +
      'background:#fff;border:1px solid rgba(0,0,0,.14);box-shadow:0 2px 10px rgba(0,0,0,.2);cursor:pointer;color:#2f5bff}' +
      'button:hover{background:#f1f4ff}button:focus-visible{outline:2px solid #2f5bff}svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}' +
      '@media(prefers-color-scheme:dark){button{background:#23272e;border-color:rgba(255,255,255,.16);color:#8fa8ff}button:hover{background:#2c313a}}</style>' +
      '<button type="button" title="翻译" aria-label="翻译选中的文字"><svg viewBox="0 0 16 16"><path d="M1.8 3.6h6.4M5 2v1.6M3 3.6c.5 2.6 2 4.5 4.3 5.4M7.2 3.6C6.6 6.2 4.7 8.4 2 9.4M8.8 14l2.5-6.2L13.8 14M9.6 12.2h3.4"/></svg></button>';
    const b = root.querySelector('button');
    b.addEventListener('mousedown', (e) => e.preventDefault()); // 不让按钮抢走焦点，否则选区会消失
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const picked = text;
      hide();
      if (picked) chrome.runtime.sendMessage({ type: XL_MSG.SELBTN, text: picked }).catch(() => {});
    });
    document.documentElement.appendChild(host);
    const left = Math.max(8, Math.min(x + 10, innerWidth - 38));
    const top = y + 14 + 30 > innerHeight ? Math.max(8, y - 44) : y + 14;
    host.style.left = Math.round(scrollX + left) + 'px';
    host.style.top = Math.round(scrollY + top) + 'px';
  }

  function check(x, y) {
    const a = document.activeElement;
    const t = String(getSelection() || '').trim();
    if (!t || t.length > MAX || !xlHasLetter(t) || (a && a.type === 'password')) return hide();
    show(x, y, t);
  }

  const onUp = (e) => {
    if (host && e.composedPath().includes(host)) return;
    const x = e.clientX;
    const y = e.clientY;
    setTimeout(() => check(x, y), 10); // 等选区稳定下来（双击选词时松开鼠标的瞬间选区才确定）
  };
  const onDown = (e) => {
    if (host && !e.composedPath().includes(host)) hide();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') hide();
  };
  const onSel = () => {
    if (host && !String(getSelection() || '').trim()) hide();
  };

  function apply(v) {
    if (v === on) return;
    on = v;
    const f = on ? addEventListener : removeEventListener;
    f('mouseup', onUp, true);
    f('mousedown', onDown, true);
    f('keydown', onKey, true);
    document[on ? 'addEventListener' : 'removeEventListener']('selectionchange', onSel);
    if (!on) hide();
  }

  try {
    chrome.storage.sync.get('selTrBtn').then((r) => apply(r.selTrBtn === true));
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && c.selTrBtn) apply(c.selTrBtn.newValue === true);
    });
  } catch (e) {}
})();
