// YouTube 字幕桥（运行在页面自己的环境里，manifest 里 world: MAIN，document_start 注入）。
// 内容脚本（隔离环境）看不到播放器对象，所以这里替它做两件事，通过 postMessage 提供给 youtube.js：
//   1. 读播放器数据：这个视频有哪些字幕轨、播放器当前选中哪条、YouTube 默认哪条、正在播放的音频语言。
//   2. 取某条字幕轨的内容：直接请求字幕地址只会得到 200 + 空内容（YouTube 要求带播放器自己生成的 PO 令牌），
//      所以这里驱动播放器的字幕模块（unload → load → setOption(track)）让播放器自己去请求，请求带着令牌，
//      我们在 fetch / XHR 层读取它收到的响应。取完后把播放器的 CC 状态恢复成原样：原来关着就关掉，
//      原来开着别的轨道就切回去，用户看到的字幕不受影响。
// 挂钩 fetch / XHR 只在需要的时候：刚加载时的一小段时间（顺便捕获用户已开着 CC 时播放器自己请求的字幕，
// 省得再驱动一次字幕模块导致 CC 闪一下），和每次取字幕轨期间；其余时间不挂，免得页面里所有请求的调用栈里都出现我们。
// 不依赖任何扩展接口，只用下面四个消息类型和 youtube.js 通信（改动时两边要一起改）。
(() => {
  if (window.__xlYtBridge) return;
  window.__xlYtBridge = true;

  const REQ = 'XLYT_PLAYER_REQ';
  const RES = 'XLYT_PLAYER_RES';
  const TREQ = 'XLYT_TRACK_REQ';
  const TRES = 'XLYT_TRACK_RES';
  const ORIGIN = location.origin;

  /* ---------- 字幕请求捕获（fetch + XHR） ---------- */
  const MAX_BODY = 8e6; // 超过约 8MB 的响应不处理
  const CAPTURE_IDLE_MS = 15000;
  const captures = []; // 最近 6 条：{ url, body }
  const listeners = new Set();

  const record = (url, body) => {
    if (typeof body !== 'string' || !body || body.length > MAX_BODY) return;
    const c = { url, body };
    captures.push(c);
    if (captures.length > 6) captures.shift();
    listeners.forEach((fn) => {
      try {
        fn(c);
      } catch (e) {} // 监听出错不能漏到页面里
    });
  };
  const isTimedtext = (u) => typeof u === 'string' && /\/api\/timedtext(\?|$)/.test(u);

  let patched = false;
  let pending = 0;
  let idleTimer = 0;
  let nativeFetch, nativeOpen, nativeSend, ourFetch, ourOpen, ourSend;

  const installCapture = () => {
    if (patched) return;
    patched = true;
    nativeFetch = window.fetch;
    nativeOpen = XMLHttpRequest.prototype.open;
    nativeSend = XMLHttpRequest.prototype.send;

    ourFetch = function (input) {
      const p = nativeFetch.apply(this, arguments);
      let url;
      try {
        url = typeof input === 'string' ? input : input && input.url;
      } catch (e) {}
      if (!isTimedtext(url)) return p;
      // 只旁观，不成为失败的第二个消费者：两个回调都给了，派生的 promise 不会变成未处理的拒绝；页面拿到的仍是原来的 promise
      p.then(
        (resp) => {
          try {
            resp.clone().text().then((t) => record(url, t), () => {});
          } catch (e) {}
        },
        () => {}
      );
      return p;
    };
    window.fetch = ourFetch;

    ourOpen = function (method, url) {
      try {
        this.__xlTT = isTimedtext(String(url)) ? String(url) : '';
      } catch (e) {}
      return nativeOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.open = ourOpen;

    ourSend = function () {
      const u = this.__xlTT;
      if (u) {
        this.addEventListener('load', () => {
          try {
            const t = this.responseType === 'arraybuffer' ? new TextDecoder().decode(this.response) : this.responseType === '' || this.responseType === 'text' ? this.responseText : '';
            record(u, t);
          } catch (e) {}
        });
      }
      return nativeSend.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = ourSend;
  };

  const uninstallCapture = () => {
    if (!patched) return;
    // 三处都还是我们的才摘掉；如果别人在我们外面又包了一层，摘掉会把他们的也扯掉，留着无害
    if (window.fetch !== ourFetch || XMLHttpRequest.prototype.open !== ourOpen || XMLHttpRequest.prototype.send !== ourSend) return;
    window.fetch = nativeFetch;
    XMLHttpRequest.prototype.open = nativeOpen;
    XMLHttpRequest.prototype.send = nativeSend;
    patched = false;
  };

  const scheduleUninstall = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (pending === 0) uninstallCapture();
    }, CAPTURE_IDLE_MS);
  };

  installCapture();
  scheduleUninstall();

  /* ---------- 播放器数据 ---------- */
  const getPlayer = () => document.getElementById('movie_player');

  // 音频轨 id 形如 "en.4"，取前面的语言
  const audioLangOf = (raw) => {
    if (typeof raw !== 'string') return '';
    const m = /^([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)\./.exec(raw);
    return m ? m[1] : '';
  };

  function readPlayerData() {
    const player = getPlayer();
    // 优先用播放器当前的数据：单页应用内切换视频后，ytInitialPlayerResponse 还是第一个视频的
    const pr = (player && player.getPlayerResponse && player.getPlayerResponse()) || window.ytInitialPlayerResponse;
    if (!pr) return null;
    const videoId = pr.videoDetails && pr.videoDetails.videoId;
    if (!videoId) return null;
    const tracklist = pr.captions && pr.captions.playerCaptionsTracklistRenderer;
    const raw = tracklist && tracklist.captionTracks;
    const captionTracks = Array.isArray(raw)
      ? raw
          .filter((t) => t && typeof t.baseUrl === 'string')
          .map((t) => ({
            baseUrl: String(t.baseUrl),
            languageCode: String(t.languageCode == null ? '' : t.languageCode),
            kind: String(t.kind == null ? '' : t.kind), // 自动生成的是 "asr"
            label: String((t.name && (t.name.simpleText || (t.name.runs && t.name.runs[0] && t.name.runs[0].text))) || t.languageCode || ''),
          }))
      : [];

    // 用户正在看的轨道：getOption 返回当前轨道对象（字幕关着时是 {}）。手动切换 CC 只有这里能看出来，播放器数据里的列表顺序不变
    let selectedTrack = null;
    try {
      const active = player && player.getOption && player.getOption('captions', 'track');
      if (active && typeof active.languageCode === 'string' && active.languageCode !== '') {
        selectedTrack = { languageCode: String(active.languageCode), kind: String(active.kind == null ? '' : active.kind) };
      }
    } catch (e) {} // 字幕模块还没加载

    // YouTube 自己的默认轨道：在轨道列表上，多音轨视频里在选中的音轨上
    const audioTracks = tracklist && Array.isArray(tracklist.audioTracks) ? tracklist.audioTracks : [];
    const defAudio = audioTracks[tracklist && tracklist.defaultAudioTrackIndex];
    const audioIdx = ((defAudio != null ? defAudio : audioTracks.find((a) => a && typeof a.defaultCaptionTrackIndex === 'number')) || {}).defaultCaptionTrackIndex;
    const rawDefault = tracklist && typeof tracklist.defaultCaptionTrackIndex === 'number' ? tracklist.defaultCaptionTrackIndex : audioIdx;
    const defaultTrackIndex = typeof rawDefault === 'number' && rawDefault >= 0 && rawDefault < captionTracks.length ? rawDefault : -1;

    // 正在播放的音频语言：getAudioTrack() 是唯一能反映用户切换配音的来源，但它的字段名是压缩过的、各版本不同，
    // 所以不按名字读，而是在里面找“看起来像音轨描述”（id 形如 en.4）的那个值；找不到就用播放器数据里的默认音轨
    let audioLanguage = '';
    try {
      const active = player && player.getAudioTrack && player.getAudioTrack();
      if (active && typeof active === 'object') {
        for (const value of Object.values(active)) {
          if (!value || typeof value !== 'object') continue;
          const lang = audioLangOf(value.id);
          if (lang) {
            audioLanguage = lang;
            break;
          }
        }
      }
    } catch (e) {} // 音频模块还没加载
    if (!audioLanguage) {
      const d = audioTracks[tracklist && tracklist.defaultAudioTrackIndex] || audioTracks.find((a) => a && typeof a.audioTrackId === 'string');
      audioLanguage = audioLangOf(d && d.audioTrackId);
    }

    return { videoId: String(videoId), isLive: !!(pr.videoDetails && pr.videoDetails.isLive), captionTracks, selectedTrack, defaultTrackIndex, audioLanguage };
  }

  /* ---------- 取字幕轨：驱动播放器的字幕模块 ---------- */
  const matchesCapture = (c, req) => {
    try {
      const u = new URL(c.url, ORIGIN);
      if (u.searchParams.get('v') !== req.videoId) return false;
      if (u.searchParams.get('lang') !== req.languageCode) return false;
      if (u.searchParams.get('tlang')) return false; // YouTube 自带的「自动翻译」轨道不是原文
      return (u.searchParams.get('kind') || '') === req.kind;
    } catch (e) {
      return false;
    }
  };

  const nativeCaptionsOn = () => {
    const b = document.querySelector('.ytp-subtitles-button');
    return !!b && b.getAttribute('aria-pressed') === 'true';
  };

  function handleTrackRequest(req) {
    const respond = (body) => window.postMessage({ type: TRES, id: req.id, body }, ORIGIN);

    // 已经被动捕获到了（比如加载时用户就开着 CC）？
    const existing = [...captures].reverse().find((c) => matchesCapture(c, req));
    if (existing) return respond(existing.body);

    const player = getPlayer();
    if (!player || !player.loadModule) return respond(null);

    // 接下来要观察播放器自己的字幕请求，挂钩要保持到结束
    pending++;
    installCapture();

    const wasOn = nativeCaptionsOn();
    // 用户原来看的是哪条轨道，取完要切回去（整个对象，里面有重新选中它需要的全部信息）
    let previousTrack = null;
    if (wasOn) {
      try {
        previousTrack = player.getOption && player.getOption('captions', 'track');
      } catch (e) {}
    }
    let done = false;
    let timer = 0;
    const finish = (body) => {
      if (done) return;
      done = true;
      listeners.delete(onCapture);
      clearTimeout(timer);
      pending--;
      scheduleUninstall();
      // 把用户看得见的 CC 状态恢复成原样。取字幕轨 = 在真实播放器里“选中”它，不恢复的话请求会改变用户正在看的内容
      if (!wasOn) {
        // 先清空轨道再卸载：只卸载只是让字幕离开屏幕，而上面的选中已经被记成用户自己的字幕偏好，
        // 会导致下一个视频、刷新之后字幕又自己打开。空对象是播放器在字幕关闭时自己报告的状态，设置它和点 CC 按钮走同一条路径
        try {
          player.setOption('captions', 'track', {});
        } catch (e) {}
        try {
          player.unloadModule('captions');
        } catch (e) {}
      } else if (previousTrack && typeof previousTrack.languageCode === 'string') {
        const same = previousTrack.languageCode === req.languageCode && String(previousTrack.kind == null ? '' : previousTrack.kind) === req.kind;
        if (!same) {
          try {
            player.setOption('captions', 'track', previousTrack);
          } catch (e) {}
        }
      }
      respond(body);
    };
    const onCapture = (c) => {
      if (matchesCapture(c, req)) finish(c.body);
    };
    listeners.add(onCapture);
    timer = setTimeout(() => finish(null), 8000);

    try {
      // unload → load 把模块重置，这样 setOption 一定会发起新的字幕请求（同一条轨道已经选中的话不会再请求）
      try {
        player.unloadModule('captions');
      } catch (e) {}
      player.loadModule('captions');
      player.setOption('captions', 'track', Object.assign({ languageCode: req.languageCode }, req.kind ? { kind: req.kind } : {}));
    } catch (e) {
      finish(null);
    }
  }

  /* ---------- 消息 ---------- */
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const msg = ev.data;
    if (!msg || typeof msg.id !== 'string') return;
    if (msg.type === REQ) {
      let data = null;
      try {
        data = readPlayerData();
      } catch (e) {}
      window.postMessage({ type: RES, id: msg.id, data }, ORIGIN);
    } else if (msg.type === TREQ) {
      handleTrackRequest(msg);
    }
  });
})();
