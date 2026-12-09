// 二维码「右键前预览」：只注入到设置页「扫码」里登记的网站（background/qr-sites.js 动态注册）。
// Chrome 在派发页面的 contextmenu 事件之前就已经画好了原生右键菜单，所以不能等右键再识别：
// 鼠标移到图片上（或页面里有疑似二维码的图片）时先在后台识别，把结果登记成一条右键菜单（background/qr-preview.js）。
// 这里不拦截右键，也不改动页面。依赖 shared.js（XL_MSG，由 content.js 同时加载）和 qr-pixels.js。
(() => {
  if (typeof XL_MSG === 'undefined' || globalThis.xlQrSite) return;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  const cache = new WeakMap(); // img → { src, result: Promise<string[]> }
  const send = (message) => chrome.runtime.sendMessage(message);

  // 网站被移出列表：撤掉全部事件，不再识别
  function stop() {
    events.abort();
    chrome.runtime.onMessage.removeListener(onMessage);
    delete globalThis.xlQrSite;
  }

  function onMessage(message, sender, reply) {
    if (!message || message.type !== XL_MSG.QR_SITE) return;
    if (message.op === 'cached-values') {
      // 后台睡着又醒来后，菜单还在但登记表丢了：从页面里已识别的结果里补回
      const image = [...document.images].find((img) => img.currentSrc === message.src && cache.get(img)?.src === message.src);
      if (!image) return;
      cache.get(image).result.then(reply);
      return true;
    }
    if (message.op === 'detach') stop();
  }
  globalThis.xlQrSite = true;
  chrome.runtime.onMessage.addListener(onMessage);

  async function decode(img, src) {
    let pixels = globalThis.xlQrImagePixels(img);
    if (pixels?.crop && /^https?:/.test(src)) {
      // 跨域图片：匿名重新加载一份（对方允许跨域时才读得到像素）
      const anonymous = new Image();
      anonymous.crossOrigin = 'anonymous';
      anonymous.referrerPolicy = 'no-referrer';
      anonymous.src = src;
      await anonymous.decode();
      pixels = globalThis.xlQrImagePixels(anonymous);
    }
    if (!pixels?.source) return [];
    return (await send({ type: XL_MSG.QR_DECODE, source: pixels.source })) || [];
  }

  async function prepare(img, refresh = false) {
    if (!chrome.runtime.id || !img?.naturalWidth || document.hidden) return;
    const src = img.currentSrc || img.src;
    let entry = cache.get(img);
    if (!entry || refresh || entry.src !== src) {
      if (entry) await send({ type: XL_MSG.QR_LABEL, src: entry.src, values: [] });
      entry = { src, result: decode(img, src).catch(() => []) };
      cache.set(img, entry);
    }
    const values = await entry.result;
    // 识别期间图片可能已经换了 / 被移除 / 页面切到后台：结果过期就不登记
    if (!events.signal.aborted && img.isConnected && !document.hidden && cache.get(img) === entry && img.currentSrc === src) {
      await send({ type: XL_MSG.QR_LABEL, src, values });
    }
  }

  // 提前识别：alt / id / 地址里带「二维码」「qr」字样的图片，不用等鼠标移上去
  function prepareMarked(img, refresh) {
    if (img instanceof HTMLImageElement && /二维码|qr(?:[\s_-]*code)?/i.test(img.alt + ' ' + img.id + ' ' + img.getAttribute('src')?.slice(0, 300))) {
      prepare(img, refresh).catch(() => {});
    }
  }
  function warmPage() {
    if (document.hidden) return;
    for (const img of document.images) prepareMarked(img, false);
  }

  document.addEventListener('load', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && (cache.has(img) || img.matches(':hover'))) prepare(img, true).catch(() => {});
    else prepareMarked(img, true);
  }, options);
  for (const name of ['pointerover', 'pointerdown', 'focusin']) {
    document.addEventListener(name, (event) => {
      if (!event.isTrusted) return;
      const img = event.composedPath().find((node) => node instanceof HTMLImageElement);
      if (img) prepare(img).catch(() => {});
    }, options);
  }
  document.addEventListener('visibilitychange', warmPage, options);
  window.addEventListener('focus', warmPage, { signal: events.signal });
  warmPage();
})();
