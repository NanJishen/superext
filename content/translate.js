// 网页翻译（由后台按需注入）：
//   · 右键菜单「翻译此页」（或弹出菜单翻译页的按钮）翻译整页，再次触发则恢复原文；「总是翻译」的网站加载完自动翻译
//   · 快捷键（默认双击右 Shift）：有框选文字时和右键「翻译」一样弹出译文气泡；没有选区时翻译鼠标所在的段落，再按一次恢复该段
//   · 右键菜单「快捷搜索 → 翻译」翻译选中的文字，在选区旁显示译文气泡
// 译文显示方式可在设置页选择：保留原文、译文以引用样式显示在下方（默认），或直接替换原文。
// 特性：视口附近优先、远处的内容滚动到附近再翻译、相同文字去重 + 缓存、
//       翻译完成后自动处理动态加载的新内容、解码接口返回的 HTML 实体。
// 直接替换模式下还会翻译 placeholder / title / alt 和页面标题。
// 本脚本不常驻页面：后台在第一次触发（右键菜单、快捷键）时才注入，所以自带防重复注入。
// 快捷键检测和鼠标位置记录在 content.js 里（window.xlMouse）。
// 依赖 shared.js 里的 XL_ 常量和 xl 开头的函数（manifest 里第一组内容脚本已先注入）。
(() => {
  if (window.__xlTr) return;
  if (typeof xlTrCfg !== 'function') return; // shared.js 未加载（由后台补注入后会再次注入本脚本），不要先占位
  window.__xlTr = true;
  const isTop = window === window.top;
  const SKIP_SEL =
    'script,style,noscript,textarea,code,pre,kbd,samp,svg,xl-tr,[translate="no"],.notranslate,[contenteditable=""],[contenteditable="true"]';
  const INLINE = /^(inline|contents|ruby.*)$/; // 这些 display 的元素不算「段落」，要继续往上找
  const ATTRS = ['placeholder', 'title', 'alt'];
  const ATTR_SEL = ATTRS.map((a) => `[${a}]`).join(',');
  const MAX_ITEMS = 40;   // 每次请求最多段数（后台会合并成一次批量请求）
  const MAX_CHARS = 3000; // 每次请求最多字符数
  const FIRST_ITEMS = 12; // 第一批更小，让屏幕内的文字最先出现
  const FIRST_CHARS = 1200;
  const WORKERS = 4;
  const LAZY_MARGIN = '1500px 0px'; // 视口外这个距离以内的内容提前翻译；更远的等滚动到附近再翻译
  const RETRY_PASSES = 2; // 有失败的段落时，自动再补翻的轮数

  let state = 'idle'; // idle | busy | done
  let target = '';
  let doneNodes = new WeakSet();   // 已翻译的文本节点，避免重复翻译
  const originals = new Map();     // Text 节点 -> 原文
  const attrOrig = new Map();      // Element -> { 属性名: 原值 }
  let origTitle = null;
  const cache = new Map();         // 原文 -> 译文（同一页面内去重，恢复后再翻译无需联网）
  // 译文显示：below 模式下，译文插入到原文所在段落的内部、原文之后
  const TR_TAG = 'xl-tr';
  let trCfg = xlTrCfg({});
  const trMap = new Map();         // 原文段落元素 -> 译文元素
  let doneBlocks = new WeakSet();  // 已经显示了译文的段落
  let trStyleEl = null;
  let paraJobs = 0;                // 正在进行的「段落翻译」数量
  const paraRunning = new Set();   // 正在翻译的段落元素，避免重复触发

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hasLetter = xlHasLetter;

  /* ---------- 提示条（仅顶层页面） ---------- */
  let bar = null;
  let barTimer = 0;
  function toast(text, ms = 2200) {
    if (!isTop) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.style.cssText =
        'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;' +
        'padding:7px 16px;border-radius:18px;background:rgba(0,0,0,.78);color:#fff;max-width:80vw;' +
        'font:14px/1.4 system-ui,"Microsoft YaHei",sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.35)';
    }
    bar.textContent = text;
    if (!bar.isConnected) document.documentElement.appendChild(bar);
    clearTimeout(barTimer);
    if (ms) barTimer = setTimeout(() => bar.remove(), ms);
  }

  /* ---------- 收集待翻译内容 ---------- */
  const isTargetText = (s) => xlIsTargetText(s, target);

  function textItem(n) {
    if (doneNodes.has(n)) return null;
    const p = n.parentElement;
    if (!p || p.closest(SKIP_SEL)) return null;
    const v = n.nodeValue;
    if (!hasLetter(v)) return null;
    const core = v.trim();
    if (isTargetText(core)) return null;
    const lead = v.slice(0, v.indexOf(core));
    return { kind: 't', node: n, core, lead, trail: v.slice(lead.length + core.length) };
  }

  function attrItems(el, out) {
    if (el.closest(SKIP_SEL)) return;
    const rec = attrOrig.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || (rec && a in rec) || !hasLetter(v)) continue;
      const core = v.trim();
      if (!isTargetText(core)) out.push({ kind: 'a', el, attr: a, core });
    }
  }

  /* ---------- 译文显示设置 ---------- */
  async function loadTr() {
    try {
      trCfg = xlTrCfg(await chrome.storage.sync.get(XL_TR_KEYS));
      if (trStyleEl && trStyleEl.isConnected) trStyleEl.textContent = xlTrCss(trCfg, TR_TAG); // 样式调整后已显示的译文立即生效
    } catch (e) {}
  }
  try {
    loadTr();
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && XL_TR_KEYS.some((k) => k in c)) loadTr();
    });
  } catch (e) {}

  function ensureTrStyle() {
    if (!trStyleEl || !trStyleEl.isConnected) {
      trStyleEl = document.createElement('style');
      trStyleEl.id = 'xl-tr-style';
      (document.head || document.documentElement).appendChild(trStyleEl);
    }
    trStyleEl.textContent = xlTrCss(trCfg, TR_TAG);
  }

  /* ---------- 「保留原文」模式：按段落收集 ---------- */
  const PARA_TAGS = /^(P|BLOCKQUOTE|H[1-6]|FIGCAPTION)$/;          // 一定当作段落
  const CELL_TAGS = /^(LI|TD|TH|DD|DT|SUMMARY|CAPTION)$/;          // 够长才当作段落（短的多是导航、标签）

  // 能否在该块内部插入一块译文而不破坏布局：只接受普通的块、列表项、单元格；
  // 弹性/网格容器里多插一个子元素会打乱排列。force 为 true 时（用户指定翻译这一段）不限制长度
  function quoteOk(block, core, force) {
    if (block === document.body || block === document.documentElement) return false;
    if (!/^(block|list-item|table-cell|flow-root)$/.test(getComputedStyle(block).display)) return false;
    if (force || PARA_TAGS.test(block.tagName)) return true;
    return core.length >= (CELL_TAGS.test(block.tagName) ? 24 : 50);
  }

  // 返回：段落项（kind 'b'，译文显示在下方），以及不适合插入译文的短文本（导航、按钮等，仍直接替换）
  function collectBelow(root, force) {
    const disp = new Map(); // 元素 -> 是否行内（缓存样式读取，整页收集时能省很多时间）
    const groups = new Map(); // 段落元素 -> 其中的文本节点
    const add = (n) => {
      const p = n.parentElement;
      if (!p || p.closest(SKIP_SEL) || !hasLetter(n.nodeValue)) return;
      const b = blockOf(p, disp);
      if (!b || doneBlocks.has(b)) return;
      const g = groups.get(b);
      g ? g.push(n) : groups.set(b, [n]);
    };
    if (root.nodeType === 3) add(root);
    else {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) add(n);
    }

    const items = [];
    for (const [block, nodes] of groups) {
      const core = nodes.map((n) => n.nodeValue).join('').replace(/\s+/g, ' ').trim();
      if (!core || !hasLetter(core) || isTargetText(core)) continue;
      if (quoteOk(block, core, force)) items.push({ kind: 'b', block, nodes, core });
      else for (const n of nodes) { const it = textItem(n); if (it) items.push(it); }
    }
    return items;
  }

  // 项目对应的页面元素（用来判断是否在可视区域附近）
  const itEl = (it) => (it.kind === 't' ? it.node.parentElement : it.kind === 'b' ? it.block : it.el);

  // 在段落内部、最后一段文字之后插入译文块
  function insertTr(it, text) {
    const { block, nodes } = it;
    if (!block.isConnected || doneBlocks.has(block)) return;
    const last = [...nodes].reverse().find((n) => n.isConnected);
    if (!last) return;
    let child = last;
    while (child.parentNode && child.parentNode !== block) child = child.parentNode;
    if (child.parentNode !== block) return;
    const tr = document.createElement(TR_TAG);
    tr.textContent = text; // 用 textContent，译文里的 < > 不会被当作 HTML
    child.after(tr);
    trMap.set(block, tr);
    doneBlocks.add(block);
    ensureTrStyle();
  }

  // 移除译文块；root 为空时移除全部
  function removeTr(root) {
    for (const [block, tr] of [...trMap]) {
      if (root && !root.contains(block)) continue;
      tr.remove();
      trMap.delete(block);
      doneBlocks.delete(block);
    }
  }

  // root 可以是文本节点、元素或 body
  function collect(root) {
    if (trCfg.mode === 'below') return collectBelow(root);
    const items = [];
    if (root.nodeType === 3) {
      const it = textItem(root);
      if (it) items.push(it);
      return items;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const it = textItem(n);
      if (it) items.push(it);
    }
    if (root.matches && root.matches(ATTR_SEL)) attrItems(root, items);
    for (const el of root.querySelectorAll(ATTR_SEL)) attrItems(el, items);
    return items;
  }

  // 当前屏幕及上下半屏内的内容排前面，先翻译用户正在看的部分
  function prioritize(items) {
    const vh = innerHeight;
    const near = [];
    const far = [];
    for (const it of items) {
      const el = itEl(it);
      const r = el.getBoundingClientRect();
      const visible = (r.width || r.height) && r.bottom > -vh * 0.5 && r.top < vh * 1.5;
      (visible ? near : far).push(it);
    }
    return { near, far };
  }

  function toBatches(texts) {
    const out = [];
    let cur = [];
    let len = 0;
    for (const t of texts) {
      const maxN = out.length ? MAX_ITEMS : FIRST_ITEMS;
      const maxC = out.length ? MAX_CHARS : FIRST_CHARS;
      if (cur.length && (cur.length >= maxN || len + t.length > maxC)) {
        out.push(cur);
        cur = [];
        len = 0;
      }
      cur.push(t);
      len += t.length;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /* ---------- 请求 ---------- */
  // 返回 { ok, translations, error }；后台未响应（如被浏览器回收）算暂时失败 soft，可重试；扩展被更新则要刷新页面
  const askFail = (e) =>
    /context invalidated/i.test((e && e.message) || '')
      ? { ok: false, error: '扩展已更新，请刷新页面后重试' }
      : { ok: false, soft: true, error: '后台无响应' };
  const ask = (msg) => chrome.runtime.sendMessage(msg).catch(askFail);
  // 翻译文字：先用浏览器内置 AI（已开启时），翻不了的交给后台的在线服务（见 shared.js 的 xlTranslateTexts）
  const askTr = (texts) => xlTranslateTexts(texts).catch(askFail);

  // 取目标语言；变了就清空缓存
  async function refreshTarget() {
    const info = await ask({ type: XL_MSG.TRANSLATE_INFO });
    const t = (info && info.target) || '';
    if (t !== target) {
      cache.clear(); // 目标语言变了，旧缓存作废
      target = t;
    }
  }

  /* ---------- 写回页面 ---------- */
  const decode = xlDecode;

  function apply(it, raw) {
    if (state === 'idle' && !paraJobs) return; // 已恢复原文，丢弃迟到的结果
    const t = decode(raw, it.core);
    if (it.kind === 'b') {
      insertTr(it, t);
    } else if (it.kind === 't') {
      if (!it.node.isConnected) return;
      if (!originals.has(it.node)) originals.set(it.node, it.node.nodeValue);
      it.node.nodeValue = it.lead + t + it.trail;
      doneNodes.add(it.node);
    } else if (it.kind === 'a') {
      let rec = attrOrig.get(it.el);
      if (!rec) attrOrig.set(it.el, (rec = {}));
      if (!(it.attr in rec)) rec[it.attr] = it.el.getAttribute(it.attr);
      it.el.setAttribute(it.attr, t);
    } else if (isTop) {
      if (origTitle === null) origTitle = document.title;
      document.title = t;
    }
  }

  // 返回空字符串表示全部成功，否则返回要显示的提示
  async function run(items, quiet) {
    // 相同文字只请求一次；缓存里有的直接写回
    const groups = new Map();
    for (const it of items) {
      const g = groups.get(it.core);
      g ? g.push(it) : groups.set(it.core, [it]);
    }
    let todo = [];
    for (const [core, g] of groups) {
      if (cache.has(core)) g.forEach((it) => apply(it, cache.get(core)));
      else todo.push(core);
    }

    const total = todo.length;
    let done = 0;
    let error = '';
    for (let pass = 0; todo.length && pass <= RETRY_PASSES; pass++) {
      if (pass) {
        if (!quiet) toast(`重试失败的 ${todo.length} 段…`, 0);
        await sleep(1000 * pass);
      }
      const failed = [];
      let fatal = '';
      const batches = toBatches(todo);
      let next = 0;
      const worker = async () => {
        while (next < batches.length && !fatal) {
          const batch = batches[next++];
          const r = await askTr(batch);
          if (!r || !r.ok) {
            if (r && r.soft) {
              failed.push(...batch);
              error = r.error;
              continue;
            }
            fatal = (r && r.error) || '无响应'; // 设置有误、未授权等，重试没有意义
            return;
          }
          if (r.error) error = r.error;
          batch.forEach((core, i) => {
            const t = r.translations[i];
            if (typeof t !== 'string') return failed.push(core);
            cache.set(core, t);
            groups.get(core).forEach((it) => apply(it, t));
            done++;
          });
          if (!quiet) toast(`翻译中… ${done}/${total}`, 0);
        }
      };
      await Promise.all(Array.from({ length: Math.min(WORKERS, batches.length) }, worker));
      if (fatal) return `翻译失败：${fatal}`;
      todo = failed;
    }
    return todo.length ? `部分内容翻译失败（${todo.length} 段）${error ? '：' + error : ''}` : '';
  }

  /* ---------- 动态内容：翻译完成后，新插入的节点自动翻译 ---------- */
  let observer = null;
  let flushTimer = 0;
  const pending = new Set();

  async function flush() {
    flushTimer = 0;
    if (state !== 'done') return;
    const roots = [...pending];
    pending.clear();
    const items = [];
    for (const n of roots) {
      if (!n.isConnected) continue;
      for (const it of collect(n)) items.push(it);
    }
    if (items.length) await run(items, true); // 静默执行，失败不打扰
  }

  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) if (n.nodeType === 1 || n.nodeType === 3) pending.add(n);
      }
      if (pending.size && !flushTimer) flushTimer = setTimeout(flush, 400);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function unwatch() {
    observer && observer.disconnect();
    observer = null;
    clearTimeout(flushTimer);
    flushTimer = 0;
    pending.clear();
  }

  /* ---------- 懒翻译：视口附近的先翻译，远处的内容滚动到附近再翻译 ---------- */
  // 长页面不必一次翻完：首屏更快完成，没看到的部分也不浪费请求；隐藏的内容（如未展开的标签页）显示时才翻译
  let lazyIO = null;
  const lazyMap = new Map(); // 元素 -> 待翻译项

  // 排队期间页面可能已经变化，翻译前再确认一次
  const stillValid = (it) => {
    if (it.kind === 'b') return it.block.isConnected && !doneBlocks.has(it.block) && it.nodes.some((n) => n.isConnected);
    if (it.kind === 't') return it.node.isConnected && !doneNodes.has(it.node) && it.node.nodeValue.trim() === it.core;
    if (it.kind === 'a') {
      const rec = attrOrig.get(it.el);
      return it.el.isConnected && !(rec && it.attr in rec) && (it.el.getAttribute(it.attr) || '').trim() === it.core;
    }
    return true;
  };

  function defer(items) {
    if (!items.length) return;
    if (!lazyIO) lazyIO = new IntersectionObserver(onLazy, { rootMargin: LAZY_MARGIN });
    for (const it of items) {
      const el = itEl(it);
      let g = lazyMap.get(el);
      if (!g) {
        lazyMap.set(el, (g = []));
        lazyIO.observe(el);
      }
      g.push(it);
    }
  }

  function onLazy(entries) {
    if (state !== 'done') return;
    const batch = [];
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const g = lazyMap.get(e.target);
      if (!g) continue;
      lazyMap.delete(e.target);
      lazyIO.unobserve(e.target);
      for (const it of g) if (stillValid(it)) batch.push(it);
    }
    if (batch.length) run(batch, true); // 静默执行，失败不打扰
  }

  function cancelLazy() {
    lazyIO && lazyIO.disconnect();
    lazyIO = null;
    lazyMap.clear();
  }

  /* ---------- 恢复 ---------- */
  function restore() {
    state = 'idle';
    cancelLazy();
    unwatch();
    for (const [n, v] of originals) if (n.isConnected) n.nodeValue = v;
    for (const [el, rec] of attrOrig) for (const a of Object.keys(rec)) el.setAttribute(a, rec[a]);
    if (origTitle !== null) document.title = origTitle;
    originals.clear();
    attrOrig.clear();
    origTitle = null;
    doneNodes = new WeakSet();
    removeTr();
    doneBlocks = new WeakSet();
    if (trStyleEl) trStyleEl.remove();
    toast('已恢复原文');
  }

  /* ---------- 入口 ---------- */
  async function toggle() {
    if (state === 'busy') return;
    if (state === 'done') return restore();
    state = 'busy';
    toast('正在翻译…', 0);

    await Promise.all([refreshTarget(), loadTr()]);

    const { near, far } = prioritize(collect(document.body || document.documentElement));
    // 保留原文模式下不改页面标题和 placeholder / alt 等属性，原文原样保留
    if (trCfg.mode !== 'below' && isTop && hasLetter(document.title) && !isTargetText(document.title)) {
      near.unshift({ kind: 'title', core: document.title.trim() });
    }
    if (!near.length && !far.length) {
      state = 'idle';
      return toast('没有可翻译的文字');
    }

    const message = await run(near, false); // 先翻译视口附近的内容
    const changed = originals.size || attrOrig.size || origTitle !== null || trMap.size;
    state = changed || (far.length && !message) ? 'done' : 'idle';
    if (state === 'done') {
      watch();
      defer(far); // 其余内容滚动到附近时再翻译
    }
    toast(message || '翻译完成（再次点击菜单可恢复原文）', message ? 5000 : 2200);
  }

  /* ---------- 快捷键：翻译鼠标所在的段落 ---------- */
  const mouse = window.xlMouse || { x: 0, y: 0, inside: false }; // 由 content.js 记录

  // 从元素向上找到所在的块级元素（段落）；styleCache 可选，用来避免重复读取样式
  function blockOf(el, styleCache) {
    const inline = (e) => {
      if (!styleCache) return INLINE.test(getComputedStyle(e).display);
      let v = styleCache.get(e);
      if (v === undefined) styleCache.set(e, (v = INLINE.test(getComputedStyle(e).display)));
      return v;
    };
    while (el && el !== document.body && el !== document.documentElement && inline(el)) el = el.parentElement;
    return el;
  }

  function hitText(n, x, y) {
    const r = document.createRange();
    r.selectNodeContents(n);
    return [...r.getClientRects()].some((b) => x >= b.left - 2 && x <= b.right + 2 && y >= b.top - 2 && y <= b.bottom + 2);
  }

  function paragraphAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el || /^(IFRAME|FRAME|HTML|BODY)$/.test(el.tagName)) return null; // 在子框架上时由子框架自己处理
    // 优先用鼠标正下方的文字节点定位，避免落在包着多个段落的大容器上
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    const c = range && range.startContainer;
    const base = c && c.nodeType === 3 && el.contains(c) && hitText(c, x, y) ? c.parentElement : el;
    return blockOf(base);
  }

  function collectText(root) {
    const items = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const it = textItem(n);
      if (it) items.push(it);
    }
    return items;
  }

  async function translateParagraph() {
    if (!mouse.inside || state === 'busy') return;
    const el = paragraphAt(mouse.x, mouse.y);
    if (!el || paraRunning.has(el)) return;

    // 该段已翻译：恢复原文（鼠标在译文块上时，恢复它所属的那一段）
    const trEl = el.closest(TR_TAG);
    const owner = trEl && [...trMap].find(([, tr]) => tr === trEl);
    if (owner) return removeTr(owner[0]);
    const mine = [...originals.keys()].filter((n) => el.contains(n));
    const hasTr = [...trMap.keys()].some((b) => el.contains(b));
    if (mine.length || hasTr) {
      for (const n of mine) {
        if (n.isConnected) n.nodeValue = originals.get(n);
        originals.delete(n);
        doneNodes.delete(n);
      }
      removeTr(el);
      return;
    }

    paraRunning.add(el);
    paraJobs++;
    try {
      await Promise.all([refreshTarget(), loadTr()]);
      // 用户指定翻译这一段，所以保留原文模式下不再按长度筛选（force）
      const items = trCfg.mode === 'below' ? collectBelow(el, true) : collectText(el);
      if (!items.length) return toast('没有可翻译的文字');
      if (items.reduce((s, it) => s + it.core.length, 0) > 5000) {
        return toast('范围过大，请把鼠标移到具体段落的文字上', 3500);
      }
      const message = await run(items, true);
      if (message) toast(message, 5000); // 成功时不提示，只在出错时提示
    } finally {
      paraRunning.delete(el);
      paraJobs--;
    }
  }

  /* ---------- 划词翻译：右键菜单「翻译」和翻译快捷键（有框选文字时）都走这里，在选区旁显示译文气泡 ---------- */
  let bubble = null; // { host, box, cleanup }
  let bubbleToken = 0;

  function closeBubble() {
    if (!bubble) return;
    bubble.host.remove();
    bubble.cleanup();
    bubble = null;
  }

  function placeBubble(rect) {
    if (!bubble) return;
    const { host, box } = bubble;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const x = rect ? rect.left : mouse.x;
    let top = rect ? rect.bottom + 8 : mouse.y + 14;
    if (top + h > innerHeight - 8 && (rect ? rect.top : mouse.y) - h - 8 > 8) top = (rect ? rect.top : mouse.y) - h - 8; // 下方放不下就放到上方
    const left = Math.max(8, Math.min(x, innerWidth - w - 12));
    host.style.left = Math.round(scrollX + left) + 'px';
    host.style.top = Math.round(scrollY + Math.max(8, top)) + 'px';
  }

  function openBubble() {
    closeBubble();
    let rect = null;
    const sel = getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) rect = r; // 输入框里的选区取不到位置，退回到鼠标位置
    }

    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:absolute;z-index:2147483647'; // all:initial 隔离页面样式，位置在 placeBubble 里设置
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML =
      '<style>' +
      '.b{box-sizing:border-box;max-width:min(360px,calc(100vw - 24px));max-height:50vh;overflow:auto;padding:10px 12px;border-radius:10px;' +
      'background:#fff;color:#1f2329;border:1px solid rgba(0,0,0,.12);box-shadow:0 6px 24px rgba(0,0,0,.18);' +
      'font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;white-space:pre-wrap;word-break:break-word}' +
      '.b.wait{color:#8a8f98}.b.err{color:#d23b3b}' +
      '@media(prefers-color-scheme:dark){.b{background:#23272e;color:#e6e8eb;border-color:rgba(255,255,255,.14);box-shadow:0 6px 24px rgba(0,0,0,.5)}.b.wait{color:#8d94a1}.b.err{color:#f08888}}' +
      '</style><div class="b wait">翻译中…</div>';
    const box = root.querySelector('.b');
    document.documentElement.appendChild(host);

    const onDown = (e) => { if (!e.composedPath().includes(host)) closeBubble(); };
    const onKey = (e) => { if (e.key === 'Escape') closeBubble(); };
    addEventListener('mousedown', onDown, true);
    addEventListener('keydown', onKey, true);
    bubble = {
      host,
      box,
      cleanup: () => {
        removeEventListener('mousedown', onDown, true);
        removeEventListener('keydown', onKey, true);
      },
    };
    placeBubble(rect);
    return { box, rect, token: ++bubbleToken };
  }

  async function translateSelection(text) {
    text = (text || '').trim();
    if (!text) return;
    text = text.slice(0, 5000);
    const { box, rect, token } = openBubble();
    const r = await askTr([text]);
    if (!bubble || token !== bubbleToken) return; // 期间已关闭或又选了别的
    const t = r && r.ok && r.translations && r.translations[0];
    if (typeof t === 'string') {
      box.className = 'b';
      box.textContent = decode(t, text);
    } else {
      box.className = 'b err';
      box.textContent = '翻译失败：' + ((r && r.error) || '无响应');
    }
    placeBubble(rect);
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === XL_MSG.TRANSLATE_TOGGLE) toggle();
    else if (msg.type === XL_MSG.TRANSLATE_STATE) sendResponse({ state }); // 弹出菜单询问：idle 未翻译 / busy 翻译中 / done 已翻译
    else if (msg.type === XL_MSG.TRANSLATE_AUTO) {
      if (state === 'idle') toggle(); // 「总是翻译」的网站：只在还没翻译时触发，不会把已翻译的页面恢复成原文
    }
    else if (msg.type === XL_MSG.TRANSLATE_PARA) {
      // 有框选文字时和右键菜单的「翻译」一致：在选区旁弹出译文气泡；没有选区才翻译鼠标所在的段落
      const sel = String(getSelection() || '').trim();
      if (sel) translateSelection(sel);
      else translateParagraph();
    }
    else if (msg.type === XL_MSG.TRANSLATE_SELECTION) translateSelection(msg.text);
  });
})();
