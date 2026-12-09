// 二维码识别（离屏文档）：在本机用 ZXing（WASM）识别图片里的二维码，也负责把结果复制到剪贴板。
// Service Worker 里没有 DOM（没有 Image / canvas / 剪贴板），所以由后台 qr.js 创建离屏文档、通过 XL_MSG.QR_OFFSCREEN 交给本页处理。
// 依赖：shared.js（XL_MSG）、vendor/zxing-reader.iife.js（全局 ZXingWASM）。识别全程在本机进行，图片不会发到任何服务器。
(() => {
  const MAX_SYMBOLS = 32; // 一张图里最多识别的二维码数
  const MAX_EDGE = 4096; // 送去识别的最大边长（像素）
  let prepared = false;

  // 识别一帧画面（Image / canvas / video）里的所有二维码，返回文字数组
  async function scanFrame(frame) {
    const reader = globalThis.ZXingWASM;
    if (!prepared) {
      reader.prepareZXingModule({
        overrides: { locateFile: (name) => chrome.runtime.getURL('vendor/' + name) },
      });
      prepared = true;
    }
    const width = frame.videoWidth || frame.naturalWidth || frame.width;
    const height = frame.videoHeight || frame.naturalHeight || frame.height;
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    // 透明背景的二维码（PNG）先垫一层白底，否则会被当成黑色
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(frame, 0, 0, canvas.width, canvas.height);

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const found = await reader.readBarcodes(pixels, {
      formats: ['QRCode'],
      tryHarder: true,
      tryRotate: true,
      tryInvert: true,
      maxNumberOfSymbols: MAX_SYMBOLS,
    });
    return found.filter((item) => item.isValid && item.text).map((item) => item.text);
  }

  // source：图片地址（data: / blob:）；crop：[left, top, right, bottom, 视口宽, 视口高]，
  // 表示整张截图里只识别其中这一块（跨域图片读不到像素，退而求其次用截图裁出来）
  async function decodeImage({ source, crop }) {
    // 只加载 data 图片（页面脚本、截图都是这种）：不让本页去请求任意网址
    if (typeof source !== 'string' || !source.startsWith('data:image/')) throw new Error('无法读取所选图片。');
    const image = new Image();
    // 离屏文档没有渲染循环，HTMLImageElement.decode() 可能一直不返回，所以用 onload
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('无法读取所选图片。'));
      image.src = source;
    });
    if (!crop) return scanFrame(image);

    const [left, top, right, bottom, viewportWidth, viewportHeight] = crop;
    const sx = image.naturalWidth / viewportWidth;
    const sy = image.naturalHeight / viewportHeight;
    const width = (right - left) * sx;
    const height = (bottom - top) * sy;
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(image, left * sx, top * sy, width, height, 0, 0, canvas.width, canvas.height);
    return scanFrame(canvas);
  }

  // 离屏文档拿不到焦点，navigator.clipboard.writeText 用不了，只能走 execCommand
  function copyText(text) {
    const field = document.createElement('textarea');
    field.value = text;
    document.body.append(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error('复制失败，请重新扫描。');
    } finally {
      field.remove();
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    // 只接受扩展后台发来的指令：网页里的内容脚本（sender.tab）不行
    if (!message || message.type !== XL_MSG.QR_OFFSCREEN || sender.id !== chrome.runtime.id || sender.tab) return;
    (async () => {
      if (message.op === 'copy') return void copyText(String(message.text));
      if (message.op === 'decode') return [...new Set(await decodeImage(message))];
      throw new Error('无效操作');
    })().then(
      (values) => reply({ ok: true, values }),
      (error) => reply({ ok: false, message: error.message })
    );
    return true;
  });
})();
