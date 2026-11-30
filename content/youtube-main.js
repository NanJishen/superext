// YouTube 字幕轨捕获（运行在页面自己的环境里，manifest 里 world: MAIN，document_start 注入）。
// 为什么不直接请求字幕地址：YouTube 现在要求字幕请求带播放器自己生成的 PO 令牌，没有令牌的请求会返回 200 + 空内容。
// 所以这里挂钩播放器自己发出的 /api/timedtext 请求，直接读取它拿到的响应，再用 postMessage 交给 youtube.js（隔离环境）。
// 只读取响应，不修改请求，也不改变播放器的行为。
(() => {
  if (window.__xlYtHook) return;
  window.__xlYtHook = true;

  const MAX = 8e6; // 超过约 8MB 的响应不处理
  let last = null; // 最近一次捕获：{ url, text }。youtube.js 可能晚于播放器请求才加载，它加载后会来要一次
  const isTT = (u) => typeof u === 'string' && /\/api\/timedtext(\?|$)/.test(u);

  function emit(url, text) {
    if (typeof text !== 'string' || !text || text.length > MAX) return;
    last = { url, text };
    window.postMessage({ __xlYt: 1, url, text }, location.origin);
  }

  const nativeFetch = window.fetch;
  window.fetch = function (input) {
    const p = nativeFetch.apply(this, arguments);
    try {
      const u = typeof input === 'string' ? input : input && input.url;
      if (isTT(u)) p.then((r) => r.clone().text().then((t) => emit(u, t))).catch(() => {});
    } catch (e) {}
    return p;
  };

  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      this.__xlTT = isTT(String(url)) ? String(url) : '';
    } catch (e) {}
    return nativeOpen.apply(this, arguments);
  };
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__xlTT) {
      const u = this.__xlTT;
      this.addEventListener('load', () => {
        try {
          const t = this.responseType === 'arraybuffer' ? new TextDecoder().decode(this.response) : this.responseType === '' || this.responseType === 'text' ? this.responseText : '';
          emit(u, t);
        } catch (e) {}
      });
    }
    return nativeSend.apply(this, arguments);
  };

  // youtube.js 加载后来要最近一次的字幕
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.__xlYtHello === 1 && last) emit(last.url, last.text);
  });
})();
