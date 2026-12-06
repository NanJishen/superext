// YouTube 字幕翻译（不需要先开 CC）。youtube-main.js（页面环境里的字幕桥）替我们读播放器数据、让播放器取下一条字幕轨，
// 这里按设置选轨（见下面「字幕轨的获取」），逐词解析、按句子分段，提前批量翻译播放位置之后的内容，再按视频的 currentTime 显示：显示只取决于播放进度，所以倍速、拖动进度条、暂停都不影响，也不会漏翻、滞后。
// 显示：自己绘制一个字幕框放在播放器里，原文（上）和译文（下）在同一个底色框里；开启时隐藏 YouTube 自己的字幕，所以不会出现两层字幕互相错位、跳动。
//   · 字号按播放器高度缩放（以 720 像素高为 1 倍，0.65–1.8 倍），全屏不会过大，竖屏的又高又窄的播放器里也不会过小；
//   · 位置是距播放器底部的百分比，避开控制栏，控制栏显示 / 隐藏时字幕不动；可按住字幕框的空白处上下拖动，位置会保存（设置 ytPos）；
//   · 字幕文字可以选中（配合划词翻译），点击文字不会暂停视频。
// 字幕轨分句见 yt-subtitle.js（设置 ytSeg）。播放器控制栏里有「译」按钮：切换显示方式 / 分句方式，并把当前字幕下载成 SRT（原文 / 译文 / 双语）。
// 依赖 shared.js 里的 XL_ 常量和 xl 开头的函数、yt-subtitle.js 里的分句与 SRT 函数（manifest 里已先注入）。
(() => {
  let mode = XL_YTMODE; // off / bilingual / only
  let segMode = XL_YTSEG; // sentence 按句分段 / raw 保持字幕原有的分条
  let target = '';

  let player = null;
  let video = null;
  let ytStyle = xlYtStyle(); // 字幕样式（设置页「字幕样式」）

  // 整条字幕轨：{ key, vid, text, cues: [{ s, e, t }]（毫秒）, trans: [译文 | '' 无需翻译 | null 还没翻], fails: [失败次数] }
  const LOOK_AHEAD = 10 * 60 * 1000; // 提前翻译到播放位置之后 10 分钟
  const LOOK_BACK = 30 * 1000;       // 以及之前 30 秒（往回拖一点点时不用重翻）
  const BATCH_ITEMS = 30;
  const BATCH_CHARS = 2500;
  const MAX_FAILS = 3;
  let track = null;
  let pumping = false;
  let pumpAt = 0;
  let tickRaf = 0;

  const hasLetter = xlHasLetter;
  const isTargetText = (s) => xlIsTargetText(s, target);
  const decode = xlDecode;

  /* ---------- 字幕轨：解析、分句 ---------- */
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

  // 词流：json3 逐词解析；XML 格式没有词级时间，词的时间按所在字幕平均分配
  function wordsOf(raw) {
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch (e) {}
    if (json && Array.isArray(json.events)) return xlYtParseJson3(json);
    const out = [];
    for (const c of parseCaptions(raw)) {
      const parts = c.t.split(' ').filter(Boolean); // 没有词级时间：在这条字幕的时间内平均分配给每个词
      parts.forEach((t, k) => out.push({ s: c.s + Math.round(((c.e - c.s) * k) / parts.length), e: c.s + Math.round(((c.e - c.s) * (k + 1)) / parts.length), t, ...(k === parts.length - 1 ? { cueEnd: true } : {}) }));
    }
    return out;
  }

  // 按当前的分句设置得到要翻译 / 显示的字幕条；分句没得到结果时退回字幕原有的分条
  function buildCues(raw) {
    if (segMode === 'sentence') {
      const cues = xlYtSegment(wordsOf(raw))
        .map((c) => ({ s: c.s, e: c.e, t: unent(c.t).replace(/\s+/g, ' ').trim() }))
        .filter((c) => c.t);
      if (cues.length) return cues;
    }
    return parseCaptions(raw);
  }

  // 分句设置改了：用同一份原始字幕重新分句，旧译文作废（换成新的轨道对象，正在进行的翻译会自行放弃）
  function rebuild() {
    if (!track) return;
    let cues;
    try {
      cues = buildCues(track.text);
    } catch (e) {
      return;
    }
    if (!cues.length) return;
    track = { ...track, cues, trans: new Array(cues.length).fill(null), fails: new Array(cues.length).fill(0) };
    rendered = '';
    pump();
  }

  /* ---------- 字幕轨的获取：向 youtube-main.js（页面环境里的桥）要播放器数据和字幕内容 ---------- */
  // 每个视频一个会话：等播放器报出这个视频的数据 → 按设置选一条轨道 → 让播放器把它取下来 → 解析。
  // 不依赖用户先开 CC；之后每 2 秒看一次用户有没有换字幕语言 / 音轨，换了就重新选。
  const RPC_TIMEOUT_MS = 2000;
  const TRACK_RPC_TIMEOUT_MS = 10000;
  const PLAYER_WAIT_MS = 30000;   // 等播放器报出当前视频的数据（单页应用切换视频、片头广告都会让它晚一会儿）
  const MAX_LOAD_ATTEMPTS = 6;
  const LOAD_RETRY_MS = 3000;
  const TRACK_RECHECK_MS = 2000;
  let sess = null;     // { vid, state: 'pending' | 'loading' | 'ready' | 'gaveup', attempts, nextRetryAt, trackKey, reason }
  let srcOptions = []; // 这个视频有哪些字幕语言（面板里的「源语言」）
  let policy = XL_YTPOLICY;
  let pinLang = '';    // 固定使用的源语言（'' = 按策略自动选）
  let followCc = false; // 跟随播放器的 CC 开关
  let ccHidden = false; // 跟随 CC 时：用户关了 CC，字幕隐藏
  let lastCc = null;
  let pendingDl = null; // 字幕还没读到就点了下载：读到后自动开始
  let nextRecheck = 0;
  let rechecking = false;
  let sessTimer = 0;

  const rpcId = () => Date.now() + '_' + Math.random().toString(36).slice(2);
  function rpc(type, extra, resType, timeoutMs, pick) {
    return new Promise((resolve) => {
      const id = rpcId();
      let done = false;
      let timer = 0;
      const finish = (v) => {
        if (done) return;
        done = true;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        resolve(v);
      };
      const onMsg = (e) => {
        const m = e.source === window && e.data;
        if (m && m.type === resType && m.id === id) finish(pick(m));
      };
      timer = setTimeout(() => finish(null), timeoutMs);
      window.addEventListener('message', onMsg);
      try {
        window.postMessage({ type, id, ...extra }, location.origin);
      } catch (e) {
        finish(null);
      }
    });
  }
  const bridgePlayerData = () => rpc('XLYT_PLAYER_REQ', {}, 'XLYT_PLAYER_RES', RPC_TIMEOUT_MS, (m) => m.data || null);
  const bridgeTrackBody = (videoId, languageCode, kind) =>
    rpc('XLYT_TRACK_REQ', { videoId, languageCode, kind }, 'XLYT_TRACK_RES', TRACK_RPC_TIMEOUT_MS, (m) => (typeof m.body === 'string' && m.body !== '' ? m.body : null));

  // 等播放器报出「当前这个视频」的数据：单页应用切换视频、片头广告期间，它可能还是上一个视频的
  async function waitPlayerData(s) {
    const deadline = Date.now() + PLAYER_WAIT_MS;
    while (Date.now() < deadline && sess === s) {
      const d = await bridgePlayerData();
      if (d && d.videoId === s.vid) return d;
      await sleep(800);
    }
    return null;
  }

  // 取字幕内容：优先让播放器自己取（带着令牌）；兜底直接请求签名地址（YouTube 校验令牌时会是空内容，只有不校验时才有用）
  async function fetchTrackBody(s, t) {
    const body = await bridgeTrackBody(s.vid, t.languageCode, t.kind || '');
    if (body) return body;
    const u = new URL(t.baseUrl, location.origin);
    u.searchParams.set('fmt', 'json3');
    const r = await fetch(u.toString());
    if (!r.ok) throw new Error('字幕请求失败（HTTP ' + r.status + '）');
    const b = await r.text();
    if (!b) throw new Error('字幕内容为空');
    return b;
  }

  function startSession(vid) {
    sess = { vid, state: 'pending', attempts: 0, nextRetryAt: 0, trackKey: '', reason: '' };
    track = null;
    srcOptions = [];
    rendered = '';
    hideBox();
    setNativeHidden(false); // 新的字幕还没读到：先把 YouTube 自己的字幕还给用户，读到后下一帧再隐藏
    refreshPanel();
  }

  function resetSession() {
    sess = null;
    track = null;
    srcOptions = [];
    rendered = '';
    hideBox();
    setNativeHidden(false);
    refreshPanel();
  }

  function failLoad(s, reason) {
    if (sess !== s) return;
    s.attempts++;
    s.reason = reason;
    // 字幕翻译关着时（只是为了下载）不自动重试
    s.state = s.attempts >= MAX_LOAD_ATTEMPTS || mode === 'off' ? 'gaveup' : 'pending';
    s.nextRetryAt = Date.now() + LOAD_RETRY_MS;
    if (s.state === 'gaveup' && pendingDl) {
      dl = { kind: pendingDl, pct: 0, err: reason, cancel: false, vid: s.vid };
      pendingDl = null;
    }
    refreshPanel();
  }

  async function loadCaptions(s) {
    s.state = 'loading';
    refreshPanel();
    try {
      const data = await waitPlayerData(s);
      if (sess !== s) return;
      if (!data) return failLoad(s, '读取不到播放器的字幕信息');
      const tracks = data.isLive ? [] : data.captionTracks;
      srcOptions = xlYtSourceOptions(tracks);
      refreshPanel();
      const t = xlYtPickTrack(tracks, data, { policy, manualLang: pinLang });
      if (!t) return failLoad(s, data.isLive ? '直播暂不支持字幕翻译' : '这个视频没有字幕');
      s.trackKey = xlYtTrackKey(t);
      const body = await fetchTrackBody(s, t);
      if (sess !== s) return;
      const cues = buildCues(body);
      if (!cues.length) return failLoad(s, '字幕内容为空');
      track = { key: s.trackKey, vid: s.vid, label: t.label, text: body, cues, trans: new Array(cues.length).fill(null), fails: new Array(cues.length).fill(0) };
      s.state = 'ready';
      rendered = '';
      refreshPanel();
      startTick();
      pump();
      if (pendingDl) {
        const k = pendingDl;
        pendingDl = null;
        dl = null;
        download(k);
      }
    } catch (e) {
      failLoad(s, String((e && e.message) || e) || '读取字幕失败');
    }
  }

  // 用户在播放器里换了字幕语言 / 音轨，或者改了「字幕语言来源」：重新选一次，选出来的不是正在用的那条就重新读取。
  // 比较的是「现在会选哪条」和「正在用哪条」，而不是“用户有没有显式选过”：字幕关掉、切换配音都不是显式的字幕选择，却会改变该选哪条。
  // 这样也不会反复重载：这个视频没有音频语言对应的字幕时，每次都会选出同一条兜底轨道，标识一致，不会重载
  async function followSourceTrack() {
    const s = sess;
    if (!s || s.state !== 'ready' || rechecking || Date.now() < nextRecheck) return;
    rechecking = true;
    try {
      const d = await bridgePlayerData();
      nextRecheck = Date.now() + TRACK_RECHECK_MS;
      if (!d || sess !== s || d.videoId !== s.vid) return;
      const want = xlYtPickTrack(d.isLive ? [] : d.captionTracks, d, { policy, manualLang: pinLang });
      if (sess === s && want && xlYtTrackKey(want) !== s.trackKey) startSession(s.vid);
    } finally {
      rechecking = false;
    }
  }

  // 每 0.5 秒：保证当前视频有一个会话、该读取就读取、读到了就盯着用户有没有换字幕。字幕翻译关闭时不运行
  function sessionStep() {
    if (mode === 'off') return;
    const vid = curVid();
    if (!vid) {
      if (sess) resetSession(); // 不在视频页：丢掉会话
      return;
    }
    if (!sess || sess.vid !== vid) {
      if (dl && dl.vid !== vid) cancelDownload(); // 换了视频：下载任务属于上一个视频
      pendingDl = null;
      startSession(vid);
    }
    const s = sess;
    if (s.state === 'pending' && Date.now() >= s.nextRetryAt) loadCaptions(s);
    else if (s.state === 'ready') followSourceTrack();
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
        const media = player && player.querySelector('video');
        const idx = pickBatch((media ? media.currentTime : 0) * 1000);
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

  /* ---------- 字幕框：原文 + 译文 ---------- */
  const BOX_ID = 'xl-yt-sub';
  const HIDE_ID = 'xl-yt-native-hide';
  const DRAG_PX = 3; // 按下后移动超过这么多像素才算拖动，否则当作点击（手抖不会让字幕动一下、也不会吞掉点击）
  let box = null;
  let lineO = null;
  let lineT = null;
  let textO = null;
  let textT = null;
  let sizeObs = null;
  let desiredPct = XL_YTPOS; // 想要的位置（设置里的值）
  let bottomPct = XL_YTPOS; // 夹到当前放得下的范围后的实际位置：字幕很高时往上顶，换成短的又回到想要的位置
  let dragging = false;
  let rendered = ''; // 上次画出的内容：没变化就不重写，否则每一帧重写会打断正在选中的文字

  // 播放器底部控制栏占的高度：字幕不能盖住进度条。量出来而不是写死（随播放器大小变化）；
  // 控制栏自动隐藏时它的布局框还在，所以不管控制栏显示与否，这个值都一样，字幕不会随控制栏跳动
  function bottomInset() {
    const pb = player.getBoundingClientRect().bottom;
    let top = pb;
    for (const sel of ['.ytp-chrome-bottom', '.ytp-progress-bar-container']) {
      const e = player.querySelector(sel);
      if (!e) continue;
      const r = e.getBoundingClientRect();
      if (r.height > 0 && r.top < top) top = r.top;
    }
    const m = pb - top;
    return m > 0 ? m : Math.round(player.clientHeight * 0.09);
  }

  function applyBoxStyle() {
    if (!box || !player) return;
    const sc = xlYtFontScale(player.clientHeight);
    box.style.background = xlYtBg(ytStyle);
    lineO.style.color = ytStyle.oc;
    lineO.style.fontSize = Math.round(ytStyle.os * sc) + 'px';
    lineO.style.fontWeight = String(ytStyle.ow);
    lineT.style.color = ytStyle.tc;
    lineT.style.fontSize = Math.round(ytStyle.ts * sc) + 'px';
    lineT.style.fontWeight = String(ytStyle.tw);
  }

  function applyPosition() {
    if (!box || !player) return;
    bottomPct = xlYtClampPct(desiredPct, player.clientHeight, bottomInset(), box.getBoundingClientRect().height);
    box.style.bottom = bottomPct + '%';
  }

  // 换内容时如果选区落在这一行里要先清掉：只改文字的话，选中整行（三击 / 全选）的范围会“粘”在下一句上
  function writeLine(el, text) {
    if (el.textContent === text) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(el)) sel.removeAllRanges();
    el.textContent = text;
  }

  // 画一句：双语 = 原文 + 译文；仅译文 = 只有译文（译文还没出来时先显示原文，不会空着）。
  // tr：字符串 = 译文；'' = 不需要翻译（本来就是目标语言）；null = 还没翻好
  function render(cue, tr) {
    const hasTr = typeof tr === 'string' && tr !== '';
    const showO = mode !== 'only' || !hasTr;
    const sig = (showO ? cue.t : '') + '\u0001' + (hasTr ? tr : '') + '\u0001' + mode;
    if (sig === rendered) return;
    rendered = sig;
    applyBoxStyle();
    writeLine(textO, showO ? cue.t : '');
    lineO.style.display = showO ? '' : 'none';
    writeLine(textT, hasTr ? tr : '');
    lineT.style.display = hasTr ? '' : 'none';
    box.style.display = '';
    applyPosition(); // 行数 / 字号变了，字幕框的高度变了，上限也跟着变
  }

  function hideBox() {
    rendered = '';
    if (box) box.style.display = 'none';
  }

  // 隐藏 / 恢复 YouTube 自己的字幕（只在我们的字幕框在显示时隐藏）
  function setNativeHidden(h) {
    const ex = document.getElementById(HIDE_ID);
    if (!h) return ex && ex.remove();
    if (ex) return;
    const st = document.createElement('style');
    st.id = HIDE_ID;
    st.textContent = '.html5-video-player .ytp-caption-window-container{display:none!important}';
    (document.head || document.documentElement).appendChild(st);
  }

  // 拖动：只在字幕框的空白处（内边距、两行之间、短行旁边）按下才拖，文字本身留给选择。
  // 按下时不拦截（还不知道是拖动还是点击），真的拖动了才吞掉随后的那次点击
  function bindDrag() {
    const swallow = (e) => {
      if (e.target !== box) e.stopPropagation(); // 点在文字上：不让播放器当成“暂停 / 全屏”
    };
    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target !== box) return;
      const startY = e.clientY;
      const startPct = bottomPct;
      const h = player.clientHeight || 1;
      const oldCursor = player.style.cursor;
      let moved = false;
      const onMove = (ev) => {
        if (!moved) {
          if (Math.abs(ev.clientY - startY) < DRAG_PX) return;
          moved = true;
          dragging = true;
          player.style.cursor = 'move';
        }
        desiredPct = startPct + ((startY - ev.clientY) / h) * 100;
        applyPosition();
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
        if (!moved) return;
        dragging = false;
        player.style.cursor = oldCursor;
        desiredPct = bottomPct; // 以实际显示的位置为准
        chrome.storage.sync.set({ ytPos: xlYtPos(bottomPct) }).catch(() => {});
        // 拖完会产生一次 click，播放器会当成暂停 / 播放：吞掉它（setTimeout 0 之后摘掉监听，没产生 click 也不会留下隐患）
        const eat = (ce) => {
          ce.stopPropagation();
          ce.preventDefault();
          off();
        };
        const off = () => {
          clearTimeout(t);
          document.removeEventListener('click', eat, true);
        };
        document.addEventListener('click', eat, true);
        const t = setTimeout(off, 0);
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    });
    for (const ev of ['mousedown', 'click', 'dblclick']) box.addEventListener(ev, swallow);
  }

  function buildBox() {
    box = document.createElement('div');
    box.id = BOX_ID;
    // 左右都贴边 + 自动外边距居中，宽度跟随文字、最宽占播放器的 86%。不用 left:50% + translateX：
    // 那样宽度上限只剩播放器的一半，长句会过早换行
    Object.assign(box.style, {
      position: 'absolute', left: '0', right: '0', marginInline: 'auto', width: 'fit-content', maxWidth: '86%', boxSizing: 'border-box',
      padding: '8px 16px', borderRadius: '6px', textAlign: 'center', zIndex: '999', cursor: 'move', userSelect: 'none', pointerEvents: 'auto',
      lineHeight: '1.35', whiteSpace: 'pre-wrap', wordBreak: 'break-word', display: 'none', bottom: bottomPct + '%',
      fontFamily: '"YouTube Noto", Roboto, "PingFang SC", "Microsoft YaHei", Arial, sans-serif', textShadow: '0 1px 2px rgba(0,0,0,.8)',
    });
    lineO = document.createElement('div');
    lineT = document.createElement('div');
    textO = document.createElement('span');
    textT = document.createElement('span');
    lineO.appendChild(textO);
    lineT.appendChild(textT);
    box.append(lineO, lineT);
    // 两行本身穿透（行尾的空白、短行旁边的空白也能拖动字幕框），只有文字接收鼠标：可以选中
    for (const l of [lineO, lineT]) l.style.pointerEvents = 'none';
    for (const t of [textO, textT]) Object.assign(t.style, { userSelect: 'text', cursor: 'text', pointerEvents: 'auto' });
    bindDrag();
  }

  // 跟随播放器的 CC 开关（设置 ytFollowCc）：只看「变化」，不看当前状态。我们自己的显示方式开关不会去动播放器的字幕，
  // 如果按状态跟随，CC 关着时用户在面板里选「双语」会在下一帧又被关掉，看起来像按钮坏了。
  // 读取字幕期间不看：桥会驱动播放器的字幕模块再恢复，会让这个按钮的状态闪一下
  function followNativeCc() {
    if (!followCc) {
      lastCc = null;
      ccHidden = false;
      return;
    }
    const b = player && player.querySelector('.ytp-subtitles-button');
    if (!b || (sess && sess.state === 'loading')) return;
    const on = b.getAttribute('aria-pressed') === 'true';
    if (on !== lastCc) {
      lastCc = on;
      ccHidden = !on;
    }
  }

  // 每一帧按播放进度决定显示什么（暂停、拖动、倍速都自然正确）
  function tick() {
    tickRaf = 0;
    if (mode === 'off' || !player) return;
    if (!video || !video.isConnected) video = player.querySelector('video');
    const tk = track;
    followNativeCc();
    if (!tk || !video || tk.vid !== curVid() || ccHidden || player.classList.contains('ad-showing')) {
      hideBox();
      setNativeHidden(false);
    } else {
      setNativeHidden(true);
      const i = xlYtCueAt(tk.cues, video.currentTime * 1000);
      if (i < 0) hideBox();
      else render(tk.cues[i], tk.trans[i]);
      const now = performance.now();
      if (!pumping && now - pumpAt > 1000) {
        pumpAt = now;
        pump();
      }
    }
    tickRaf = requestAnimationFrame(tick);
  }
  const startTick = () => {
    if (!tickRaf && player && mode !== 'off') tickRaf = requestAnimationFrame(tick);
  };
  const stopTick = () => {
    if (tickRaf) cancelAnimationFrame(tickRaf);
    tickRaf = 0;
  };

  /* ---------- 翻译 ---------- */
  async function loadTarget() {
    try {
      const info = await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_INFO });
      target = (info && info.target) || '';
    } catch (e) {}
  }

  /* ---------- 播放器按钮与面板：显示方式、分句方式、下载字幕（SRT） ---------- */
  const BTN_ID = 'xl-yt-btn';
  const PANEL_ID = 'xl-yt-panel';
  const UI_STYLE_ID = 'xl-yt-ui-style';
  const DL_KINDS = [['original', '原文'], ['translation', '译文'], ['bilingual', '双语']];
  const DL_BATCH_ITEMS = 30;
  const DL_BATCH_CHARS = 2500;
  let btn = null;
  let panel = null;
  let panelTimer = 0;
  let dl = null; // 下载任务：{ kind, pct, err, cancel, vid }；err 非空表示已失败，面板里显示原因直到再次点击下载
  let ui = {}; // 面板里的元素

  const UI_CSS =
    `#${PANEL_ID}{position:absolute;right:12px;bottom:64px;z-index:1000;width:250px;max-height:calc(100% - 80px);overflow-y:auto;box-sizing:border-box;padding:10px 12px;border-radius:10px;` +
    'background:rgba(28,28,28,.96);color:#eee;font:13px/1.5 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5);cursor:default;text-align:left}' +
    `#${PANEL_ID} *{box-sizing:border-box}#${PANEL_ID} .xl-h{font-weight:600;margin-bottom:4px}` +
    `#${PANEL_ID} .xl-r{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0}` +
    `#${PANEL_ID} select{background:#3a3a3a;color:#eee;border:1px solid #555;border-radius:6px;padding:2px 4px;font:inherit}` +
    `#${PANEL_ID} .xl-s{font-size:12px;color:#aaa;margin:4px 0 8px}` +
    `#${PANEL_ID} .xl-b{display:flex;gap:6px}` +
    `#${PANEL_ID} button{flex:1;background:#3a3a3a;color:#eee;border:1px solid #555;border-radius:6px;padding:4px 0;font:inherit;cursor:pointer}` +
    `#${PANEL_ID} button:hover:not(:disabled){background:#4a4a4a}#${PANEL_ID} button:disabled{opacity:.5;cursor:default}` +
    `#${PANEL_ID} .xl-p{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px}` +
    `#${PANEL_ID} .xl-p b{flex:1;height:4px;background:#444;border-radius:2px;overflow:hidden}#${PANEL_ID} .xl-p i{display:block;height:100%;width:0;background:#4f8ff7}` +
    `#${PANEL_ID} .xl-p button{flex:none;padding:1px 8px}#${PANEL_ID} .xl-e{color:#ff8a80;font-size:12px;margin-top:6px;word-break:break-word}`;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  const curVid = () => {
    const v = new URLSearchParams(location.search).get('v');
    if (v) return v;
    const m = /^\/embed\/([\w-]{6,})/.exec(location.pathname); // 嵌入播放器
    return m ? m[1] : '';
  };
  const videoTitle = () => {
    const h = document.querySelector('h1.ytd-watch-metadata yt-formatted-string, #movie_player .ytp-title-link');
    return (h && h.textContent.trim()) || document.title.replace(/\s*-\s*YouTube\s*$/i, '').trim();
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function saveFile(name, text) {
    const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' })); // BOM：避免 Windows 播放器把 UTF-8 当成本地编码而乱码
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // 下载：只翻还没有译文的句子（正在播放时已翻的直接复用），分批翻译并显示进度；某一批重试后仍失败就停下并报告原因，已翻的不会丢
  async function download(kind) {
    if (dl && !dl.err) return;
    const vid = curVid();
    const tk = track && track.vid === vid ? track : null;
    if (!tk) {
      if (!vid) {
        dl = { kind, pct: 0, err: '请先打开一个视频', cancel: false, vid: '' };
        return renderDl();
      }
      // 字幕还没读到（或字幕翻译关着、还没开始读）：排队，读到后自动开始下载
      if (!sess || sess.vid !== vid) startSession(vid);
      if (sess.state === 'gaveup') {
        sess.attempts = 0; // 用户主动再试一次
        sess.state = 'pending';
        sess.nextRetryAt = 0;
      }
      pendingDl = kind;
      dl = { kind, pct: 0, err: '', cancel: false, vid, wait: true };
      if (mode === 'off' && sess.state === 'pending') loadCaptions(sess); // 字幕翻译关着时没有定时读取，这里手动读一次
      return renderDl();
    }
    const job = (dl = { kind, pct: 0, err: '', cancel: false, vid });
    renderDl();
    const { cues, trans } = tk; // 快照：期间切换分句方式不影响这次下载
    try {
      if (kind !== 'original') {
        if (!target) await loadTarget();
        const todo = [];
        cues.forEach((c, i) => {
          if (trans[i] !== null) return;
          if (!hasLetter(c.t) || isTargetText(c.t)) trans[i] = '';
          else todo.push(i);
        });
        const total = todo.length;
        for (let p = 0; p < total && !job.cancel; ) {
          const batch = [];
          let chars = 0;
          for (let q = p; q < total; q++) {
            const len = cues[todo[q]].t.length;
            if (batch.length && (batch.length >= DL_BATCH_ITEMS || chars + len > DL_BATCH_CHARS)) break;
            batch.push(todo[q]);
            chars += len;
          }
          let last = '';
          for (let attempt = 0; attempt < 3 && !job.cancel; attempt++) {
            const pend = batch.filter((i) => trans[i] === null);
            if (!pend.length) break;
            if (attempt) await sleep(1500);
            const texts = pend.map((i) => cues[i].t);
            let r = null;
            try {
              r = await xlTranslateTexts(texts, 'video');
            } catch (e) {
              r = { ok: false, error: String((e && e.message) || e) };
            }
            last = (r && r.error) || '';
            if (r && r.ok && r.translations) {
              pend.forEach((i, k) => {
                if (typeof r.translations[k] === 'string') trans[i] = decode(r.translations[k], texts[k]);
              });
            }
          }
          if (job.cancel) return;
          if (batch.some((i) => trans[i] === null)) throw new Error(last || '翻译服务没有返回结果');
          p += batch.length;
          job.pct = Math.min(99, Math.round((p / total) * 100));
          renderDl();
        }
      }
      if (job.cancel) return;
      if (!target) await loadTarget();
      saveFile(xlYtFileName(videoTitle(), kind, target, curVid()), xlYtBuildSrt(cues, trans, kind));
      dl = null;
    } catch (e) {
      if (!job.cancel) {
        job.err = String((e && e.message) || e) || '下载失败';
        job.pct = 0;
      }
    }
    renderDl();
  }

  function cancelDownload() {
    pendingDl = null;
    if (dl) dl.cancel = true;
    dl = null;
    renderDl();
  }

  function renderDl() {
    if (!panel) return;
    const running = !!dl && !dl.err;
    ui.dlBtns.forEach((b) => (b.disabled = running));
    ui.prog.style.display = running ? 'flex' : 'none';
    ui.bar.style.width = (dl ? dl.pct : 0) + '%';
    ui.pct.textContent = dl && dl.wait ? '读取字幕…' : (dl ? dl.pct : 0) + '%';
    ui.err.textContent = dl && dl.err ? dl.err : '';
  }

  function refreshPanel() {
    if (!panel) return;
    if (document.activeElement !== ui.mode) ui.mode.value = mode;
    if (document.activeElement !== ui.seg) ui.seg.value = segMode;
    // 源语言下拉：这个视频有哪些语言（视频变了才重建选项）；固定的语言这个视频没有时显示「自动」，固定值仍保留，到有这种语言的视频又会生效
    const key = srcOptions.map((o) => o.languageCode).join(',');
    if (ui.src.dataset.k !== key) {
      ui.src.textContent = '';
      for (const [v, label] of [['', '自动'], ...srcOptions.map((o) => [o.languageCode, o.label])]) {
        const o = el('option', '', label);
        o.value = v;
        ui.src.appendChild(o);
      }
      ui.src.dataset.k = key;
    }
    if (document.activeElement !== ui.src) ui.src.value = srcOptions.some((o) => o.languageCode === pinLang) ? pinLang : '';
    const n = track ? track.trans.filter((t) => typeof t === 'string' && t).length : 0;
    ui.status.textContent = track
      ? `已读取 ${track.cues.length} 句字幕${track.label ? '（' + track.label + '）' : ''}，已翻译 ${n} 句`
      : !sess ? '打开视频后会自动读取字幕' : sess.state === 'gaveup' ? sess.reason || '读取字幕失败' : '正在读取字幕…';
    renderDl();
  }

  function makeSelect(options, onChange) {
    const sel = el('select');
    for (const [v, label] of options) {
      const o = el('option', '', label);
      o.value = v;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  // 面板放在按钮正上方、水平居中于按钮；控制栏高度、按钮位置随窗口 / 全屏 / 影院模式变化，所以每次都按按钮现在的位置重新算
  function placePanel() {
    if (!panel || !btn || !btn.isConnected) return;
    const pr = panel.parentNode.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    if (!br.width || !br.height) return; // 控制栏还没布局出来：先用样式里的默认位置
    const pos = xlYtPopPos(pr, br, panel.offsetWidth || 250);
    panel.style.right = pos.right + 'px';
    panel.style.bottom = pos.bottom + 'px';
    panel.style.maxHeight = pos.maxHeight + 'px';
  }

  function openPanel() {
    const p = document.querySelector('.html5-video-player');
    if (!p || panel) return;
    if (!document.getElementById(UI_STYLE_ID)) {
      const st = el('style');
      st.id = UI_STYLE_ID;
      st.textContent = UI_CSS;
      (document.head || document.documentElement).appendChild(st);
    }
    panel = el('div');
    panel.id = PANEL_ID;
    panel.appendChild(el('div', 'xl-h', '字幕翻译'));
    const put = (label, ctl) => {
      const r = el('div', 'xl-r');
      r.append(el('span', '', label), ctl);
      panel.appendChild(r);
    };
    ui.mode = makeSelect([['bilingual', '双语'], ['only', '仅译文'], ['off', '关闭']], (v) => chrome.storage.sync.set({ ytMode: v }).catch(() => {}));
    ui.seg = makeSelect([['sentence', '按句分段'], ['raw', '保持字幕原样']], (v) => chrome.storage.sync.set({ ytSeg: v }).catch(() => {}));
    put('显示方式', ui.mode);
    put('分句方式', ui.seg);
    ui.src = makeSelect([['', '自动']], (v) => chrome.storage.sync.set({ ytSrc: v }).catch(() => {}));
    put('源语言', ui.src);
    ui.status = el('div', 'xl-s');
    panel.appendChild(ui.status);
    panel.appendChild(el('div', 'xl-h', '下载字幕（SRT）'));
    const row = el('div', 'xl-b');
    ui.dlBtns = DL_KINDS.map(([k, label]) => {
      const b = el('button', '', label);
      b.type = 'button';
      b.addEventListener('click', () => download(k));
      row.appendChild(b);
      return b;
    });
    panel.appendChild(row);
    ui.prog = el('div', 'xl-p');
    const barWrap = el('b');
    ui.bar = el('i');
    barWrap.appendChild(ui.bar);
    ui.pct = el('span', '', '0%');
    const cancel = el('button', '', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', cancelDownload);
    ui.prog.append(barWrap, ui.pct, cancel);
    ui.err = el('div', 'xl-e');
    panel.append(ui.prog, ui.err);
    // 面板在播放器里面：点击、按键不要传给播放器（否则会暂停视频、触发快捷键）
    for (const ev of ['click', 'dblclick', 'mousedown', 'mouseup', 'keydown', 'keyup', 'contextmenu', 'wheel']) panel.addEventListener(ev, (e) => e.stopPropagation());
    p.appendChild(panel);
    refreshPanel();
    placePanel();
    panelTimer = setInterval(() => {
      refreshPanel();
      placePanel();
    }, 1000);
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onDocKey, true);
  }

  function closePanel() {
    clearInterval(panelTimer);
    panelTimer = 0;
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onDocKey, true);
    panel && panel.remove();
    panel = null;
    ui = {};
  }
  const onDocDown = (e) => {
    if (panel && !panel.contains(e.target) && !(btn && btn.contains(e.target))) closePanel();
  };
  const onDocKey = (e) => {
    if (e.key === 'Escape' && panel) closePanel();
  };

  const updBtn = () => btn && (btn.style.opacity = mode === 'off' ? '.5' : '1');

  // 控制栏上的「译」按钮。播放器被重建时重新挂上；字幕翻译关闭时也保留，这样可以直接在播放器里再打开
  function ensureButton() {
    if (panel && !panel.isConnected) closePanel();
    const p = document.querySelector('.html5-video-player');
    const rc = p && p.querySelector('.ytp-right-controls');
    if (!rc || (btn && btn.isConnected && rc.contains(btn))) return;
    btn = el('button', 'ytp-button', '译');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.title = '字幕翻译';
    btn.setAttribute('aria-label', '字幕翻译');
    // 显式居中：ytp-button 自己是 inline-block，文字会停在行首；用 flex 让「译」在按钮正中间（宽高由 ytp-button 决定，随播放器大小变化）
    btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:0;font:600 16px/1 system-ui,sans-serif;color:#fff;';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      panel ? closePanel() : openPanel();
    });
    rc.insertBefore(btn, rc.firstChild);
    updBtn();
  }

  /* ---------- 挂载到播放器 ---------- */
  function mount(p) {
    detach();
    player = p;
    buildBox();
    p.appendChild(box);
    // 播放器大小变了（窗口缩放、影院模式、全屏、迷你播放器）立即重新计算字号和位置，不等下一句字幕
    sizeObs = new ResizeObserver(() => {
      applyBoxStyle();
      applyPosition();
      placePanel();
    });
    sizeObs.observe(p);
    applyBoxStyle();
    applyPosition();
    startTick();
  }

  function detach() {
    stopTick();
    sizeObs && sizeObs.disconnect();
    sizeObs = null;
    box && box.remove();
    box = lineO = lineT = textO = textT = null;
    rendered = '';
    setNativeHidden(false);
    player = video = null;
  }

  // YouTube 是单页应用，播放器可能被重建，所以定期检查
  function ensure() {
    ensureButton();
    if (mode === 'off') return player ? detach() : undefined;
    const p = document.querySelector('.html5-video-player');
    if (!p) return player ? detach() : undefined;
    if (p !== player || !box || !box.isConnected) mount(p);
  }

  /* ---------- 设置 ---------- */
  // YouTube 是单页应用，播放器可能被重建：靠 yt-navigate-finish 事件立即检查，每 2 秒再兜底检查一次；字幕翻译关闭时完全不轮询
  let pollTimer = 0;
  const startPoll = () => {
    if (!pollTimer) pollTimer = setInterval(ensure, 2000);
    if (!sessTimer) sessTimer = setInterval(sessionStep, 500);
  };
  const stopPoll = () => {
    clearInterval(pollTimer);
    clearInterval(sessTimer);
    pollTimer = sessTimer = 0;
  };

  function loadMode(v) {
    mode = ['off', 'bilingual', 'only'].includes(v) ? v : XL_YTMODE;
    updBtn();
    refreshPanel();
    if (mode === 'off') {
      stopPoll();
      return detach();
    }
    startPoll();
    ccHidden = false; // 用户主动切换显示方式：不再因为之前关过 CC 而隐藏
    rendered = ''; // 双语 / 仅译文的内容不同，重画一次
    ensure();
    sessionStep();
    startTick();
    pump();
  }

  try {
    chrome.storage.sync.get(['ytMode', 'ytStyle', 'ytSeg', 'ytPos', 'ytPolicy', 'ytSrc', 'ytFollowCc']).then((r) => {
      ytStyle = xlYtStyle(r.ytStyle);
      segMode = r.ytSeg === 'raw' ? 'raw' : XL_YTSEG;
      desiredPct = xlYtPos(r.ytPos);
      policy = r.ytPolicy === 'audio' ? 'audio' : XL_YTPOLICY;
      pinLang = typeof r.ytSrc === 'string' ? r.ytSrc : '';
      followCc = r.ytFollowCc === true;
      loadMode(r.ytMode);
    });
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'sync' && c.ytStyle) {
        ytStyle = xlYtStyle(c.ytStyle.newValue);
        rendered = '';
        applyBoxStyle();
        applyPosition();
      }
      if (area === 'sync' && c.ytPos && !dragging) {
        desiredPct = xlYtPos(c.ytPos.newValue);
        applyPosition();
      }
      if (area === 'sync' && c.ytMode) loadMode(c.ytMode.newValue);
      if (area === 'sync' && (c.ytPolicy || c.ytSrc)) { // 源语言规则变了：马上重新选一次（选出来的不是正在用的那条才会重新读取）
        if (c.ytPolicy) policy = c.ytPolicy.newValue === 'audio' ? 'audio' : XL_YTPOLICY;
        if (c.ytSrc) pinLang = typeof c.ytSrc.newValue === 'string' ? c.ytSrc.newValue : '';
        nextRecheck = 0;
        if (sess && sess.state === 'gaveup' && mode !== 'off') startSession(sess.vid);
        refreshPanel();
      }
      if (area === 'sync' && c.ytFollowCc) followCc = c.ytFollowCc.newValue === true;
      if (area === 'sync' && c.ytSeg) {
        segMode = c.ytSeg.newValue === 'raw' ? 'raw' : XL_YTSEG;
        rebuild();
        refreshPanel();
      }
      if (area === 'local' && (c.mtransCfg || c.trServices || c.ytServices)) { // 翻译设置变了（如目标语言、翻译服务），旧译文作废
        target = '';
        if (track) { // 已翻译的字幕轨作废，按新设置重翻
          track.trans.fill(null);
          track.fails.fill(0);
          rendered = '';
        }
        pump();
      }
    });
  } catch (e) {}

  window.addEventListener('yt-navigate-finish', () => {
    if (dl && dl.vid !== curVid()) cancelDownload(); // 换了视频：下载任务属于上一个视频，取消
    if (track && track.vid !== curVid()) track = null; // 上一个视频的字幕轨作废
    rendered = '';
    ensure();
    sessionStep(); // 新视频：马上建会话、开始读取字幕
  });
  startPoll();
  ensure();
})();
