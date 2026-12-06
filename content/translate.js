// 网页翻译（由后台按需注入）：
//   · 右键菜单「翻译此页」（或弹出菜单仪表盘里的「翻译」按钮）翻译整页，再次触发则恢复原文；也可以按网站设置在打开页面时自动翻译
//   · 快捷键（默认双击右 Shift）：有框选文字时和右键「翻译」一样弹出译文气泡；没有选区时翻译鼠标所在的段落，再按一次恢复该段
//   · 右键菜单「快捷搜索 → 翻译」翻译选中的文字，在选区旁显示译文气泡
// 译文显示方式可在设置页选择：保留原文、译文以引用样式显示在下方（默认），或直接替换原文。
//
// 翻译单元：按块级元素的边界和连续的 <br> 把页面切成逻辑段落。一个段落里的链接、加粗等行内元素留在同一个单元里，
// 整段连同行内标签一起翻译（<b0>…</b0> 占位，见 tr-markup.js），译文回来后按编号放回原来的元素：
//   · 替换原文：复用原来的元素和文字节点重新排列，链接、样式、事件都在，恢复时精确还原；
//   · 译文在下方：复制原来的行内元素放进译文块，译文里的链接仍然可以点。
// 行内的代码、公式、图标等不翻译的元素作为「原子」留在原位。标签校验不通过（服务商弄坏了标签）时不写残缺的译文，
// 自动降级：下方模式去掉标签显示纯文字，替换模式退回按文字节点逐个翻译；连续失败多了本页就不再使用标签模式。
// 会进入 Shadow DOM（包括 closed，浏览器允许时）。已经是目标语言的段落不翻译：先看文字特征，再用浏览器自带的语言检测。
//
// 特性：视口附近优先、远处的内容滚动到附近再翻译、相同文字去重 + 缓存、扫描分片（不卡页面）、
//       翻译完成后自动处理动态加载的新内容、解码接口返回的 HTML 实体。
// 直接替换模式下还会翻译 placeholder / title / alt 和页面标题。
// 本脚本不常驻页面：后台在第一次触发（右键菜单、快捷键、自动翻译）时才注入，所以自带防重复注入。
// 快捷键检测和鼠标位置记录在 content.js 里（window.xlMouse）。
// 依赖 shared.js 里的 XL_ 常量和 xl 开头的函数、tr-markup.js 里的 xlMk 函数（后台注入时会先补齐）。
(() => {
  if (window.__xlTr) return;
  if (typeof xlTrCfg !== 'function' || typeof xlMkResolve !== 'function') return; // 依赖未加载（由后台补注入后会再次注入本脚本），不要先占位
  window.__xlTr = true;
  const isTop = window === window.top;
  const ATTRS = ['placeholder', 'title', 'alt'];
  const ATTR_SEL = ATTRS.map((a) => `[${a}]`).join(',');
  const MAX_ITEMS = 40;   // 每次请求最多段数（后台会合并成一次批量请求）
  const MAX_CHARS = 3000; // 每次请求最多字符数
  const FIRST_ITEMS = 12; // 第一批更小，让屏幕内的文字最先出现
  const FIRST_CHARS = 1200;
  const WORKERS = 4;
  const LAZY_MARGIN = '1500px 0px'; // 视口外这个距离以内的内容提前翻译；更远的等滚动到附近再翻译
  const RETRY_PASSES = 2; // 有失败的段落时，自动再补翻的轮数
  const SLICE_MS = 16;    // 扫描页面时每连续工作这么久就让出一次主线程
  const MAX_TAGS = 30;    // 一个段落里行内元素超过这么多（比如每个词一个 <span>）就不用标签模式，当作纯文字
  const TAG_MIN_FAILS = 6; // 标签校验失败至少这么多次，且失败数超过成功数的两倍，本页就关掉标签模式

  let state = 'idle'; // idle | busy | done
  let target = '';
  let done = new WeakSet();        // 已翻译（或已显示译文）的节点，避免重复翻译
  const records = new Set();       // 写回页面的记录：{ container, tr, marks, undo }，恢复原文时逐个撤销
  const attrOrig = new Map();      // Element -> { 属性名: 原值 }
  let origTitle = null;
  const cache = new Map();         // 原文 -> 译文（同一页面内去重，恢复后再翻译无需联网）
  const TR_TAG = 'xl-tr';
  let trCfg = xlTrCfg({});
  let skipLangs = new Set();       // 设置里「不翻译的语言」
  let tagMode = true;              // 是否把行内元素序列化成标签一起翻译（服务商总是弄坏标签时本页自动关闭）
  const tagStats = { ok: 0, bad: 0 };
  const trStyles = new Map();      // 根节点（document / ShadowRoot）-> 译文样式元素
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

  /* ---------- 语言：已经是目标语言的段落不翻译 ---------- */
  const isTargetText = (s) => xlIsTargetText(s, target);

  // 浏览器自带的语言检测（离线，不需要权限）。太短的文字不可靠，不检测；结果不够确定返回 ''
  const langCache = new Map();
  function detectLang(text) {
    const key = text.slice(0, 300);
    let p = langCache.get(key);
    if (!p) {
      p = new Promise((resolve) => {
        try {
          chrome.i18n.detectLanguage(key, (r) => {
            const top = r && r.isReliable && r.languages && r.languages[0];
            resolve(top && top.percentage >= 70 ? xlLangBase(top.language) : '');
          });
        } catch (e) {
          resolve('');
        }
      });
      langCache.set(key, p);
      if (langCache.size > 3000) langCache.delete(langCache.keys().next().value);
    }
    return p;
  }

  // force：用户指定翻译这一段，不受「不翻译的语言」限制（但已经是目标语言的仍然不翻）
  async function isSkipText(core, force) {
    if (isTargetText(core)) return true;
    if (((core.match(/\p{L}/gu) || []).length) < 24) return false;
    const lang = await detectLang(core);
    if (!lang) return false;
    if (lang === xlLangBase(target)) return true;
    return !force && skipLangs.has(lang);
  }

  async function filterSkip(items, force) {
    await Promise.all(items.map(async (it) => void (it.skip = await isSkipText(it.core, force))));
    return items.filter((it) => !it.skip);
  }

  /* ---------- 译文显示设置 ---------- */
  async function loadTr() {
    try {
      const r = await chrome.storage.sync.get([...XL_TR_KEYS, 'trSkipLangs']);
      trCfg = xlTrCfg(r);
      skipLangs = new Set((Array.isArray(r.trSkipLangs) ? r.trSkipLangs : []).map(xlLangBase).filter(Boolean));
      refreshTrStyles(); // 样式调整后已显示的译文立即生效
    } catch (e) {}
  }
  try {
    loadTr();
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && (XL_TR_KEYS.some((k) => k in c) || 'trSkipLangs' in c)) loadTr();
      if (area === 'local' && ('trServices' in c || 'aiCfg' in c || 'mtransCfg' in c)) cache.clear(); // 换了翻译服务 / 模型 / 提示词：本页缓存的旧译文作废
    });
  } catch (e) {}

  // 译文样式要放进译文所在的树：Shadow DOM 里的译文吃不到页面的样式表
  function ensureTrStyle(root) {
    const r = root && root.nodeType === 11 ? root : document;
    let el = trStyles.get(r);
    if (!el || !el.isConnected) {
      el = document.createElement('style');
      el.className = 'xl-tr-style';
      (r === document ? document.head || document.documentElement : r).appendChild(el);
      trStyles.set(r, el);
    }
    el.textContent = xlTrCss(trCfg, TR_TAG);
  }
  function refreshTrStyles() {
    for (const el of trStyles.values()) if (el.isConnected) el.textContent = xlTrCss(trCfg, TR_TAG);
  }
  // 某个根节点里已经没有译文块了：把它的样式也拿掉（撤销单个段落的译文后不留残留）
  function pruneTrStyles() {
    for (const [root, el] of [...trStyles]) {
      const inUse = [...records].some((r) => r.tr && r.tr.isConnected && r.tr.getRootNode() === root);
      if (!inUse) {
        el.remove();
        trStyles.delete(root);
      }
    }
  }
  function removeTrStyles() {
    for (const el of trStyles.values()) el.remove();
    trStyles.clear();
  }

  /* ---------- 页面结构：元素分类 ---------- */
  const SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|IFRAME|FRAME|OBJECT|EMBED|CANVAS|AUDIO|VIDEO|MAP|HEAD|META|LINK|TITLE|XL-TR|PRE)$/;
  const ATOM_TAGS = /^(CODE|KBD|SAMP|SVG|MATH|IMG|PICTURE|INPUT|WBR)$/; // 行内时是「原子」：不翻译，原样留在原位
  const ATOM_SEL = '[translate="no"],.notranslate,.katex,.katex-display,mjx-container,.MathJax,.MathJax_Preview';
  const EDIT_SEL = '[contenteditable=""],[contenteditable="true"]';
  const PARA_TAGS = /^(P|BLOCKQUOTE|H[1-6]|FIGCAPTION)$/;          // 一定当作段落
  const CELL_TAGS = /^(LI|TD|TH|DD|DT|SUMMARY|CAPTION)$/;          // 够长才当作段落（短的多是导航、标签）

  // chrome.dom 能读到 closed 的 Shadow Root；没有就退回 open 的。只对自定义元素用前者（框架的封闭影子根几乎都挂在自定义元素上）
  const shadowOf = (el) => {
    try {
      return (el.localName.includes('-') && chrome.dom && chrome.dom.openOrClosedShadowRoot && chrome.dom.openOrClosedShadowRoot(el)) || el.shadowRoot || null;
    } catch (e) {
      return el.shadowRoot || null;
    }
  };
  const newCtx = () => ({ disp: new Map(), safe: new Map(), roots: new Set(), t0: performance.now(), n: 0 });
  const displayOf = (el, ctx) => {
    let d = ctx.disp.get(el);
    if (d === undefined) ctx.disp.set(el, (d = getComputedStyle(el).display));
    return d;
  };
  const isInlineDisplay = (d) => /^(inline|ruby.*)$/.test(d);

  // skip 完全忽略 / br 换行 / atom 原子 / inline 行内 / block 块级（包括 display:none 和 contents：照样往里找，隐藏的内容显示时才会被翻译）
  function classify(el, ctx) {
    const tag = el.tagName.toUpperCase();
    if (SKIP_TAGS.test(tag) || el.matches(EDIT_SEL)) return 'skip';
    if (tag === 'BR') return 'br';
    const inline = isInlineDisplay(displayOf(el, ctx));
    if (ATOM_TAGS.test(tag) || el.matches(ATOM_SEL)) return inline ? 'atom' : 'skip'; // 块级的代码块、公式整个跳过
    return inline ? 'inline' : 'block';
  }

  // 行内元素里面如果有块级后代（<a><div>…</div></a>）或影子根，不能当作行内处理，整个元素按块处理
  function inlineSafe(el, ctx) {
    let v = ctx.safe.get(el);
    if (v !== undefined) return v;
    v = !shadowOf(el);
    if (v && el.childElementCount) {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
      for (let d = w.nextNode(), n = 0; d; d = w.nextNode(), n++) {
        const c = classify(d, ctx);
        if (c === 'block' || shadowOf(d) || n > 400) {
          v = false;
          break;
        }
      }
    }
    ctx.safe.set(el, v);
    return v;
  }

  // 一段里的各个部分：文字节点 | { el, atom: true } 原子 | { el, items } 带文字的行内元素（链接、加粗…）
  function levelParts(parent, ctx) {
    const items = [];
    for (const n of parent.childNodes) {
      if (n.nodeType === 3) items.push(n);
      else if (n.nodeType === 1) {
        const c = classify(n, ctx);
        if (c === 'inline' && inlineSafe(n, ctx) && hasLetter(n.textContent)) items.push({ el: n, items: levelParts(n, ctx) });
        else items.push({ el: n, atom: true });
      }
    }
    return items;
  }

  const flatText = (items) => items.map((it) => (it.nodeType === 3 ? it.nodeValue : it.atom ? (it.el.tagName === 'BR' ? ' ' : '') : flatText(it.items))).join('');

  // 序列化成带标签的字符串（行内元素 → <bN>…</bN>，原子 → <bN></bN>，文字转义）。段落里没有任何元素时返回 null（纯文字）。
  // 元素太多时也返回 null（并标记 degraded）：几十个标签的句子翻译服务很难原样保留
  function serialize(unit) {
    if (unit.items.every((it) => it.nodeType === 3)) return null;
    let id = 0;
    const spec = {};
    const els = {};
    const ser = (items) =>
      items
        .map((it) => {
          if (it.nodeType === 3) return xlMkEscape(it.nodeValue.replace(/\s+/g, ' '));
          const k = id++;
          els[k] = it;
          spec[k] = { atom: !!it.atom };
          return it.atom ? `<b${k}></b${k}>` : `<b${k}>${ser(it.items)}</b${k}>`;
        })
        .join('');
    const key = ser(unit.items).replace(/^\s+|\s+$/g, '');
    if (id > MAX_TAGS) {
      unit.degraded = true;
      return null;
    }
    return { key, spec, els };
  }

  // 能否在该块内部插入一块译文而不破坏布局：只接受普通的块、列表项、单元格；
  // 弹性/网格容器里多插一个子元素会打乱排列。force 为 true 时（用户指定翻译这一段）不限制长度
  // len：同一个容器里所有单元的文字总长度（一个块里用 <br> 分成几段时，按整块判断，不要有的在下方、有的被替换）
  function quoteOk(unit, ctx, force, len) {
    const c = unit.container;
    const el = c.nodeType === 11 ? c.host : c;
    if (el === document.body || el === document.documentElement) return false;
    if (c.nodeType !== 11 && !/^(block|list-item|table-cell|flow-root)$/.test(displayOf(c, ctx))) return false;
    if (force || PARA_TAGS.test(el.tagName)) return true;
    return len >= (CELL_TAGS.test(el.tagName) ? 24 : 50);
  }

  /* ---------- 收集翻译单元 ---------- */
  let yielding = null;
  const tickYield = () => (yielding ||= new Promise((r) => setTimeout(r, 0)).then(() => void (yielding = null)));
  const slice = async (ctx) => {
    if (++ctx.n % 200 === 0 && performance.now() - ctx.t0 > SLICE_MS) {
      await tickYield();
      ctx.t0 = performance.now();
    }
  };

  // 扫描一个容器（元素或 Shadow Root）：把相邻的行内内容切成一个个单元，遇到块级子元素就收尾并往里递归。
  // 连续两个以上的 <br> 是段落分隔；单个 <br> 留在段落里当作原子
  async function scanContainer(container, ctx, out, force, deep) {
    const kids = Array.from(container.childNodes); // 快照：让出主线程期间页面可能改动
    const mine = []; // 这个容器自己的单元（不含往里递归的）
    let cur = null;
    const endRun = () => {
      if (cur && cur.anyText) addUnit(container, cur, mine);
      cur = null;
    };
    const open = () => (cur ||= { items: [], nodes: [], anyText: false });
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      await slice(ctx);
      if (n.nodeType === 3) {
        const r = open();
        r.items.push(n);
        r.nodes.push(n);
        if (hasLetter(n.nodeValue)) r.anyText = true;
        continue;
      }
      if (n.nodeType !== 1) continue;
      const cls = classify(n, ctx);
      if (cls === 'br') {
        let j = i + 1;
        let count = 1;
        for (; j < kids.length; j++) {
          const m = kids[j];
          if (m.nodeType === 8 || (m.nodeType === 3 && !m.nodeValue.trim())) continue;
          if (m.nodeType === 1 && m.tagName === 'BR') count++;
          else break;
        }
        if (count >= 2) {
          endRun();
          i = j - 1;
        } else {
          const r = open();
          r.items.push({ el: n, atom: true });
          r.nodes.push(n);
        }
        continue;
      }
      if (cls === 'atom') {
        const r = open();
        r.items.push({ el: n, atom: true });
        r.nodes.push(n);
        continue;
      }
      if (cls === 'inline' && inlineSafe(n, ctx)) {
        const r = open();
        if (hasLetter(n.textContent)) {
          r.items.push({ el: n, items: levelParts(n, ctx) });
          r.anyText = true;
        } else r.items.push({ el: n, atom: true });
        r.nodes.push(n);
        continue;
      }
      // 块级（或含块级后代 / 影子根的行内元素）：当前单元到此为止，往里递归
      endRun();
      if (cls === 'skip' || !deep) continue;
      await scanContainer(n, ctx, out, force, true);
      const sr = shadowOf(n);
      if (sr) {
        ctx.roots.add(sr);
        await scanContainer(sr, ctx, out, force, true);
      }
    }
    endRun();
    const total = mine.reduce((n, u) => n + u.core.length, 0);
    for (const u of mine) u.below = trCfg.mode === 'below' && quoteOk(u, ctx, force, total);
    out.push(...mine);
  }

  function addUnit(container, cur, mine) {
    if (cur.nodes.some((n) => done.has(n))) return; // 已经处理过
    const unit = { kind: 'u', container, items: cur.items, nodes: cur.nodes, first: cur.nodes[0], last: cur.nodes[cur.nodes.length - 1] };
    unit.core = flatText(unit.items).replace(/\s+/g, ' ').trim();
    if (!unit.core || !hasLetter(unit.core) || isTargetText(unit.core)) return;
    const s = tagMode ? serialize(unit) : null;
    if (!tagMode && !unit.items.every((it) => it.nodeType === 3)) unit.degraded = true;
    unit.spec = s && s.spec;
    unit.els = s && s.els;
    unit.key = s ? s.key : unit.core;
    unit.tagged = !!s;
    mine.push(unit);
  }

  // 一个文字节点（降级时按节点逐个翻译用）
  function textPiece(n) {
    if (done.has(n) || !n.isConnected) return null;
    const v = n.nodeValue;
    if (!hasLetter(v)) return null;
    const core = v.trim();
    if (isTargetText(core)) return null;
    const lead = v.slice(0, v.indexOf(core));
    return { kind: 't', node: n, key: core, core, lead, trail: v.slice(lead.length + core.length) };
  }
  const unitPieces = (unit) => {
    const out = [];
    const walk = (items) => {
      for (const it of items) {
        if (it.nodeType === 3) {
          const p = textPiece(it);
          if (p) out.push(p);
        } else if (!it.atom) walk(it.items);
      }
    };
    walk(unit.items);
    return out;
  };

  function attrItems(el, out) {
    if (el.closest('script,style,noscript,textarea,code,pre,kbd,samp,svg,xl-tr,[translate="no"],.notranslate,[contenteditable=""],[contenteditable="true"]')) return;
    const rec = attrOrig.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || (rec && a in rec) || !hasLetter(v)) continue;
      const core = v.trim();
      if (!isTargetText(core)) out.push({ kind: 'a', el, attr: a, core, key: core });
    }
  }

  const trackRoots = (ctx) => {
    for (const r of ctx.roots) observeRoot(r);
  };

  // 整页：从 body 开始；replace 模式再加上 placeholder / title / alt 属性（含影子根里的）
  async function collectAll() {
    const ctx = newCtx();
    const out = [];
    await scanContainer(document.body || document.documentElement, ctx, out, false, true);
    if (trCfg.mode !== 'below') {
      for (const root of [document, ...ctx.roots]) for (const el of root.querySelectorAll(ATTR_SEL)) attrItems(el, out);
    }
    trackRoots(ctx);
    return out;
  }

  // 一个元素内的全部内容（段落翻译用）；force：不按长度筛选
  async function collectIn(el, force) {
    const ctx = newCtx();
    const out = [];
    await scanContainer(el, ctx, out, force, true);
    trackRoots(ctx);
    return out;
  }

  /* ---------- 写回页面 ---------- */
  const decode = xlDecode;
  const mark = (marks, ...nodes) => {
    for (const n of nodes) {
      done.add(n);
      marks.push(n);
    }
  };

  // 在原文之后插入译文块（保留原文模式）
  function insertTr(unit, fill) {
    const last = [...unit.nodes].reverse().find((n) => n.isConnected);
    if (!last || !last.parentNode) return false;
    const nx = last.nextSibling;
    if (nx && nx.nodeType === 1 && nx.localName === TR_TAG) nx.remove(); // 页面重新渲染了原文，上一次留下的译文块还在原地
    const tr = document.createElement(TR_TAG);
    fill(tr);
    last.after(tr);
    ensureTrStyle(last.getRootNode());
    const marks = [];
    mark(marks, ...unit.nodes);
    records.add({ container: unit.container, tr, marks, undo: () => tr.remove() });
    return true;
  }

  // 复制行内元素放进译文块（链接仍可点击）；去掉 id，避免和原文重复
  function cloneClean(el, deep) {
    const c = el.cloneNode(deep);
    if (c.removeAttribute) c.removeAttribute('id');
    if (c.querySelectorAll) for (const e of c.querySelectorAll('[id]')) e.removeAttribute('id');
    return c;
  }
  function buildClones(items, unit) {
    const out = [];
    for (const t of items) {
      if (t.text !== undefined) out.push(document.createTextNode(t.text));
      else {
        const o = unit.els[t.id];
        if (o.atom) out.push(cloneClean(o.el, true));
        else {
          const c = cloneClean(o.el, false);
          c.append(...buildClones(t.children, unit));
          out.push(c);
        }
      }
    }
    return out;
  }

  // 纯文字单元直接替换：第一个含文字的节点放整段译文，其余含文字的节点清空；空白节点不动
  function replacePlain(unit, text) {
    const live = unit.items.filter((n) => n.nodeType === 3 && n.isConnected && hasLetter(n.nodeValue));
    if (!live.length) return false;
    const vals = new Map();
    const marks = [];
    live.forEach((n, i) => {
      vals.set(n, n.nodeValue);
      if (i === 0) {
        const core = n.nodeValue.trim();
        const lead = n.nodeValue.slice(0, n.nodeValue.indexOf(core));
        n.nodeValue = lead + text + n.nodeValue.slice(lead.length + core.length);
      } else n.nodeValue = '';
    });
    mark(marks, ...unit.items);
    records.add({ container: unit.container, marks, undo: () => vals.forEach((v, n) => void (n.isConnected && (n.nodeValue = v))) });
    return true;
  }

  // 带标签的单元直接替换：复用原来的元素和文字节点，按译文的顺序重新排列。
  // 文字节点尽量复用（按顺序分配），元素原样移动；每一层都记下原来的子节点，恢复时精确还原
  function replaceTagged(unit, items) {
    const lastNode = [...unit.nodes].reverse().find((n) => n.isConnected);
    if (!lastNode || !lastNode.parentNode) return false;
    const parent = lastNode.parentNode;
    const vals = new Map();
    const levels = [];
    const marks = [];
    const emit = (orig, trans) => {
      const pool = orig.filter((it) => it.nodeType === 3);
      const out = [];
      for (const t of trans) {
        if (t.text !== undefined) {
          if (!t.text) continue;
          let node = pool.shift();
          if (node) {
            if (!vals.has(node)) vals.set(node, node.nodeValue);
            node.nodeValue = t.text;
          } else node = document.createTextNode(t.text);
          marks.push(node);
          out.push(node);
        } else {
          const o = unit.els[t.id];
          if (!o.atom) {
            const inner = emit(o.items, t.children);
            levels.push({ el: o.el, orig: Array.from(o.el.childNodes) });
            o.el.replaceChildren(...inner);
          }
          marks.push(o.el);
          out.push(o.el);
        }
      }
      return out;
    };
    const result = emit(unit.items, items);
    const ref = lastNode.nextSibling;
    const origTop = unit.nodes.filter((n) => n.parentNode === parent);
    // 保留原文首尾的空白
    const first = unit.items[0];
    const lastItem = unit.items[unit.items.length - 1];
    if (result[0] && result[0].nodeType === 3 && first.nodeType === 3) result[0].nodeValue = first.nodeValue.slice(0, first.nodeValue.length - first.nodeValue.trimStart().length) + result[0].nodeValue;
    const tail = result[result.length - 1];
    if (tail && tail.nodeType === 3 && lastItem.nodeType === 3) tail.nodeValue += lastItem.nodeValue.slice(lastItem.nodeValue.trimEnd().length);
    for (const n of origTop) n.remove();
    for (const n of result) parent.insertBefore(n, ref);
    mark(marks, ...unit.nodes);
    records.add({
      container: unit.container,
      marks,
      undo: () => {
        vals.forEach((v, n) => void (n.nodeValue = v));
        for (const L of levels) L.el.replaceChildren(...L.orig);
        for (const n of result) if (n.parentNode === parent) n.remove();
        const r2 = ref && ref.parentNode === parent ? ref : null;
        for (const n of origTop) parent.insertBefore(n, r2);
      },
    });
    return true;
  }

  // 译文写回一个单元。返回降级后要按文字节点补翻的项（标签校验没通过的替换模式单元）
  function applyUnit(it, raw, later) {
    const stale = it.nodes.some((n) => done.has(n)) || !it.nodes.some((n) => n.isConnected);
    if (stale) return;
    if (!it.tagged) {
      const t = decode(raw, it.core);
      if (it.below) insertTr(it, (tr) => void (tr.textContent = t)); // 用 textContent，译文里的 < > 不会被当作 HTML
      else if (it.degraded && !it.items.every((n) => n.nodeType === 3)) later.push(...unitPieces(it)); // 含元素但不能用标签：逐个文字节点翻
      else replacePlain(it, t);
      return;
    }
    const r = xlMkResolve(raw, it.spec);
    if (r.ok) {
      tagStats.ok++;
      if (it.below) insertTr(it, (tr) => tr.append(...buildClones(r.items, it)));
      else replaceTagged(it, r.items);
      return;
    }
    // 服务商弄坏了标签：不写残缺的译文
    tagStats.bad++;
    if (tagMode && tagStats.bad >= TAG_MIN_FAILS && tagStats.bad > tagStats.ok * 2) tagMode = false;
    if (it.below) insertTr(it, (tr) => void (tr.textContent = xlMkStrip(raw))); // 只显示文字，不要结构
    else later.push(...unitPieces(it));
  }

  function apply(it, raw, later) {
    if (state === 'idle' && !paraJobs) return; // 已恢复原文，丢弃迟到的结果
    if (it.kind === 'u') return applyUnit(it, raw, later);
    const t = decode(raw, it.core);
    if (it.kind === 't') {
      if (!it.node.isConnected || done.has(it.node)) return;
      const rec = { container: it.node.parentNode, marks: [], undo: () => {} };
      const old = it.node.nodeValue;
      it.node.nodeValue = it.lead + t + it.trail;
      mark(rec.marks, it.node);
      rec.undo = () => void (it.node.isConnected && (it.node.nodeValue = old));
      records.add(rec);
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

  /* ---------- 请求 ---------- */
  // 返回 { ok, translations, error }；后台未响应（如被浏览器回收）算暂时失败 soft，可重试；扩展被更新则要刷新页面
  const askFail = (e) =>
    /context invalidated/i.test((e && e.message) || '')
      ? { ok: false, error: '扩展已更新，请刷新页面后重试' }
      : { ok: false, soft: true, error: '后台无响应' };
  const ask = (msg) => chrome.runtime.sendMessage(msg).catch(askFail);
  // 翻译文字：先用浏览器内置 AI（已开启时），翻不了的交给后台的在线服务（见 shared.js 的 xlTranslateTexts）；markup：文字里带标签占位
  const askTr = (texts, markup) => xlTranslateTexts(texts, undefined, { markup: !!markup }).catch(askFail);

  // 取目标语言；变了就清空缓存
  async function refreshTarget() {
    const info = await ask({ type: XL_MSG.TRANSLATE_INFO });
    const t = (info && info.target) || '';
    if (t !== target) {
      cache.clear(); // 目标语言变了，旧缓存作废
      target = t;
    }
  }

  // 当前屏幕及上下半屏内的内容排前面，先翻译用户正在看的部分
  function rectOf(it) {
    if (it.kind === 'a') return it.el.getBoundingClientRect();
    const n = it.kind === 't' ? it.node : it.first;
    if (n.nodeType === 3) {
      const r = document.createRange();
      r.selectNodeContents(n);
      return r.getBoundingClientRect();
    }
    return n.getBoundingClientRect();
  }
  function prioritize(items) {
    const vh = innerHeight;
    const near = [];
    const far = [];
    for (const it of items) {
      const r = it.kind === 'title' ? { width: 1, height: 1, top: 0, bottom: 0 } : rectOf(it);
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

  // 返回空字符串表示全部成功，否则返回要显示的提示
  async function run(items, quiet) {
    // 相同文字只请求一次；缓存里有的直接写回
    const groups = new Map();
    for (const it of items) {
      const g = groups.get(it.key);
      g ? g.push(it) : groups.set(it.key, [it]);
    }
    const later = []; // 标签校验没通过、要退回按文字节点翻译的项
    const todoPlain = [];
    const todoTagged = [];
    for (const [key, g] of groups) {
      if (cache.has(key)) g.forEach((it) => apply(it, cache.get(key), later));
      else (g[0].tagged ? todoTagged : todoPlain).push(key);
    }

    let todo = [...todoPlain.map((k) => ({ k, markup: false })), ...todoTagged.map((k) => ({ k, markup: true }))];
    const total = todo.length;
    let finished = 0;
    let error = '';
    for (let pass = 0; todo.length && pass <= RETRY_PASSES; pass++) {
      if (pass) {
        if (!quiet) toast(`重试失败的 ${todo.length} 段…`, 0);
        await sleep(1000 * pass);
      }
      const failed = [];
      let fatal = '';
      // 带标签的和普通的分开请求：后台要按不同的模式（HTML / 标签保留）调用翻译服务
      const jobs = [false, true].flatMap((markup) => toBatches(todo.filter((x) => x.markup === markup).map((x) => x.k)).map((texts) => ({ texts, markup })));
      let next = 0;
      const worker = async () => {
        while (next < jobs.length && !fatal) {
          const { texts, markup } = jobs[next++];
          const r = await askTr(texts, markup);
          if (!r || !r.ok) {
            if (r && r.soft) {
              failed.push(...texts.map((k) => ({ k, markup })));
              error = r.error;
              continue;
            }
            fatal = (r && r.error) || '无响应'; // 设置有误、未授权等，重试没有意义
            return;
          }
          if (r.error) error = r.error;
          texts.forEach((k, i) => {
            const t = r.translations[i];
            if (typeof t !== 'string') return failed.push({ k, markup });
            cache.set(k, t);
            groups.get(k).forEach((it) => apply(it, t, later));
            finished++;
          });
          if (!quiet) toast(`翻译中… ${finished}/${total}`, 0);
        }
      };
      await Promise.all(Array.from({ length: Math.min(WORKERS, jobs.length) }, worker));
      if (fatal) return `翻译失败：${fatal}`;
      todo = failed;
    }
    let message = todo.length ? `部分内容翻译失败（${todo.length} 段）${error ? '：' + error : ''}` : '';
    if (later.length) message = (await run(later, quiet)) || message; // 降级的补翻一次（都是纯文字，不会再降级）
    return message;
  }

  /* ---------- 动态内容：翻译完成后，新插入的节点自动翻译 ---------- */
  let observer = null;
  let flushTimer = 0;
  const pending = new Set();
  const watched = new Set(); // 已经观察的影子根

  // 新增节点要重新扫描的范围：文字和行内元素扫描它们所在的块（只扫这一层），块级元素扫描整个子树
  function scopeOf(n) {
    if (n.nodeType === 1 && (n.localName === TR_TAG || n.closest(TR_TAG))) return null; // 我们自己插入的译文
    if (n.nodeType === 3 && n.parentElement && n.parentElement.closest(TR_TAG)) return null;
    const ctx = newCtx();
    if (n.nodeType === 1 && classify(n, ctx) === 'block') return { container: n, deep: true };
    let p = n.parentNode;
    while (p && p.nodeType === 1 && p !== document.body && p !== document.documentElement && classify(p, ctx) !== 'block') p = p.parentNode;
    return p ? { container: p, deep: false } : null;
  }

  async function flush() {
    flushTimer = 0;
    if (state !== 'done') return;
    const roots = [...pending];
    pending.clear();
    const scopes = new Map();
    for (const n of roots) {
      if (!n.isConnected) continue;
      const s = scopeOf(n);
      if (s) scopes.set(s.container, scopes.get(s.container) || s.deep);
    }
    const ctx = newCtx();
    const items = [];
    for (const [container, deep] of scopes) await scanContainer(container, ctx, items, false, deep);
    if (trCfg.mode !== 'below') for (const [container] of scopes) if (container.nodeType === 1) for (const el of container.querySelectorAll(ATTR_SEL)) attrItems(el, items);
    trackRoots(ctx);
    const todo = await filterSkip(items, false);
    if (state === 'done' && todo.length) await run(todo, true); // 静默执行，失败不打扰
  }

  const OBS = { childList: true, subtree: true };
  function observeRoot(root) {
    if (watched.has(root)) return;
    watched.add(root);
    if (observer) observer.observe(root, OBS);
  }

  function watch() {
    if (observer || !document.body) return;
    observer = new MutationObserver((muts) => {
      for (const r of muts) {
        for (const n of r.addedNodes) if (n.nodeType === 1 || n.nodeType === 3) pending.add(n);
      }
      if (pending.size && !flushTimer) flushTimer = setTimeout(flush, 400);
    });
    observer.observe(document.body, OBS);
    for (const r of watched) observer.observe(r, OBS);
  }

  function unwatch() {
    observer && observer.disconnect();
    observer = null;
    watched.clear();
    clearTimeout(flushTimer);
    flushTimer = 0;
    pending.clear();
  }

  /* ---------- 懒翻译：视口附近的先翻译，远处的内容滚动到附近再翻译 ---------- */
  // 长页面不必一次翻完：首屏更快完成，没看到的部分也不浪费请求；隐藏的内容（如未展开的标签页）显示时才翻译
  let lazyIO = null;
  const lazyMap = new Map(); // 元素 -> 待翻译项

  // 项目对应的页面元素（用来判断是否在可视区域附近）；display:contents 的元素没有自己的盒子，观察不到，要往上找
  const itEl = (it) => {
    if (it.kind === 'a') return it.el;
    const n = it.kind === 't' ? it.node : it.first;
    let el = n.nodeType === 3 ? n.parentElement || (n.getRootNode().host || null) : n;
    while (el && el.parentElement && getComputedStyle(el).display === 'contents') el = el.parentElement;
    return el || document.body;
  };

  // 排队期间页面可能已经变化，翻译前再确认一次
  const stillValid = (it) => {
    if (it.kind === 'u') return it.nodes.some((n) => n.isConnected) && !it.nodes.some((n) => done.has(n)) && flatText(it.items).replace(/\s+/g, ' ').trim() === it.core;
    if (it.kind === 't') return it.node.isConnected && !done.has(it.node) && it.node.nodeValue.trim() === it.core;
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
  function undoRecord(r) {
    r.undo();
    records.delete(r);
    for (const n of r.marks) done.delete(n);
    pruneTrStyles();
  }

  function restore() {
    state = 'idle';
    cancelLazy();
    unwatch();
    for (const r of [...records]) undoRecord(r);
    for (const [el, rec] of attrOrig) for (const a of Object.keys(rec)) el.setAttribute(a, rec[a]);
    if (origTitle !== null) document.title = origTitle;
    attrOrig.clear();
    origTitle = null;
    done = new WeakSet();
    removeTrStyles();
    tagMode = true; // 下一次翻译重新试一次标签模式
    tagStats.ok = tagStats.bad = 0;
    toast('已恢复原文');
  }

  /* ---------- 入口 ---------- */
  async function toggle() {
    if (state === 'busy') return;
    if (state === 'done') return restore();
    state = 'busy';
    toast('正在翻译…', 0);

    await Promise.all([refreshTarget(), loadTr()]);

    const items = await filterSkip(await collectAll(), false);
    const { near, far } = prioritize(items);
    // 保留原文模式下不改页面标题和 placeholder / alt 等属性，原文原样保留
    if (trCfg.mode !== 'below' && isTop && hasLetter(document.title) && !(await isSkipText(document.title.trim(), false))) {
      near.unshift({ kind: 'title', core: document.title.trim(), key: document.title.trim() });
    }
    if (!near.length && !far.length) {
      state = 'idle';
      return toast('没有可翻译的文字');
    }

    const message = await run(near, false); // 先翻译视口附近的内容
    const changed = records.size || attrOrig.size || origTitle !== null;
    state = changed || (far.length && !message) ? 'done' : 'idle';
    if (state === 'done') {
      watch();
      defer(far); // 其余内容滚动到附近时再翻译
    }
    toast(message || '翻译完成（再次点击菜单可恢复原文）', message ? 5000 : 2200);
  }

  /* ---------- 快捷键：翻译鼠标所在的段落 ---------- */
  const mouse = window.xlMouse || { x: 0, y: 0, inside: false }; // 由 content.js 记录

  // 从元素向上找到所在的块级元素（段落）
  function blockOf(el) {
    while (el && el !== document.body && el !== document.documentElement && isInlineDisplay(getComputedStyle(el).display)) el = el.parentElement;
    return el;
  }

  function hitText(n, x, y) {
    const r = document.createRange();
    r.selectNodeContents(n);
    return [...r.getClientRects()].some((b) => x >= b.left - 2 && x <= b.right + 2 && y >= b.top - 2 && y <= b.bottom + 2);
  }

  // 鼠标下的元素；在开放的影子根里要一层层往里找（document.elementFromPoint 只会返回宿主）
  function deepElementAt(x, y) {
    let el = document.elementFromPoint(x, y);
    for (let i = 0; el && i < 8; i++) {
      const sr = shadowOf(el);
      const inner = sr && sr.elementFromPoint && sr.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  function paragraphAt(x, y) {
    const el = deepElementAt(x, y);
    if (!el || /^(IFRAME|FRAME|HTML|BODY)$/.test(el.tagName)) return null; // 在子框架上时由子框架自己处理
    // 优先用鼠标正下方的文字节点定位，避免落在包着多个段落的大容器上
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    const c = range && range.startContainer;
    const base = c && c.nodeType === 3 && el.contains(c) && hitText(c, x, y) ? c.parentElement : el;
    return blockOf(base);
  }

  const hostOf = (c) => (c.nodeType === 11 ? c.host : c);

  async function translateParagraph() {
    if (!mouse.inside || state === 'busy') return;
    const el = paragraphAt(mouse.x, mouse.y);
    if (!el || paraRunning.has(el)) return;

    // 该段已翻译：恢复原文（鼠标在译文块上时，恢复它所属的那一段）
    const trEl = el.closest(TR_TAG);
    const owner = trEl && [...records].find((r) => r.tr === trEl);
    if (owner) return undoRecord(owner);
    const mine = [...records].filter((r) => el.contains(hostOf(r.container)));
    if (mine.length) return mine.forEach(undoRecord);

    paraRunning.add(el);
    paraJobs++;
    try {
      await Promise.all([refreshTarget(), loadTr()]);
      // 用户指定翻译这一段，所以保留原文模式下不再按长度筛选（force）
      const items = await filterSkip(await collectIn(el, true), true);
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

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === XL_MSG.TRANSLATE_TOGGLE) toggle();
    else if (msg.type === XL_MSG.TRANSLATE_START) {
      if (state === 'idle') toggle(); // 自动翻译：已经翻译过 / 正在翻译时不动，也不会把已翻译的页面恢复成原文
    } else if (msg.type === XL_MSG.TRANSLATE_PARA) {
      // 有框选文字时和右键菜单的「翻译」一致：在选区旁弹出译文气泡；没有选区才翻译鼠标所在的段落
      const sel = String(getSelection() || '').trim();
      if (sel) translateSelection(sel);
      else translateParagraph();
    }
    else if (msg.type === XL_MSG.TRANSLATE_SELECTION) translateSelection(msg.text);
  });
})();
