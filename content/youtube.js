// YouTube 字幕翻译（需先开启 CC 字幕），把译文显示在播放器内（双语：显示在原字幕上方；仅译文：隐藏原字幕）。两种方式：
//   1. 整条字幕轨（优先）：youtube-main.js 捕获播放器自己加载的字幕轨，这里提前批量翻译播放位置之后的内容，
//      再按视频的 currentTime 显示。显示只取决于播放进度，所以倍速、拖动进度条都不影响，也不会漏翻、滞后。
//   2. 读屏幕上的字幕（兜底）：没捕获到字幕轨、或当前位置还没翻译好时，监听播放器正在显示的字幕，每秒左右翻译一次最新内容。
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
  let ytStyle = xlYtStyle(); // 字幕样式（设置页「字幕样式」）
  let scale = 0;             // 播放器宽度 / 1000：字幕大小按它等比例缩放
  let sizeObs = null;

  // 整条字幕轨：{ key, cues: [{ s, e, t }]（毫秒）, trans: [译文 | '' 无需翻译 | null 还没翻], fails: [失败次数] }
  const LOOK_AHEAD = 10 * 60 * 1000; // 提前翻译到播放位置之后 10 分钟
  const LOOK_BACK = 30 * 1000;       // 以及之前 30 秒（往回拖一点点时不用重翻）
  const BATCH_ITEMS = 30;
  const BATCH_CHARS = 2500;
  const MAX_FAILS = 3;
  let track = null;
  let source = 'live'; // 当前显示来自 track（字幕轨）还是 live（屏幕上的字幕）
  let shown = null;    // 字幕轨方式下当前显示的文字
  let pumping = false;
  let pumpAt = 0;
  let tickRaf = 0;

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
  // 样式：「仅译文」时隐藏原字幕；原字幕按设置页的「原文文字」样式显示（颜色、大小、粗细、背景）。
  // 大小乘以 --xl-s（播放器宽度 / 1000），所以播放器放大或全屏时字幕等比例放大
  const styleCss = () =>
    '.html5-video-player[data-xl-yt-only] .ytp-caption-window-container{opacity:0!important}' +
    `.html5-video-player .ytp-caption-segment{font-size:calc(${ytStyle.os}px*var(--xl-s,1))!important;color:${ytStyle.oc}!important;` +
    `font-weight:${ytStyle.ow}!important;background-color:${xlYtBg(ytStyle)}!important}`;

  function ensureStyle() {
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement('style');
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = styleCss();
  }

  function updScale() {
    if (!player) return;
    const w = player.getBoundingClientRect().width;
    const s = Math.round(Math.max(0.3, w / 1000) * 1000) / 1000;
    if (s === scale) return;
    scale = s;
    player.style.setProperty('--xl-s', String(s));
  }

  // 译文框按「译文文字」和「背景」样式显示
  function styleBox() {
    if (!box) return;
    box.style.fontSize = `calc(${ytStyle.ts}px*var(--xl-s,1))`;
    box.style.color = ytStyle.tc;
    box.style.fontWeight = String(ytStyle.tw);
    box.style.background = xlYtBg(ytStyle);
  }

  function ensureOverlay() {
    ensureStyle();
    if (!overlay) {
      overlay = document.createElement('div');
      // 文字框宽度跟随文字（最宽不超过视频的 80%，在 place() 里按视频计算），在视频画面上水平居中；
      // 框内文字居中：译文变长时向两侧均匀伸展，装不下再换行往上长
      overlay.style.cssText = 'position:absolute;z-index:70;pointer-events:none;display:none;transform:translateX(-50%);width:max-content';
      box = document.createElement('div');
      box.style.cssText =
        'box-sizing:border-box;padding:.2em .6em;border-radius:.4em;' +
        'text-shadow:0 1px 3px rgba(0,0,0,.85);line-height:1.35;white-space:pre-wrap;word-break:break-word;text-align:center;text-wrap:balance';
      overlay.appendChild(box);
    }
    if (overlay.parentNode !== player) player.appendChild(overlay);
    updScale();
    styleBox();
  }

  // 设置页改了字幕样式：立即应用
  function applyStyle() {
    if (styleEl) styleEl.textContent = styleCss();
    styleBox();
    lastPos = '';
    place();
  }

  function show(text) {
    ensureOverlay();
    box.textContent = text;
    const seg = container.querySelector('.ytp-caption-segment');
    if (seg) box.style.fontFamily = getComputedStyle(seg).fontFamily; // 字体跟随原字幕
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
    updScale();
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

  /* ---------- 整条字幕轨 ---------- */
  // 把 HTML 实体（&#39; &amp; 等）还原成文字；没有实体时直接返回，避免每条都创建元素
  let decEl = null;
  const unent = (t) => {
    if (!/&(#\d+|#x[\da-f]+|[a-z]+);/i.test(t)) return t;
    decEl ||= document.createElement('textarea');
    decEl.innerHTML = t;
    return decEl.value;
  };

  // 解析字幕：json3（{ events: [{ tStartMs, dDurationMs, segs: [{ utf8 }] }] }），或 XML（srv3 的 <p t d>、srv1 的 <text start dur>）
  function parseCaptions(raw) {
    const cues = [];
    const add = (s, e, t) => {
      t = unent(t).replace(/\s+/g, ' ').trim();
      if (t) cues.push({ s, e, t });
    };
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch (e) {}
    if (json && Array.isArray(json.events)) {
      for (const ev of json.events) {
        if (!ev || !Array.isArray(ev.segs)) continue;
        const s = +ev.tStartMs || 0;
        add(s, s + (+ev.dDurationMs || 0), ev.segs.map((x) => (x && x.utf8) || '').join(''));
      }
    } else if (!json && raw.includes('<')) {
      const doc = new DOMParser().parseFromString(raw, 'text/xml');
      for (const el of doc.querySelectorAll('p[t], text[start]')) {
        const sec = el.tagName === 'text';
        const s = Math.round(sec ? parseFloat(el.getAttribute('start')) * 1000 : +el.getAttribute('t'));
        const d = Math.round(sec ? parseFloat(el.getAttribute('dur')) * 1000 : +el.getAttribute('d'));
        add(s || 0, (s || 0) + (d || 0), el.textContent);
      }
    }
    cues.sort((a, b) => a.s - b.s);
    // 没有时长的字幕，到下一句开始为止（最长 5 秒）
    cues.forEach((c, i) => {
      if (c.e <= c.s) c.e = Math.min(c.s + 5000, i + 1 < cues.length ? cues[i + 1].s : Infinity);
    });
    return cues;
  }

  // 收到 youtube-main.js 捕获的字幕请求
  function onCapture(url, text) {
    let u;
    try {
      u = new URL(url, location.href);
    } catch (e) {
      return;
    }
    if (u.searchParams.get('tlang')) return; // YouTube 自带的「自动翻译」轨道：要翻译的是原文轨道
    const v = u.searchParams.get('v') || '';
    if (v && v !== new URLSearchParams(location.search).get('v')) return; // 不是当前视频的（如预加载）
    let cues;
    try {
      cues = parseCaptions(text);
    } catch (e) {
      return;
    }
    if (!cues.length) return;
    const key = [v, u.searchParams.get('lang') || '', u.searchParams.get('kind') || ''].join('|');
    if (track && track.key === key && track.cues.length === cues.length) return; // 同一条轨道重复请求
    track = { key, cues, trans: new Array(cues.length).fill(null), fails: new Array(cues.length).fill(0) };
    shown = null;
    startTick();
    pump();
  }

  window.addEventListener('message', (e) => {
    const d = e.source === window && e.data;
    if (d && d.__xlYt === 1 && typeof d.url === 'string' && typeof d.text === 'string') onCapture(d.url, d.text);
  });
  try {
    window.postMessage({ __xlYtHello: 1 }, location.origin); // 播放器可能早于本脚本加载就请求了字幕，让 youtube-main.js 再发一次
  } catch (e) {}

  // 某个播放时刻应显示的译文：'' = 这一刻没有字幕（或无需翻译），null = 字幕轨还没翻译到这里（改用屏幕字幕兜底）
  function trackText(ms) {
    const { cues, trans } = track;
    let lo = 0;
    let hi = cues.length - 1;
    let k = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (cues[m].s <= ms) {
        k = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    if (k < 0) return '';
    if (trans[k] === null) return trans[k];
    const out = [];
    // 自动字幕的相邻两句时间上有重叠（屏幕上同时显示两行），把仍在显示的几句都带上
    for (let i = k; i >= 0 && i > k - 3; i--) {
      if (cues[i].e <= ms) continue;
      if (trans[i] === null) return null;
      if (trans[i]) out.unshift(trans[i]);
    }
    return out.join('\n');
  }

  // 挑出下一批要翻译的句子：从播放位置往前一点开始，向后到提前量为止
  function pickBatch(ms) {
    const { cues, trans, fails } = track;
    let lo = 0;
    let hi = cues.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (cues[m].e < ms - LOOK_BACK) lo = m + 1;
      else hi = m;
    }
    const idx = [];
    let chars = 0;
    for (let i = lo; i < cues.length && cues[i].s <= ms + LOOK_AHEAD; i++) {
      if (trans[i] !== null || fails[i] >= MAX_FAILS) continue;
      const t = cues[i].t;
      if (!hasLetter(t) || isTargetText(t)) {
        trans[i] = ''; // 已经是目标语言：不用翻译，也不显示译文
        continue;
      }
      if (idx.length && (idx.length >= BATCH_ITEMS || chars + t.length > BATCH_CHARS)) break;
      idx.push(i);
      chars += t.length;
    }
    return idx;
  }

  async function pump() {
    if (pumping || mode === 'off' || !track) return;
    pumping = true;
    const tk = track;
    try {
      if (!target) await loadTarget();
      for (let guard = 0; guard < 500 && track === tk && mode !== 'off'; guard++) {
        const video = player && player.querySelector('video');
        const idx = pickBatch((video ? video.currentTime : 0) * 1000);
        if (!idx.length) break;
        const texts = idx.map((i) => tk.cues[i].t);
        let r = null;
        try {
          r = await xlTranslateTexts(texts, 'video');
        } catch (e) {}
        if (track !== tk) break;
        idx.forEach((i, k) => {
          const t = r && r.ok && r.translations && r.translations[k];
          if (typeof t === 'string') tk.trans[i] = decode(t, texts[k]);
          else tk.fails[i]++;
        });
        if (!r || !r.ok) await new Promise((res) => setTimeout(res, 2000)); // 服务暂时不可用：稍等再试，不要空转
      }
    } finally {
      pumping = false;
    }
  }

  // 每一帧按播放进度决定显示什么（暂停、拖动、倍速都自然正确）；没有译文的位置交还给屏幕字幕兜底
  function tick() {
    tickRaf = 0;
    if (mode === 'off' || !player || !track) return;
    const video = player.querySelector('video');
    if (video) {
      const s = trackText(video.currentTime * 1000);
      if (s === null) {
        if (source === 'track') {
          source = 'live';
          shown = null;
          onChange();
        }
      } else {
        if (source !== 'track') {
          source = 'track';
          clearTimeout(timer);
          timer = 0;
        }
        if (s !== shown) {
          shown = s;
          s ? show(s) : hideAll();
        }
      }
      const now = performance.now();
      if (!pumping && now - pumpAt > 1000) {
        pumpAt = now;
        pump();
      }
    }
    tickRaf = requestAnimationFrame(tick);
  }
  const startTick = () => {
    if (!tickRaf && track && player && mode !== 'off') tickRaf = requestAnimationFrame(tick);
  };
  const stopTick = () => {
    if (tickRaf) cancelAnimationFrame(tickRaf);
    tickRaf = 0;
    source = 'live';
    shown = null;
  };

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
    if (mode === 'off' || !container || source === 'track') return;
    const text = current;
    if (!text) return;
    if (!target) await loadTarget();
    if (mode === 'off' || !container || text !== current) return text !== current ? schedule() : undefined;
    if (!hasLetter(text) || isTargetText(text)) return hideAll();

    busy = true;
    let out = null;
    try {
      const r = await xlTranslateTexts([text], 'video');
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
    if (mode === 'off' || !container || source === 'track') return;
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
    stopTick();
    observer && observer.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = 0;
    hideAll();
    overlay && overlay.remove();
    sizeObs && sizeObs.disconnect();
    sizeObs = null;
    player && player.style.removeProperty('--xl-s');
    styleEl && styleEl.remove();
    overlay = box = styleEl = null;
    scale = 0;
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
    ensureStyle(); // 原字幕也按设置里的样式显示
    updScale();
    sizeObs = new ResizeObserver(updScale);
    sizeObs.observe(p);
    onChange();
    startTick();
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
    shown = null; // 字幕轨方式下强制重新显示一次（双语 / 仅译文的外观不同）
    ensure();
    onChange(); // 切换双语/仅译文时立即刷新
    startTick();
    pump();
  }

  try {
    chrome.storage.sync.get(['ytMode', 'ytStyle']).then((r) => {
      ytStyle = xlYtStyle(r.ytStyle);
      loadMode(r.ytMode);
    });
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && c.ytStyle) {
        ytStyle = xlYtStyle(c.ytStyle.newValue);
        applyStyle();
      }
      if (area === 'sync' && c.ytMode) loadMode(c.ytMode.newValue);
      if (area === 'local' && (c.mtransCfg || c.trServices || c.ytServices)) { // 翻译设置变了（如目标语言、翻译服务），旧译文作废
        target = '';
        cache.clear();
        if (track) { // 已翻译的字幕轨作废，按新设置重翻
          track.trans.fill(null);
          track.fails.fill(0);
          shown = null;
        }
        onChange();
        pump();
      }
    });
  } catch (e) {}

  window.addEventListener('yt-navigate-finish', ensure);
  startPoll();
  ensure();
})();
