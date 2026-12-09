// 扫码服务：用真实的 ZXing WASM（vendor/）在 Node 里跑一遍离屏文档 offscreen/qr.js 的识别流程。
// 假的部分只有浏览器 API：Image、canvas（用 PNG 解出的像素代替）、chrome.runtime、fetch（从磁盘读 wasm）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { root, read } = require('./mock.js');

// 最小的 PNG 解码器：8 位、非隔行、RGB / RGBA / 灰度（够读测试图片）
function decodePng(file) {
  const buf = fs.readFileSync(path.join(__dirname, 'fixtures', file));
  let pos = 8;
  let w = 0, h = 0, type = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]; assert.equal(data[8], 8); assert.equal(data[12], 0); }
    if (name === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? out[y * stride + i - bpp] : 0;
      const b = y ? out[(y - 1) * stride + i] : 0;
      const c = y && i >= bpp ? out[(y - 1) * stride + i - bpp] : 0;
      let v = x;
      if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[y * stride + i] = v & 255;
    }
  }
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const g = type === 0 || type === 4;
    rgba[i * 4] = out[i * bpp];
    rgba[i * 4 + 1] = out[i * bpp + (g ? 0 : 1)];
    rgba[i * 4 + 2] = out[i * bpp + (g ? 0 : 2)];
    rgba[i * 4 + 3] = type === 6 ? out[i * bpp + 3] : type === 4 ? out[i * bpp + 1] : 255;
  }
  return { width: w, height: h, data: rgba };
}

// 加载 offscreen/qr.js：返回 ask(message) —— 模拟后台发来的一条消息，返回响应
function loadOffscreen() {
  const images = new Map(); // 数据地址 → 解出的像素
  let listener = null;
  const copied = [];
  class FakeCanvas {
    constructor() { this.width = 0; this.height = 0; this.px = null; }
    getContext() {
      const self = this;
      return {
        fillStyle: '',
        fillRect() { self.px = new Uint8ClampedArray(self.width * self.height * 4).fill(255); },
        // 只实现测试用到的：整张画 (3 参数) 和裁剪缩放 (9 参数)，最近邻取样
        drawImage(src, ...a) {
          const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 8 ? a : [0, 0, src.width, src.height, 0, 0, self.width, self.height];
          const out = self.px || (self.px = new Uint8ClampedArray(self.width * self.height * 4).fill(255));
          for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
            const X = Math.min(src.width - 1, Math.floor(sx + (x * sw) / dw)), Y = Math.min(src.height - 1, Math.floor(sy + (y * sh) / dh));
            const o = ((dy + y) * self.width + dx + x) * 4, i = (Y * src.width + X) * 4;
            for (let k = 0; k < 4; k++) out[o + k] = src.data[i + k];
          }
        },
        getImageData: () => ({ data: self.px, width: self.width, height: self.height, colorSpace: 'srgb' }),
      };
    }
    get naturalWidth() { return this.width; }
    get data() { return this.px; } // 作为 drawImage 的来源时，像素就是自己的 px
  }
  class FakeImage {
    set src(v) {
      const px = images.get(v);
      queueMicrotask(() => {
        if (!px) return this.onerror && this.onerror();
        Object.assign(this, { naturalWidth: px.width, naturalHeight: px.height, width: px.width, height: px.height, data: px.data });
        this.onload && this.onload();
      });
    }
  }
  const wasm = fs.readFileSync(path.join(root, 'vendor/zxing_reader.wasm'));
  const body = { append() {} };
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, queueMicrotask, WebAssembly, URL, TextDecoder, TextEncoder, Response, Uint8Array, Uint8ClampedArray, ArrayBuffer, Promise, Symbol, Object, Array, Math, Error, Map, Set, Blob, performance,
    document: {
      createElement: (tag) => (tag === 'canvas' ? new FakeCanvas() : { select() {}, remove() {}, set value(v) { copied.push(v); } }),
      body, execCommand: () => true,
    },
    Image: FakeImage,
    // locateFile 给出的地址必须正是 vendor/ 下的 wasm 文件，否则真实浏览器里会 404
    fetch: async (url) => {
      assert.equal(String(url), 'chrome-extension://testid/vendor/zxing_reader.wasm');
      return new Response(wasm, { headers: { 'content-type': 'application/wasm' } });
    },
    chrome: { runtime: { id: 'testid', getURL: (p) => 'chrome-extension://testid/' + p, onMessage: { addListener: (f) => (listener = f) } } },
  });
  ctx.globalThis = ctx;
  for (const f of ['shared/shared.js', 'vendor/zxing-reader.iife.js', 'offscreen/qr.js']) vm.runInContext(read(f) + (f.includes('iife') ? '\n;globalThis.ZXingWASM = ZXingWASM;' : ''), ctx, { filename: f });
  const ask = (message, sender = { id: 'testid' }) => new Promise((resolve) => {
    const r = listener(message, sender, (x) => resolve(x === undefined ? x : JSON.parse(JSON.stringify(x)))); // 跨 vm 的对象统一成普通对象，便于断言
    if (!r) resolve(undefined); // 消息被忽略
  });
  const T = vm.runInContext('XL_MSG', ctx).QR_OFFSCREEN;
  return { ask, T, copied, add: (url, file) => images.set(url, decodePng(file)) };
}

const decode = (o, source, crop) => o.ask({ type: o.T, op: 'decode', source, crop });

test('识别：单个二维码', async () => {
  const o = loadOffscreen();
  o.add('data:image/png;base64,SINGLE', 'qr-single.png');
  assert.deepEqual(await decode(o, 'data:image/png;base64,SINGLE'), { ok: true, values: ['https://example.com/hello?x=1'] });
});

test('识别：一张图里的多个二维码（含中文），颜色反转的二维码，空白图没有结果', async () => {
  const o = loadOffscreen();
  o.add('data:image/png;base64,MULTI', 'qr-multi.png');
  o.add('data:image/png;base64,INV', 'qr-inverted.png');
  o.add('data:image/png;base64,BLANK', 'blank.png');
  const multi = await decode(o, 'data:image/png;base64,MULTI');
  assert.deepEqual([...multi.values].sort(), ['https://example.com/hello?x=1', '第二个二维码：中文内容 测试'].sort());
  assert.deepEqual((await decode(o, 'data:image/png;base64,INV')).values, ['https://example.com/hello?x=1']);
  assert.deepEqual((await decode(o, 'data:image/png;base64,BLANK')).values, []);
});

test('识别：crop 只识别截图里的一块（跨域图片的路径）；视口尺寸和截图尺寸不同时按比例换算', async () => {
  const o = loadOffscreen();
  o.add('data:image/png;base64,MULTI', 'qr-multi.png'); // 800×400，左边一个二维码在 (40,50)–(340,350)，右边在 (460,70)–(720,330)
  // 视口是 400×200（截图是 2 倍分辨率）：左半边 = 视口里 (0,0)–(200,200)
  const left = await decode(o, 'data:image/png;base64,MULTI', [0, 0, 200, 200, 400, 200]);
  assert.deepEqual(left.values, ['https://example.com/hello?x=1']);
  const right = await decode(o, 'data:image/png;base64,MULTI', [200, 0, 400, 200, 400, 200]);
  assert.deepEqual(right.values, ['第二个二维码：中文内容 测试']);
});

test('复制到剪贴板；图片读不出来时报错而不是挂起；未知指令被拒绝', async () => {
  const o = loadOffscreen();
  assert.deepEqual(await o.ask({ type: o.T, op: 'copy', text: 'a\nb' }), { ok: true });
  assert.deepEqual(o.copied, ['a\nb']);
  const bad = await decode(o, 'data:image/png;base64,NOPE');
  assert.equal(bad.ok, false);
  assert.match(bad.message, /无法读取/);
  assert.equal((await o.ask({ type: o.T, op: 'rm -rf' })).ok, false);
});

test('只加载 data 图片：网址、扩展内部地址一律拒绝（不让离屏文档去请求任意地址）', async () => {
  const o = loadOffscreen();
  for (const source of ['https://evil.example/x.png', 'chrome-extension://testid/icons/16.png', 'blob:https://a/b', 'javascript:1', undefined, 42]) {
    const r = await decode(o, source);
    assert.equal(r.ok, false, String(source));
  }
});

test('离屏文档只听扩展后台的消息：网页内容脚本（带 tab）、别的扩展、别的类型都忽略', async () => {
  const o = loadOffscreen();
  o.add('data:image/png;base64,SINGLE', 'qr-single.png');
  const m = { type: o.T, op: 'decode', source: 'data:image/png;base64,SINGLE' };
  assert.equal(await o.ask(m, { id: 'testid', tab: { id: 1 } }), undefined);
  assert.equal(await o.ask(m, { id: 'other' }), undefined);
  assert.equal(await o.ask({ ...m, type: 'xl-something' }), undefined);
  assert.equal(await o.ask(null), undefined);
});
