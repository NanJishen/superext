// 指定网站深色样式（后台按「深色网站」列表动态注册，只在这些网站注入）：整页反色，再把图片/画布/视频播放器/小尺寸背景图整体反色回来
(() => {
  if (window.__xlDark) return; // 后台按需补注入时避免重复运行
  window.__xlDark = true;
  const ID = 'xl-dark-style';
  const ATTR = 'data-xl-media'; // 播放器容器（连同控制栏一起还原）
  const BG = 'data-xl-bg';      // 通过 CSS 设置背景图的小元素（头像等）
  const INV = 'filter:invert(1) hue-rotate(180deg)!important';
  const INNER = `:is(img,video,canvas,[style*="background-image"],[${BG}],[${ATTR}])`;
  const MEDIA_CSS =
    `img,video,canvas,[style*="background-image"],[${ATTR}],[${BG}]{${INV}}\n` +
    `[${ATTR}] ${INNER},[${BG}] ${INNER},[style*="background-image"] ${INNER}{filter:none!important}`;
  const PAGE_CSS = `html{${INV};background:#fff!important}\n${MEDIA_CSS}`;
  const OBS = { childList: true, subtree: true };

  let sites = [];
  let on = false;
  let observer = null;
  let resizeObs = null;
  let timer = 0;
  const pending = new Set();        // 等待扫描的新增节点
  const queue = [];                 // 分片扫描队列（元素或 ShadowRoot）
  let walker = null;                // 当前正在遍历的 TreeWalker
  let sliceTimer = 0;
  const SLICE_MS = 8;               // 每片最多占用主线程的时间
  const shadowRefs = new Set();     // WeakRef<ShadowRoot>
  const shadowStyles = new WeakMap(); // ShadowRoot -> { sheet } | { el }

  /* ---------- Shadow DOM：页面样式穿不进去，需要单独注入 ---------- */
  function setupShadow(sr) {
    if (shadowStyles.has(sr)) return;
    let rec;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(MEDIA_CSS);
      sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, sheet];
      rec = { sheet };
    } catch (e) {
      const el = document.createElement('style');
      el.textContent = MEDIA_CSS;
      sr.appendChild(el);
      rec = { el };
    }
    shadowStyles.set(sr, rec);
    shadowRefs.add(new WeakRef(sr));
    observer && observer.observe(sr, OBS);
    enqueue(sr);
  }

  /* ---------- 小尺寸 CSS 背景图（头像等） ---------- */
  // 只读取、不写入：命中的元素放进 out，一片扫描结束后统一写属性，避免「读-写-读」反复触发样式重算
  function markBg(el, out) {
    if (el.hasAttribute(BG) || el.hasAttribute(ATTR)) return;
    if (!getComputedStyle(el).backgroundImage.includes('url(')) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.width <= 320 && r.height <= 320) out.push(el);
  }

  function visit(el, out) {
    if (el.shadowRoot) setupShadow(el.shadowRoot);
    if (!/^(IMG|VIDEO|CANVAS|SCRIPT|STYLE|HTML|BODY)$/.test(el.tagName)) markBg(el, out);
  }

  /* ---------- 分片扫描：大页面不会一次性占住主线程 ---------- */
  function enqueue(root) {
    queue.push(root);
    if (on && !sliceTimer) sliceTimer = setTimeout(work, 0);
  }

  function work() {
    sliceTimer = 0;
    if (!on) return;
    const out = [];
    const t0 = performance.now();
    while (performance.now() - t0 < SLICE_MS) {
      if (!walker) {
        const root = queue.shift();
        if (!root) break;
        if (root.nodeType === 1 && !root.isConnected) continue;
        walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        if (root.nodeType === 1) visit(root, out);
      }
      for (let n = 0; n < 40; n++) {
        const el = walker.nextNode();
        if (!el) {
          walker = null;
          break;
        }
        visit(el, out);
      }
    }
    for (const el of out) el.setAttribute(BG, '');
    if (walker || queue.length) sliceTimer = setTimeout(work, 0);
  }

  /* ---------- 播放器容器 ---------- */
  // 从 <video> 向上找「和视频差不多大」的最外层祖先；只增不减，避免切换全屏瞬间闪烁
  function markPlayers(prune) {
    const want = new Set();
    for (const v of document.querySelectorAll('video')) {
      resizeObs && resizeObs.observe(v);
      const r = v.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      let top = v;
      for (let el = v.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
        const p = el.getBoundingClientRect();
        if (p.width > r.width + 16 || p.height > r.height + 16) break;
        top = el;
      }
      want.add(top);
    }
    for (const el of want) el.setAttribute(ATTR, '');
    if (prune) for (const el of document.querySelectorAll(`[${ATTR}]`)) if (!want.has(el)) el.removeAttribute(ATTR);
  }

  /* ---------- 调度 ---------- */
  function flush() {
    timer = 0;
    if (!on) return;
    let nodes = [...pending].filter((n) => n.isConnected);
    pending.clear();
    if (nodes.length > 100) nodes = [document.documentElement]; // 变化太多，直接整页重扫
    else nodes = nodes.filter((n) => !nodes.some((m) => m !== n && m.contains(n))); // 去掉被其他节点包含的重复项
    for (const n of nodes) enqueue(n);
    markPlayers(true);
  }

  function schedule() {
    if (on && !timer) timer = setTimeout(flush, 60); // 节流而非防抖，避免页面持续变动时一直不执行
  }

  function quick() {
    if (!on) return;
    markPlayers(false); // 立即补标记，赶在下一次绘制之前
    schedule();
  }

  for (const ev of ['loadedmetadata', 'playing', 'resize']) document.addEventListener(ev, schedule, true);
  for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(ev, quick);
  window.addEventListener('resize', quick);

  /* ---------- 开关 ---------- */
  function enable() {
    const style = document.createElement('style');
    style.id = ID;
    style.textContent = PAGE_CSS;
    document.documentElement.appendChild(style);

    observer = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) pending.add(n);
      schedule();
    });
    observer.observe(document.documentElement, OBS);
    resizeObs = new ResizeObserver(quick); // 视频尺寸变化（全屏/网页全屏/窗口缩放）时在绘制前触发

    enqueue(document.documentElement);
    markPlayers(false);
    for (const ms of [1000, 3000]) {
      setTimeout(() => {
        if (on) { pending.add(document.documentElement); schedule(); }
      }, ms);
    }
  }

  function disable() {
    clearTimeout(timer);
    timer = 0;
    clearTimeout(sliceTimer);
    sliceTimer = 0;
    queue.length = 0;
    walker = null;
    pending.clear();
    observer && observer.disconnect();
    resizeObs && resizeObs.disconnect();
    observer = resizeObs = null;
    document.getElementById(ID)?.remove();

    const clean = (root) => {
      for (const el of root.querySelectorAll(`[${ATTR}],[${BG}]`)) {
        el.removeAttribute(ATTR);
        el.removeAttribute(BG);
      }
    };
    clean(document);
    for (const ref of shadowRefs) {
      const sr = ref.deref();
      const rec = sr && shadowStyles.get(sr);
      if (!rec) continue;
      if (rec.sheet) sr.adoptedStyleSheets = sr.adoptedStyleSheets.filter((s) => s !== rec.sheet);
      else rec.el.remove();
      shadowStyles.delete(sr);
      clean(sr);
    }
    shadowRefs.clear();
  }

  function setSites(list) {
    sites = Array.isArray(list) ? list : [];
    const host = location.hostname.toLowerCase();
    const want = sites.some((d) => host === d || host.endsWith('.' + d));
    if (want === on) return;
    on = want;
    on ? enable() : disable();
  }

  // 后台只对「深色网站」列表里的网站注册 / 注入本脚本，所以加载时先直接启用，不等存储读取（避免先白屏再变暗）；
  // 之后读取列表确认，列表已变化（如刚被移除）时再关闭
  on = true;
  enable();
  try {
    chrome.storage.sync.get('darkSites').then((r) => setSites(r.darkSites));
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && c.darkSites) setSites(c.darkSites.newValue);
    });
  } catch (e) {}
})();
