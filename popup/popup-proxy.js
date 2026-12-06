// 弹出菜单「代理」标签页：切换模式、选择默认出口、测试域名命中哪条规则；
// 页面检测：RSS 订阅源、加载失败 / 被其他扩展拦截的请求、解除右键 / 复制限制
// 依赖 shared.js、proxy-core.js（popup.html 已加载）；设置保存在 storage.local 的 proxyCfg，应用由后台完成
(() => {
  const segBtns = [...document.querySelectorAll('#px-seg .chip')];
  const sel = $('px-srv');
  const hostIn = $('px-host');
  const res = $('px-res');
  const tag = $('px-tag');
  const st = $('px-st');

  let cfg = xlProxyCfg();
  let geo = { site: {}, ip: {} };
  let compiled = null; // 设置没变时复用编译结果，输入域名时不用重复生成
  let geoReady = null;
  let testSeq = 0;
  // 规则库可能有几 MB：打开弹窗时不读，第一次需要编译规则（测试域名、页面检测）时才读
  const loadGeo = () =>
    (geoReady ||= chrome.storage.local
      .get('proxyGeo')
      .then((r) => {
        const g = r.proxyGeo || {};
        geo = { site: g.site || {}, ip: g.ip || {} };
        compiled = null;
      })
      .catch(() => {}));
  let busy = false;

  const servers = () => xlParseServers(cfg.servers).list;

  function status(text, err) {
    st.textContent = text || '';
    st.classList.toggle('err', !!err);
  }

  function draw() {
    const srvs = servers();
    segBtns.forEach((b) => {
      b.classList.toggle('on', b.dataset.v === cfg.mode);
      b.setAttribute('aria-checked', String(b.dataset.v === cfg.mode));
    });
    sel.innerHTML = '';
    for (const s of srvs) {
      const o = document.createElement('option');
      o.value = o.textContent = s.name;
      sel.append(o);
    }
    if (srvs.length) sel.value = srvs[Math.max(0, srvs.findIndex((s) => s.name === cfg.active))].name;
    $('px-srvbox').hidden = !srvs.length;
  }

  function line(cls, text) {
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = text;
    return d;
  }

  async function test() {
    const my = ++testSeq; // 连续输入时只显示最后一次的结果
    res.textContent = '';
    tag.textContent = tag.title = '';
    tag.className = '';
    const raw = hostIn.value;
    if (!raw.trim()) return;
    await loadGeo();
    if (my !== testSeq) return;
    if (!compiled) compiled = xlProxyCompile(cfg, geo);
    const c = compiled;
    if (c.errors.length) return res.append(line('r3', c.errors[0]));

    const [first, ip = ''] = raw.trim().split(/\s+/); // 域名后面可以再写一个该域名解析到的 IP
    const host = xlNormHost(first);
    const r = xlProxyLookup(cfg, c, host, ip);

    // 输入框右侧只显示：直连 / 代理 · 出口名 + 命中第几行（不显示规则内容）
    let txt = r.label;
    if (r.n > 0) txt += ` · 第 ${r.n} 行`;
    else if (r.n < 0) txt += ' · 内置规则';
    else if (r.line) txt += ` · 第 ${r.line} 行`;
    else if (cfg.mode !== 'global') txt += ' · 默认';
    tag.textContent = tag.title = txt;
    tag.className = r.tok === 'B' ? 'block' : r.tok[0] === 'P' ? 'proxy' : '';
    if (cfg.mode === 'off') res.append(line('r3', '代理已关闭，以上为按规则的模拟结果'));
    for (const w of c.warnings) res.append(line('r3', w));
  }

  // 刷新当前标签页（仅普通网页）：切换代理服务器后，页面要重新走新的出口才有意义
  async function reloadActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:/i.test(tab.url || '')) return false;
    await chrome.tabs.reload(tab.id);
    return true;
  }

  // 保存并让后台应用；失败时显示原因。reload 为 true 时，应用成功后刷新当前页面
  async function commit(patch, reload = false) {
    if (busy) return;
    busy = true;
    cfg = xlProxyCfg({ ...cfg, ...patch });
    compiled = null;
    draw();
    test();
    status('正在应用…');
    try {
      await chrome.storage.local.set({ proxyCfg: cfg });
      const r = await chrome.runtime.sendMessage({ type: XL_MSG.PROXY_APPLY });
      if (!r || !r.ok) status('未应用：' + ((r && r.errors && r.errors[0]) || '未知错误'), true);
      else if (cfg.mode !== 'off' && r.control && r.control !== 'controlled_by_this_extension') status('代理被其他扩展或策略控制，未生效', true);
      else {
        const reloaded = reload && cfg.mode !== 'off' && (await reloadActiveTab().catch(() => false));
        if (r.warnings && r.warnings.length) status('已应用，但' + r.warnings[0]);
        else if (reloaded) status('已切换代理服务器，并刷新当前页面');
        else status({ off: '代理已关闭', rules: '规则模式已启用', global: '全局代理已启用' }[cfg.mode]);
      }
    } catch (e) {
      status('应用失败：' + e.message, true);
    }
    busy = false;
  }

  segBtns.forEach((b) => (b.onclick = () => b.dataset.v !== cfg.mode && commit({ mode: b.dataset.v })));
  sel.onchange = () => commit({ active: sel.value }, true); // 切换服务器后自动刷新当前页面
  hostIn.addEventListener('input', test);

  /* ---------- 加载失败的域名：刷新当前页面，列出有资源没加载成功的域名（同一域名只算一个），点一下复制域名 ---------- */
  const ORIGINS = ['http://*/*', 'https://*/*'];
  const TYPES = { main_frame: '文档', sub_frame: '框架', stylesheet: '样式', script: '脚本', image: '图片', font: '字体', object: '对象', xmlhttprequest: '请求', ping: '上报', csp_report: '上报', media: '媒体', websocket: 'WebSocket', other: '其他' };
  const ERRS = {
    CONNECTION_RESET: '连接被重置', CONNECTION_REFUSED: '连接被拒绝', CONNECTION_TIMED_OUT: '连接超时', TIMED_OUT: '请求超时',
    CONNECTION_CLOSED: '连接被关闭', NAME_NOT_RESOLVED: '域名无法解析', EMPTY_RESPONSE: '服务器没有返回数据',
    INTERNET_DISCONNECTED: '网络已断开', ADDRESS_UNREACHABLE: '地址不可达', NETWORK_CHANGED: '网络发生变化',
    PROXY_CONNECTION_FAILED: '代理连接失败', TUNNEL_CONNECTION_FAILED: '代理隧道失败', SSL_PROTOCOL_ERROR: 'SSL 协议错误',
    CERT_AUTHORITY_INVALID: '证书不受信任', CERT_COMMON_NAME_INVALID: '证书域名不匹配', CERT_DATE_INVALID: '证书已过期',
    BLOCKED_BY_ORB: '跨域读取被浏览器拦截', BLOCKED_BY_RESPONSE: '被响应头策略拦截',
    HTTP2_PROTOCOL_ERROR: 'HTTP/2 协议错误', QUIC_PROTOCOL_ERROR: 'QUIC 协议错误', CONTENT_LENGTH_MISMATCH: '内容长度不符',
    INCOMPLETE_CHUNKED_ENCODING: '传输中断', ACCESS_DENIED: '访问被拒绝', FAILED: '加载失败',
  };
  const pbGo = $('pb-go');
  const pbCopy = $('pb-copy');
  const pbSum = $('pb-sum');
  const pbList = $('pb-list');
  const pbNote = $('pb-note');
  let pbBusy = false;
  let pbHosts = [];

  function pbMsg(text, cls) {
    pbSum.textContent = text || '';
    pbSum.className = cls || '';
  }

  function pbClear() {
    pbList.textContent = '';
    pbNote.textContent = '';
    pbCopy.hidden = true;
    pbHosts = [];
  }

  // 失败原因：HTTP 状态码原样显示；网络错误显示中文说明 + 原始代码
  function pbReason(r) {
    if (r.startsWith('HTTP ')) return r;
    const code = r.replace(/^ERR_/, '');
    return ERRS[code] ? `${ERRS[code]}（${code}）` : code;
  }

  // 该域名按当前规则走哪里（没有 IP，涉及 GEOIP / IP-CIDR 的结果带 ~ 表示仅供参考）
  function pbRoute(host) {
    if (cfg.mode === 'off') return { text: '', rough: false };
    if (!compiled) compiled = xlProxyCompile(cfg, geo);
    if (compiled.errors.length) return { text: '', rough: false };
    const r = xlProxyLookup(cfg, compiled, host, '');
    return { text: r.label, rough: r.rough };
  }

  function pbCopyText(text, row, done = '已复制域名') {
    navigator.clipboard.writeText(text).then(() => {
      if (!row) return;
      const m = row.querySelector('.pbm');
      const old = m.textContent;
      row.classList.add('copied');
      m.textContent = done;
      setTimeout(() => {
        row.classList.remove('copied');
        m.textContent = old;
      }, 1000);
    }).catch(() => {});
  }

  function pbRender(rec) {
    pbClear();
    if (!rec || !rec.total) return 0;
    const all = Object.entries(rec.hosts || {});
    const failed = all.filter(([, h]) => h.fail > 0).sort((a, b) => b[1].fail - a[1].fail || a[0].localeCompare(b[0]));
    const blocked = rec.blocked || [];
    let rough = false;
    let proxyErr = false;
    for (const [host, h] of failed) {
      const r = pbRoute(host);
      rough = rough || r.rough;
      const reasons = Object.entries(h.reasons).sort((a, b) => b[1] - a[1]);
      if (reasons.some(([k]) => /PROXY|TUNNEL/.test(k))) proxyErr = true;
      const types = [...new Set(Object.keys(h.types).map((t) => TYPES[t] || t))].slice(0, 3).join('、');
      const total = h.ok + h.fail + h.blocked;
      const why = reasons.slice(0, 2).map(([k, n]) => pbReason(k) + (n > 1 ? ` ×${n}` : '')).join('，') + (reasons.length > 2 ? ` 等 ${reasons.length} 种` : '');

      const row = document.createElement('div');
      row.className = 'pbr bad';
      const ic = document.createElement('span');
      ic.className = 'pbi bad';
      ic.textContent = '✗';
      const nm = document.createElement('span');
      nm.className = 'pbn';
      nm.textContent = nm.title = host;
      const mt = document.createElement('span');
      mt.className = 'pbm';
      mt.textContent = [`失败 ${h.fail}/${total}`, why, types, r.text && r.text + (r.rough ? '~' : '')].filter(Boolean).join(' · ');
      mt.title = mt.textContent;
      row.append(ic, nm, mt);
      row.onclick = () => pbCopyText(host, row);
      pbList.append(row);
    }
    // 被其他扩展拦截的请求：列出具体网址，点一项复制网址
    for (const b of blocked) {
      const row = document.createElement('div');
      row.className = 'pbr bad';
      const ic = document.createElement('span');
      ic.className = 'pbi bad';
      ic.textContent = '⊘';
      const nm = document.createElement('span');
      nm.className = 'pbn';
      nm.textContent = nm.title = b.url;
      const mt = document.createElement('span');
      mt.className = 'pbm';
      mt.textContent = ['被其他扩展拦截', TYPES[b.type] || b.type].join(' · ');
      row.append(ic, nm, mt);
      row.onclick = () => pbCopyText(b.url, row, '已复制网址');
      pbList.append(row);
    }
    pbHosts = failed.map(([h]) => h);
    pbCopy.hidden = !pbHosts.length;

    if (failed.length) {
      const names = failed.slice(0, 3).map(([h]) => h).join('、') + (failed.length > 3 ? ` 等 ${failed.length} 个` : '');
      pbMsg(`${rec.ok} 个加载成功，加载失败的域名：${names}`, 'err');
    }
    else pbMsg(`${rec.ok} 个加载成功`, 'ok');
    const notes = [];
    if (proxyErr) notes.push('出现代理连接错误：请检查代理服务器是否可达');
    if (rec.more) notes.push(`域名过多，有 ${rec.more} 个请求未统计`);
    if (rough) notes.push('~ 表示该结果涉及 GEOIP / IP-CIDR 规则，需要解析 IP，仅供参考');
    if (failed.length || blocked.length) notes.push('点一项可复制');
    pbNote.textContent = notes.join('；');
    return rec.total;
  }

  async function pbFetch(tabId) {
    return (await chrome.runtime.sendMessage({ type: XL_MSG.PROBE_GET, tabId }).catch(() => null)) || {};
  }

  // 等页面加载完成，并且请求数连续几次不再增加，再认为记录完整
  async function pbWait(tabId) {
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 750));
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return;
      const { rec } = await pbFetch(tabId);
      const n = pbRender(rec);
      if (tab.status === 'complete' && n === last) stable++;
      else stable = 0;
      last = n;
      if (stable >= 3) return;
      if (!n) pbMsg('正在刷新页面并记录请求…');
    }
  }

  // 检测是个开关：激活（高亮）= 正在记录，再点一次停止
  function pbSetOn(on) {
    pbGo.classList.toggle('on', on);
    pbGo.setAttribute('aria-pressed', String(on));
  }

  async function pbRun() {
    if (pbBusy) return;
    pbBusy = true;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await loadGeo();
      if (!tab || !/^https?:/i.test(tab.url || '')) return pbMsg('当前页面不是普通网页，无法检测', 'err');
      if (!(await chrome.permissions.contains({ origins: ORIGINS })) && !(await chrome.permissions.request({ origins: ORIGINS }))) {
        return pbMsg('需要允许访问网站，才能记录页面的请求结果', 'err');
      }
      await chrome.runtime.sendMessage({ type: XL_MSG.PROBE_SET, on: true });
      pbSetOn(true);
      pbClear();
      rssClear();
      // 先检测 RSS：必须在刷新前读取页面；页面没有声明订阅源时再试探常见地址（最多等几秒）
      let feeds = [];
      try {
        feeds = await rssScan(tab.id);
      } catch (e) {}
      if (!feeds.length) {
        rsBox.textContent = '正在检测 RSS 订阅…';
        feeds = await rssProbe(tab.url).catch(() => []);
      }
      rssRender(feeds);
      pbMsg('正在刷新页面并记录请求…');
      await chrome.tabs.reload(tab.id, { bypassCache: true });
      await pbWait(tab.id);
      if (pbHosts.length && pbList.scrollIntoView) pbList.scrollIntoView({ block: 'nearest' }); // 失败域名在弹窗下方时，自动滚到可见位置
    } catch (e) {
      pbMsg('检测失败：' + e.message, 'err');
    } finally {
      pbBusy = false;
    }
  }

  /* ---------- RSS 订阅检测：页面声明的订阅源（<link rel="alternate">），没有声明时再试探常见地址 ---------- */
  const rsBox = $('pb-rs');
  const rsList = $('pb-rl');
  const RSS_PATHS = ['/feed', '/feed/', '/rss', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml'];
  const RSS_TYPES = { 'application/rss+xml': 'RSS', 'application/atom+xml': 'Atom', 'application/feed+json': 'JSON Feed', 'application/rdf+xml': 'RSS' };

  // 会被序列化后注入页面，必须自包含
  function xlFindFeeds() {
    const out = [];
    const seen = new Set();
    for (const l of document.querySelectorAll('link[rel~="alternate" i][href]')) {
      const t = (l.type || '').toLowerCase().split(';')[0].trim();
      const title = (l.title || '').trim();
      const strict = /^application\/(rss\+xml|atom\+xml|feed\+json|rdf\+xml)$/.test(t);
      const loose = /^((text|application)\/xml|application\/json)$/.test(t) && /rss|atom|feed/i.test(l.getAttribute('href') + ' ' + title);
      if (!strict && !loose) continue;
      let u;
      try {
        u = new URL(l.getAttribute('href'), document.baseURI).href;
      } catch (e) {
        continue;
      }
      if (!/^https?:/i.test(u) || seen.has(u)) continue;
      seen.add(u);
      out.push({ url: u, title, type: t });
    }
    return out;
  }

  async function rssScan(tabId) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: xlFindFeeds });
    return (r && r.result) || [];
  }

  // 页面没有声明订阅源时，试探常见地址；只有返回内容确实是 RSS / Atom / JSON Feed 才算
  async function rssProbe(pageUrl) {
    const origin = new URL(pageUrl).origin;
    const found = await Promise.all(RSS_PATHS.map(async (p) => {
      try {
        const resp = await fetch(origin + p, { signal: AbortSignal.timeout(5000) });
        if (!resp.ok) return null;
        const head = (await resp.text()).slice(0, 2000);
        const m = /<(rss|feed|rdf:RDF)[\s>]/i.exec(head);
        if (m) return { url: resp.url || origin + p, title: '', type: m[1].toLowerCase() === 'feed' ? 'application/atom+xml' : 'application/rss+xml' };
        if (/jsonfeed\.org/.test(head)) return { url: resp.url || origin + p, title: '', type: 'application/feed+json' };
      } catch (e) {}
      return null;
    }));
    const seen = new Set();
    return found.filter((f) => f && !seen.has(f.url) && seen.add(f.url));
  }

  function rssClear() {
    rsBox.textContent = '';
    rsBox.className = '';
    rsList.textContent = '';
  }

  function rssRender(feeds) {
    rssClear();
    if (!feeds.length) {
      rsBox.textContent = '未发现 RSS 订阅源';
      return;
    }
    rsBox.textContent = `支持 RSS 订阅（${feeds.length} 个订阅源）`;
    rsBox.className = 'ok';
    for (const f of feeds) {
      const row = document.createElement('div');
      row.className = 'pbr';
      const ic = document.createElement('span');
      ic.className = 'pbi ok';
      ic.textContent = '✓';
      const nm = document.createElement('span');
      nm.className = 'pbn';
      nm.textContent = nm.title = f.title || f.url;
      const mt = document.createElement('span');
      mt.className = 'pbm';
      mt.textContent = [RSS_TYPES[f.type] || 'RSS / Atom', f.title && f.url].filter(Boolean).join(' · ');
      mt.title = f.url;
      row.append(ic, nm, mt);
      row.onclick = () => pbCopyText(f.url, row, '已复制订阅地址');
      rsList.append(row);
    }
  }

  pbGo.onclick = () => (pbGo.classList.contains('on') ? pbStop() : pbRun());

  /* ---------- 解除右键 / 复制限制：在页面自身环境（MAIN）里运行，才能压住页面的事件处理 ---------- */
  // 注意：这个函数会被序列化后注入页面，必须自包含，不能引用外面的变量
  function xlUnlockPage() {
    if (window.__xlUnlocked) return;
    window.__xlUnlocked = true;
    const BLOCK = ['contextmenu', 'copy', 'cut', 'selectstart', 'dragstart'];
    const KEYS = ['a', 'c', 'x'];
    const hit = (e) => BLOCK.includes(e.type) || ((e.type === 'keydown' || e.type === 'keyup') && (e.ctrlKey || e.metaKey) && KEYS.includes(String(e.key).toLowerCase()));
    // 让这类事件上的 preventDefault 不再生效（页面脚本调用了也拦不住）
    const pd = Event.prototype.preventDefault;
    Event.prototype.preventDefault = function () {
      if (hit(this)) return;
      return pd.apply(this, arguments);
    };
    // 在 window 捕获阶段截断，页面自己的监听器收不到
    for (const t of [...BLOCK, 'keydown', 'keyup']) {
      window.addEventListener(t, (e) => { if (hit(e)) e.stopImmediatePropagation(); }, true);
    }
    // 清掉 oncontextmenu="return false" 之类的内联处理器；页面会反复重设，所以定期清
    const props = ['oncontextmenu', 'oncopy', 'oncut', 'onselectstart', 'ondragstart'];
    const clear = (all) => {
      const els = all ? document.querySelectorAll('*') : [document.documentElement, document.body];
      for (const el of [window, document, ...els]) {
        if (!el) continue;
        for (const p of props) if (el[p]) el[p] = null;
      }
    };
    clear(true);
    let ticks = 0; // 页面会反复重设 oncontextmenu 之类的处理器：清理 20 秒后停止，不在页面里一直轮询
    const timer = setInterval(() => {
      clear(false);
      if (++ticks >= 20) clearInterval(timer);
    }, 1000);
    // 恢复文字选择
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{-webkit-user-select:text!important;user-select:text!important;-webkit-touch-callout:default!important}';
    (document.head || document.documentElement).appendChild(style);
  }

  // 翻译当前页（和右键菜单「翻译此页」一样；再点一次恢复原文）
  const pbTranslate = $('pb-translate');
  pbTranslate.onclick = async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:/i.test(tab.url || '')) return pbMsg('当前页面不是普通网页，无法翻译', 'err');
    await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_TAB, tabId: tab.id }).catch(() => {});
    if (!inPanel) window.close(); // 关掉弹窗，页面上会显示翻译进度（侧边栏里不用关）
  };

  const pbUnlock = $('pb-unlock');
  pbUnlock.onclick = async () => {
    pbUnlock.disabled = true;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !/^https?:/i.test(tab.url || '')) return pbMsg('当前页面不是普通网页，无法解除限制', 'err');
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: 'MAIN', func: xlUnlockPage });
      pbUnlock.textContent = '已解除';
      setTimeout(() => (pbUnlock.textContent = '解右键'), 1500);
    } catch (e) {
      pbMsg('解除失败：' + e.message, 'err');
    } finally {
      pbUnlock.disabled = false;
    }
  };
  pbCopy.onclick = () => {
    navigator.clipboard.writeText(pbHosts.join('\n')).then(() => {
      pbCopy.textContent = '已复制';
      setTimeout(() => (pbCopy.textContent = '复制域名'), 1000);
    }).catch(() => {});
  };
  async function pbStop() {
    if (pbBusy) return;
    await chrome.runtime.sendMessage({ type: XL_MSG.PROBE_SET, on: false }).catch(() => {});
    pbClear();
    rssClear();
    pbMsg('');
    pbSetOn(false);
  }

  // 打开弹出菜单时，如果记录是开着的，直接显示当前标签页已有的结果；否则显示用法提示
  async function pbInit() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const { on, rec } = await pbFetch(tab.id);
      if (!on) return;
      await loadGeo();
      pbSetOn(true);
      pbNote.textContent = '';
      if (!pbRender(rec)) pbNote.textContent = '记录已开启：刷新页面后，这里会列出加载失败的域名';
    } catch (e) {}
  }

  // 初始化：读取设置、规则库，并检查代理是否真的由本扩展控制；输入框预填当前标签页的域名
  (async () => {
    const r = await chrome.storage.local.get('proxyCfg');
    cfg = xlProxyCfg(r.proxyCfg);
    draw();
    if (!servers().length) status('还没有代理服务器：请到「设置 → 代理服务」添加');
    else if (cfg.mode !== 'off') {
      const s = await chrome.proxy.settings.get({}).catch(() => null);
      if (s && s.levelOfControl !== 'controlled_by_this_extension') status('代理尚未生效：点一下上面的模式重新应用；若仍无效，请停用其他代理扩展', true);
    }
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const u = new URL(tab.url);
      if (/^https?:$/.test(u.protocol) && !hostIn.value) hostIn.value = u.hostname;
    } catch (e) {}
    if (!$('db').hidden) test();
    document.addEventListener('popup:mode', (e) => e.detail === 'db' && test()); // 切到仪表盘时才测试
    pbInit();
  })();
})();
