// 二维码识别：取得图片的像素。由后台在右键点击的框架里按需注入，也随 qr-site.js 一起注入到「右键前预览」的网站。
// 返回 { source: PNG 数据地址 }（同源 / 允许跨域读取的图片），
// 或 { crop: [left, top, right, bottom, 视口宽, 视口高] }（跨域图片读不到像素，只给出它在顶层视口里的可见矩形，由后台截图后裁剪）。
// geometryOnly 为 true 时只计算矩形（用于截图前后比对，确认页面没有滚动 / 变化）。
globalThis.xlQrImagePixels = function (image, geometryOnly = false) {
  if (!image?.naturalWidth) return null;
  if (!geometryOnly) {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    try {
      return { source: canvas.toDataURL('image/png') };
    } catch (error) {
      if (error.name !== 'SecurityError') throw error;
    }
  }

  // 跨域图片的像素读不到：只取图片在屏幕上可见的那一块，换算成最顶层视口的坐标（逐层穿过 iframe）
  let frame = window;
  let { left, top, right, bottom } = image.getBoundingClientRect();
  while (true) {
    left = Math.max(0, left);
    top = Math.max(0, top);
    right = Math.min(frame.innerWidth, right);
    bottom = Math.min(frame.innerHeight, bottom);
    if (right <= left || bottom <= top) return null;
    if (frame === frame.top) break;
    const host = frame.frameElement;
    if (!host) return null; // 跨域 iframe 拿不到外层元素，无法换算
    const bounds = host.getBoundingClientRect();
    const sx = bounds.width / host.offsetWidth;
    const sy = bounds.height / host.offsetHeight;
    left = bounds.left + (host.clientLeft + left) * sx;
    right = bounds.left + (host.clientLeft + right) * sx;
    top = bounds.top + (host.clientTop + top) * sy;
    bottom = bounds.top + (host.clientTop + bottom) * sy;
    frame = frame.parent;
  }
  return { crop: [left, top, right, bottom, frame.innerWidth, frame.innerHeight] };
};
