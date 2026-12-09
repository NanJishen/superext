// 所有页面里的内容脚本：
//   1. 视频/音频倍速：快捷键可在设置页自定义，默认 S 减速 / D 加速 / R 重置
//   2. 保存到 Linkding 的快捷键（默认 Ctrl+Alt+L），并回答后台「当前页面地址和标题」的请求
//   3. 翻译段落快捷键的检测和鼠标位置记录（网页翻译脚本 translate.js 由后台按需注入）
//   4. 自动翻译：按设置在打开页面时判断要不要自动翻译整页（交给后台注入翻译脚本）
(() => {
  const STEP = 0.2, MIN = 0.2, MAX = 16, DEF = 1;
  let speed = DEF;

  /* ---------- 快捷键 ---------- */
  function buildKeyMap(saved = {}) {
    const map = {};
    for (const [act, def] of Object.entries(XL_KEYS)) {
      map[(saved[act] && saved[act].code) || def.code] = act;
    }
    return map;
  }
  let keyMap = buildKeyMap();

  /* ---------- 媒体元素 ---------- */
  const seen = new WeakSet();
  const tracked = new Set(); // WeakRef<HTMLMediaElement>，用于覆盖 Shadow DOM 里的媒体

  function track(m) {
    if (!(m instanceof HTMLMediaElement) || seen.has(m)) return;
    seen.add(m);
    tracked.add(new WeakRef(m));
  }

  function allMedia() {
    const list = new Set(document.querySelectorAll('video,audio'));
    for (const ref of tracked) {
      const m = ref.deref();
      if (!m) tracked.delete(ref);
      else if (m.isConnected) list.add(m);
    }
    return [...list];
  }

  function applyTo(m) {
    try {
      m.defaultPlaybackRate = m.playbackRate = speed;
    } catch (e) {}
  }

  // 新加载 / 切换的媒体沿用当前倍速（媒体事件不冒泡，需在捕获阶段监听）
  for (const ev of ['loadstart', 'loadedmetadata', 'play']) {
    document.addEventListener(
      ev,
      (e) => {
        track(e.target);
        if (speed !== DEF && e.target instanceof HTMLMediaElement) applyTo(e.target);
      },
      true
    );
  }

  function visibleArea(el) {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  }

  // 叠加层显示在哪个媒体上：正在播放且最大的可见视频 > 最大的可见视频 > 正在播放的 > 第一个
  function pickMain(list) {
    const playing = (m) => !m.paused && !m.ended;
    const largest = (arr) => arr.reduce((a, b) => (!a || visibleArea(b) > visibleArea(a) ? b : a), null);
    const videos = list.filter((m) => m.tagName === 'VIDEO' && visibleArea(m) > 0);
    return largest(videos.filter(playing)) || largest(videos) || list.find(playing) || list[0];
  }

  /* ---------- 速度提示 ---------- */
  let overlay = null;
  let hideTimer = 0;

  function getOverlay() {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;padding:4px 10px;border-radius:6px;' +
        'background:rgba(0,0,0,.65);color:#fff;font:600 16px/1.4 system-ui,"Microsoft YaHei",sans-serif;' +
        'letter-spacing:.5px;opacity:0;transition:opacity .2s;box-shadow:0 2px 8px rgba(0,0,0,.35)';
    }
    // 全屏时必须挂在全屏元素内才可见（原生 video 全屏除外）
    const fs = document.fullscreenElement;
    const parent = fs && !(fs instanceof HTMLMediaElement) ? fs : document.documentElement;
    if (overlay.parentNode !== parent) parent.appendChild(overlay);
    return overlay;
  }

  function showSpeed(main) {
    const el = getOverlay();
    let left = 12, top = 12; // 没有可见视频（如纯音频）时显示在页面左上角
    if (main && main.tagName === 'VIDEO' && visibleArea(main) > 0) {
      const r = main.getBoundingClientRect();
      left = Math.max(r.left, 0) + 12;
      top = Math.max(r.top, 0) + 12;
    }
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    el.textContent = speed.toFixed(2) + 'x';
    el.style.opacity = '1';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (el.style.opacity = '0'), 1200);
  }

  /* ---------- 按键处理 ---------- */
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.isComposing || xlIsTyping(e)) return;

      const act = keyMap[e.code];
      if (!act) return;

      const list = allMedia();
      if (!list.length) return; // 页面没有媒体时不拦截按键

      const next = act === 'reset' ? DEF : speed + (act === 'inc' ? STEP : -STEP);
      speed = Math.min(MAX, Math.max(MIN, Math.round(next * 100) / 100));
      list.forEach(applyTo);
      showSpeed(pickMain(list));

      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true
  );

  /* ---------- Linkding 快捷键：把当前页面保存到 Linkding（默认 Ctrl+Alt+L，可在设置页修改） ---------- */
  let lk = XL_LKEY;
  const loadLk = (v) => {
    lk = v && typeof v.code === 'string' ? v : XL_LKEY;
  };
  try {
    // 只有顶层框架回答：background 用它取得标签页的真实地址
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === XL_MSG.URL) sendResponse({ url: location.href, title: document.title });
    });
  } catch (e) {}

  /* ---------- 鼠标位置：供按需注入的 translate.js 读取（同一个隔离环境，共享 window.xlMouse） ---------- */
  const mouse = (window.xlMouse = { x: 0, y: 0, inside: false });
  addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.inside = true; }, { capture: true, passive: true });
  (document.documentElement || document).addEventListener('mouseleave', () => { mouse.inside = false; });

  /* ---------- 翻译段落快捷键（默认双击右 Shift）：只负责检测，翻译由后台按需注入 translate.js 完成 ---------- */
  // 快捷键设置
  let hk = { code: XL_TKEY.code, mode: XL_TMODE };
  const loadHotkey = (r) => {
    hk = {
      code: (r.translateKey && r.translateKey.code) || XL_TKEY.code,
      mode: ['single', 'double', 'off'].includes(r.translateMode) ? r.translateMode : XL_TMODE,
    };
  };
  const isModCode = (c) => /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(c);
  // 是否同时按着快捷键以外的修饰键（避免 Ctrl+Shift 之类的组合误触发）
  function otherMods(e) {
    const kind = hk.code.replace(/(Left|Right)$/, '');
    return (e.ctrlKey && kind !== 'Control') || (e.altKey && kind !== 'Alt') ||
      (e.metaKey && kind !== 'Meta') || (e.shiftKey && kind !== 'Shift');
  }

  let armed = false; // 修饰键按下后没有被其他按键/鼠标打断，松开时才算一次「点按」
  let lastTap = 0;
  function fire() {
    try {
      chrome.runtime.sendMessage({ type: XL_MSG.HOTKEY }).catch(() => {});
    } catch (e) {}
  }
  function tap() {
    if (hk.mode === 'single') return fire();
    const now = Date.now();
    if (now - lastTap < 400) {
      lastTap = 0;
      fire();
    } else {
      lastTap = now;
    }
  }

  addEventListener('keydown', (e) => {
    if (hk.mode === 'off') return;
    if (e.code !== hk.code) {
      armed = false;
      lastTap = 0;
      return;
    }
    if (e.repeat || e.isComposing || otherMods(e) || xlIsTyping(e)) {
      armed = false;
      return;
    }
    if (isModCode(e.code)) armed = true; // 修饰键在松开时触发
    else tap();
  }, true);

  addEventListener('keyup', (e) => {
    if (hk.mode === 'off' || e.code !== hk.code || !isModCode(e.code)) return;
    if (armed) {
      armed = false;
      tap();
    }
  }, true);

  addEventListener('mousedown', () => { armed = false; lastTap = 0; }, true); // Shift+点击选择文字等不算
  addEventListener('blur', () => { armed = false; });

  /* ---------- 右键菜单：有框选文字时让后台隐藏「翻译此页」，使菜单显示为「快捷搜索」；右键点在图片上时同理（图片上改为二维码菜单，是否隐藏由后台按二维码开关决定） ---------- */
  const reportSel = (e) => {
    try {
      const sel = String(getSelection() || '').trim() !== '';
      const img = !!(e && e.composedPath && e.composedPath().some((n) => n instanceof HTMLImageElement));
      chrome.runtime.sendMessage({ type: XL_MSG.CTX, sel, img }).catch(() => {});
    } catch (err) {}
  };
  document.addEventListener('mousedown', (e) => e.button === 2 && reportSel(e), true); // 尽量早于菜单弹出
  document.addEventListener('contextmenu', reportSel, true);

  window.addEventListener(
    'keydown',
    (e) => {
      if (!lk.code || e.code !== lk.code || e.repeat || e.isComposing) return;
      if (e.ctrlKey !== !!lk.ctrl || e.altKey !== !!lk.alt || e.shiftKey !== !!lk.shift || e.metaKey !== !!lk.meta) return;
      if (!(lk.ctrl || lk.alt || lk.meta) && xlIsTyping(e)) return; // 不带 Ctrl/Alt/Meta 的组合，输入文字时不触发
      e.preventDefault();
      e.stopImmediatePropagation();
      try {
        chrome.runtime.sendMessage({ type: XL_MSG.LINKDING }).catch(() => {});
      } catch (err) {}
    },
    true
  );

  /* ---------- 设置：一次读取、一个监听（本脚本在每个页面和 iframe 里都运行，合并后每个框架少两次进程间通信） ---------- */
  const CFG_KEYS = ['speedKeys', 'linkdingKey', 'translateKey', 'translateMode'];
  try {
    const reload = () =>
      chrome.storage.sync.get(CFG_KEYS).then((r) => {
        keyMap = buildKeyMap(r.speedKeys);
        loadLk(r.linkdingKey);
        loadHotkey(r);
      });
    reload();
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && CFG_KEYS.some((k) => k in c)) reload();
    });
  } catch (e) {}

  /* ---------- 自动翻译：按设置在打开页面时自动翻译整页（只在顶层的 http(s) 页面判断一次） ---------- */
  // 设置页「自动翻译」：关闭 / 页面语言与目标语言不同时自动翻译；另有「总是翻译」「从不翻译」的网站列表（优先于总开关）。
  // 判断通过后交给后台注入翻译脚本并开始翻译；之后再手动触发会恢复原文，不会再被自动翻译拉回去（每个页面只判断这一次）
  const SAMPLE_MIN = 80; // 页面文字少于这么多（单页应用还没渲染出来）就再等一会儿
  const pageSample = () => ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  const detect = (text) =>
    new Promise((resolve) => {
      try {
        chrome.i18n.detectLanguage(text, (r) => {
          const top = r && r.isReliable && r.languages && r.languages[0];
          resolve(top && top.percentage >= 70 ? top.language : '');
        });
      } catch (e) {
        resolve('');
      }
    });

  async function autoTranslate() {
    if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
    const r = await chrome.storage.sync.get(['trAuto', 'trSiteAlways', 'trSiteNever', 'trSkipLangs']);
    const auto = r.trAuto === 'auto' ? 'auto' : 'off';
    const always = xlTrSites(r.trSiteAlways);
    const never = xlTrSites(r.trSiteNever);
    // 先用不需要页面内容的条件快速排除，大多数页面到这里就结束了，不做任何检测
    if (xlHostIn(location.hostname, never) || (auto === 'off' && !xlHostIn(location.hostname, always))) return;
    const info = await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_INFO }).catch(() => null);
    const target = (info && info.target) || '';
    let pageLang = '';
    if (auto === 'auto') {
      // 页面语言：优先用文字样本检测（<html lang> 经常写错或没写），样本太短或检测不确定再用 lang 属性
      let text = pageSample();
      for (let i = 0; i < 4 && text.length < SAMPLE_MIN; i++) {
        await new Promise((res) => setTimeout(res, 1000));
        text = pageSample();
      }
      pageLang = (text.length >= SAMPLE_MIN && (await detect(text))) || document.documentElement.lang || '';
    }
    const d = xlTrAutoDecide({ host: location.hostname, pageLang, target, auto, always, never, skip: Array.isArray(r.trSkipLangs) ? r.trSkipLangs : [] });
    if (d.translate) chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_AUTO }).catch(() => {});
  }
  const startAuto = () => setTimeout(() => autoTranslate().catch(() => {}), 600); // 等页面稍微稳定
  try {
    if (document.readyState === 'complete') startAuto();
    else window.addEventListener('load', startAuto, { once: true });
  } catch (e) {}
})();
