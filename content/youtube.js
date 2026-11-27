// YouTube 字幕翻译：监听播放器里正在显示的字幕（需先开启 CC 字幕），
// 通过后台的 Mtrans 接口翻译，并把译文显示在播放器内（双语：显示在原字幕上方；仅译文：隐藏原字幕）
// 依赖 shared.js 里的 XL_ 常量和 xl 开头的函数（manifest 里第一组内容脚本已先注入）。
(() => {
  const DELAY = 1000;           // 自动字幕会逐词增长，限制为约每 1.0 秒翻译一次最新内容（越长译文改写越少，但出现越慢）
  const MAX_CACHE = 500;

  let mode = XL_YTMODE; // off / bilingual / only
  let target = '';
  const cache = new Map(); // 原文 -> 译文

  let player = null;
  let container = null;
  let observer = null;
  let overlay = null;
  let box = null;
  let styleEl = null;
  let current = '';  // 当前正在显示的字幕原文
  let timer = 0;
  let busy = false;
  let raf = 0;
  let lastPos = '';

  const hasLetter = xlHasLetter;
  const isTargetText = (s) => xlIsTargetText(s, target);
  const decode = xlDecode;

  /* ---------- 读取字幕 ---------- */
  function readCaption() {
    const parts = [];
    for (const w of container.querySelectorAll('.caption-window')) {
      const lines = w.querySelectorAll('.caption-visual-line');
      for (const el of lines.length ? lines : [w]) {
        const s = el.textContent.replace(/\s+/g, ' ').trim();
        if (s) parts.push(s);
      }
    }
    return parts.join(' ');
  }

  /* ---------- 译文显示 ---------- */
  function ensureOverlay() {
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement('style');
      styleEl.textContent = '.html5-video-player[data-xl-yt-only] .ytp-caption-window-container{opacity:0!important}';
      (document.head || document.documentElement).appendChild(styleEl);
    }
    if (!overlay) {
      overlay = document.createElement('div');
      // 文字框宽度跟随文字（最宽不超过视频的 80%，在 place() 里按视频计算），在视频画面上水平居中；
      // 框内文字居中：译文变长时向两侧均匀伸展，装不下再换行往上长
      overlay.style.cssText = 'position:absolute;z-index:70;pointer-events:none;display:none;transform:translateX(-50%);width:max-content';
      box = document.createElement('div');
      box.style.cssText =
        'box-sizing:border-box;padding:.2em .6em;border-radius:.4em;background:rgba(8,8,8,.42);color:#fff;' +
        'text-shadow:0 1px 3px rgba(0,0,0,.85);line-height:1.35;white-space:pre-wrap;word-break:break-word;text-align:center;text-wrap:balance';
      overlay.appendChild(box);
    }
    if (overlay.parentNode !== player) player.appendChild(overlay);
  }

  function show(text) {
    ensureOverlay();
    box.textContent = text;
    const seg = container.querySelector('.ytp-caption-segment');
    if (seg) {
      const cs = getComputedStyle(seg); // 字号、字体跟随原字幕（含用户在 YouTube 里设置的字幕大小）
      box.style.fontSize = cs.fontSize;
      box.style.fontFamily = cs.fontFamily;
    }
    overlay.style.display = 'block';
    if (mode === 'only') player.setAttribute('data-xl-yt-only', '');
    else player.removeAttribute('data-xl-yt-only');

    lastPos = '';
    place();
    if (!raf) raf = requestAnimationFrame(loop);
  }

  function hideAll() {
    if (overlay) overlay.style.display = 'none';
    if (player) player.removeAttribute('data-xl-yt-only');
  }

  // 水平：以视频画面为准居中（播放器可能比视频宽，比如视频两侧有黑边）；宽度跟随文字，最多占视频的 80%；
  // 垂直：跟着原字幕走（控制栏出现/隐藏、全屏时原字幕会上下移动）
  function place() {
    if (!overlay || overlay.style.display === 'none' || !player || !container) return;
    const pr = player.getBoundingClientRect();
    const video = player.querySelector('video');
    let vr = video ? video.getBoundingClientRect() : pr;
    if (vr.width < 50 || vr.height < 50) vr = pr;
    let t = Infinity, b = -Infinity;
    for (const w of container.querySelectorAll('.caption-window')) {
      const x = w.getBoundingClientRect();
      if (!x.width || !x.height) continue;
      t = Math.min(t, x.top);
      b = Math.max(b, x.bottom);
    }
    if (t === Infinity) t = b = pr.bottom - pr.height * 0.12; // 找不到原字幕窗口：放在画面下方
    const bottom = Math.round(mode === 'only' ? pr.bottom - b : pr.bottom - t + 4);
    const left = Math.round((vr.left + vr.right) / 2 - pr.left);
    const maxWidth = Math.round(vr.width * 0.8);
    const key = left + ',' + bottom + ',' + maxWidth;
    if (key === lastPos) return;
    lastPos = key;
    overlay.style.left = left + 'px';
    overlay.style.bottom = bottom + 'px';
    overlay.style.maxWidth = maxWidth + 'px';
  }

  function loop() {
    raf = 0;
    if (!overlay || overlay.style.display === 'none') return;
    place();
    raf = requestAnimationFrame(loop);
  }

  /* ---------- 翻译 ---------- */
  async function loadTarget() {
    try {
      const info = await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_INFO });
      target = (info && info.target) || '';
    } catch (e) {}
  }

  function schedule() {
    if (busy) return;
    if (!timer) timer = setTimeout(go, DELAY);
  }

  async function go() {
    timer = 0;
    if (mode === 'off' || !container) return;
    const text = current;
    if (!text) return;
    if (!target) await loadTarget();
    if (mode === 'off' || !container || text !== current) return text !== current ? schedule() : undefined;
    if (!hasLetter(text) || isTargetText(text)) return hideAll();

    busy = true;
    let out = null;
    try {
      const r = await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE, texts: [text] });
      if (r && r.ok && r.translations && typeof r.translations[0] === 'string') out = decode(r.translations[0], text);
    } catch (e) {}
    busy = false;

    if (out !== null) {
      cache.set(text, out);
      if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      if (mode !== 'off' && text === current) show(out);
    } else if (text === current) {
      hideAll(); // 翻译失败：回到显示原字幕
    }
    if (mode !== 'off' && current && current !== text) schedule(); // 翻译期间字幕又变了，补翻最新的
  }

  function onChange() {
    if (mode === 'off' || !container) return;
    current = readCaption();
    if (!current) {
      clearTimeout(timer);
      timer = 0;
      return hideAll();
    }
    const hit = cache.get(current);
    if (hit !== undefined) return show(hit);
    if (target && (!hasLetter(current) || isTargetText(current))) return hideAll();
    schedule();
  }

  /* ---------- 挂载到播放器 ---------- */
  function detach() {
    observer && observer.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = 0;
    hideAll();
    overlay && overlay.remove();
    styleEl && styleEl.remove();
    overlay = box = styleEl = null;
    player = container = null;
    current = '';
  }

  // YouTube 是单页应用，播放器和字幕容器可能被重建，所以定期检查
  function ensure() {
    if (mode === 'off') return container ? detach() : undefined;
    const p = document.querySelector('.html5-video-player');
    const c = p && p.querySelector('.ytp-caption-window-container');
    if (c === container) return;
    detach();
    if (!p || !c) return;
    player = p;
    container = c;
    observer = new MutationObserver(onChange);
    observer.observe(c, { childList: true, subtree: true, characterData: true });
    onChange();
  }

  /* ---------- 设置 ---------- */
  // YouTube 是单页应用，播放器可能被重建：靠 yt-navigate-finish 事件立即检查，每 2 秒再兜底检查一次；字幕翻译关闭时完全不轮询
  let pollTimer = 0;
  const startPoll = () => { if (!pollTimer) pollTimer = setInterval(ensure, 2000); };
  const stopPoll = () => { clearInterval(pollTimer); pollTimer = 0; };

  function loadMode(v) {
    mode = ['off', 'bilingual', 'only'].includes(v) ? v : XL_YTMODE;
    if (mode === 'off') {
      stopPoll();
      return detach();
    }
    startPoll();
    lastPos = '';
    ensure();
    onChange(); // 切换双语/仅译文时立即刷新
  }

  try {
    chrome.storage.sync.get('ytMode').then((r) => loadMode(r.ytMode));
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && c.ytMode) loadMode(c.ytMode.newValue);
      if (area === 'local' && c.mtransCfg) { // 翻译设置变了（如目标语言），旧译文作废
        target = '';
        cache.clear();
        onChange();
      }
    });
  } catch (e) {}

  window.addEventListener('yt-navigate-finish', ensure);
  startPoll();
  ensure();
})();
