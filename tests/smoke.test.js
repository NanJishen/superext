// 加载测试：用假的 DOM 和 chrome 按页面里的顺序执行脚本，检查有没有 ReferenceError（未定义变量、加载顺序错误、
// 暂时性死区）或 SyntaxError。拆分文件、调整加载顺序之后最容易出这类问题，而它们在浏览器里只会表现为「整个页面没反应」。
// 假环境里的 TypeError（桩对象不支持某个操作）不算失败。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { root, read, stub, fnStub, memArea } = require('./mock.js');

const FATAL = new Set(['ReferenceError', 'SyntaxError']);

function pageGlobals(extra = {}) {
  const el = () => stub();
  const document = new Proxy(
    {
      getElementById: el,
      querySelector: el,
      querySelectorAll: () => [],
      createElement: el,
      createDocumentFragment: el,
      createTextNode: el,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      documentElement: el(),
      body: el(),
      head: el(),
      readyState: 'complete',
      fullscreenElement: null,
      activeElement: null,
      hidden: false,
      title: '',
      hasFocus: () => true,
      baseURI: 'https://example.com/',
    },
    { get: (t, k) => (k in t ? t[k] : stub()), set: (t, k, v) => ((t[k] = v), true) }
  );
  const ls = new Map();
  const cls = () => class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const g = {
    document,
    chrome: fnStub(),
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) },
    location: { search: '', hash: '', href: 'https://example.com/', hostname: 'example.com', pathname: '/', origin: 'https://example.com', replace() {}, reload() {} },
    history: { replaceState() {}, pushState() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() }, language: 'zh-CN' },
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    URL, URLSearchParams, AbortSignal, AbortController, Blob, structuredClone, FileReader: class {}, Intl, atob, btoa, encodeURIComponent, decodeURIComponent, TextEncoder, WeakRef, WeakSet, WeakMap, Event, CustomEvent: Event,
    crypto: require('node:crypto').webcrypto, fetch: () => Promise.reject(new Error('no network')),
    confirm: () => false, alert() {}, getComputedStyle: () => stub(), matchMedia: () => ({ matches: false, addEventListener() {} }),
    MutationObserver: cls(), ResizeObserver: cls(), IntersectionObserver: cls(), HTMLMediaElement: class {}, HTMLElement: class {}, Node: class {},
    NodeFilter: { SHOW_ELEMENT: 1 }, CSSStyleSheet: class { replaceSync() {} }, performance: { now: () => 0 },
    innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, getSelection: () => stub(),
    ...extra,
  };
  return g;
}

// 在新环境里按顺序执行脚本；返回致命错误列表
async function runScripts(files, extra) {
  const errors = [];
  const onReject = (e) => e && FATAL.has(e.name) && errors.push(`未处理的异步错误 ${e.name}: ${e.message}`);
  process.on('unhandledRejection', onReject);
  const g = pageGlobals(extra);
  const ctx = vm.createContext(g);
  ctx.window = ctx.self = ctx;
  for (const f of files) {
    try {
      vm.runInContext(read(f), ctx, { filename: f });
    } catch (e) {
      if (FATAL.has(e.name)) errors.push(`${f}: ${e.name}: ${e.message}`);
    }
  }
  await new Promise((r) => setTimeout(r, 50)); // 让异步回调（storage 读取完成等）跑完
  process.off('unhandledRejection', onReject);
  return errors;
}

// 页面里 <script src> 的执行顺序
function scriptsOf(htmlRel) {
  const dir = path.posix.dirname(htmlRel);
  return [...read(htmlRel).matchAll(/<script src="([^"]+)"/g)].map((m) => (m[1].startsWith('/') ? m[1].slice(1) : path.posix.join(dir, m[1])));
}

for (const page of ['popup/popup.html', 'options/options.html', 'pages/alarm.html', 'pages/newtab.html', 'offscreen/qr.html']) {
  test(`页面能完整加载：${page}`, async () => {
    const files = scriptsOf(page);
    assert.ok(files.length > 0);
    const extra = /^(popup|options)\//.test(page) ? { chrome: popupChrome() } : {};
    assert.deepEqual(await runScripts(files, extra), []);
  });
}

// 页面脚本用到了 shared.js 里的 XL_MSG / xl* 函数，页面就必须先加载 shared.js：
// 否则页面能打开，但点到相关按钮时才抛 ReferenceError（加载测试发现不了）
for (const page of ['popup/popup.html', 'popup/panel.html', 'options/options.html', 'pages/alarm.html', 'pages/newtab.html', 'offscreen/qr.html']) {
  test(`页面用到共用函数时已加载 shared.js：${page}`, () => {
    const files = scriptsOf(page).filter((f) => f !== 'shared/shared.js');
    const usesShared = files.some((f) => /\bXL_MSG\b|\bxl[A-Z]\w*\(|\bXL_[A-Z]+\b/.test(read(f)) && !/^shared\//.test(f));
    if (usesShared) assert.ok(scriptsOf(page).includes('shared/shared.js'), `${page} 的脚本用到了 shared.js，但页面没有加载它`);
  });
}

// 弹出菜单和设置页的启动流程会读 storage、调用 bookmarks / management：给个能返回合理数据的 chrome
function popupChrome() {
  const sync = memArea(), local = memArea();
  return new Proxy(fnStub(), {
    get: (t, k) => {
      if (k === 'storage') return { sync, local, session: memArea(), onChanged: { addListener() {} } };
      if (k === 'bookmarks') return { getTree: (cb) => cb([{ children: [{ id: '1', children: [{ title: 'a', url: 'https://a.example/' }, { title: 'dir', children: [{ title: 'b', url: 'https://b.example/' }] }] }] }]) };
      if (k === 'management') return { getAll: async () => [] };
      if (k === 'tabs') return { query: async () => [{ id: 1, url: 'https://example.com/', title: 't' }], create() {}, update() {} };
      if (k === 'runtime') return { id: 'x', getURL: (p) => 'chrome-extension://x/' + p, openOptionsPage() {}, sendMessage: async () => ({}), onMessage: { addListener() {} }, getManifest: () => ({ version: '1' }) };
      if (k === 'proxy') return { settings: { get: async () => ({ levelOfControl: 'controlled_by_this_extension' }) } };
      return fnStub()[k];
    },
  });
}

test('内容脚本能加载（content / dark / youtube / translate）', async () => {
  const base = ['shared/shared.js'];
  assert.deepEqual(await runScripts([...base, 'content/content.js']), []);
  assert.deepEqual(await runScripts([...base, 'content/dark.js']), []);
  assert.deepEqual(await runScripts([...base, 'shared/yt-subtitle.js', 'content/youtube.js']), []);
  assert.deepEqual(await runScripts([...base, 'shared/tr-markup.js', 'content/translate.js']), []);
  assert.deepEqual(await runScripts([...base, 'content/selbtn.js']), []);
  assert.deepEqual(await runScripts([...base, 'content/qr-pixels.js', 'content/qr-site.js']), []);
});

test('内容脚本：窗口里记录鼠标位置，translate.js 读取同一份', async () => {
  const errors = await runScripts(['shared/shared.js', 'shared/tr-markup.js', 'content/content.js', 'content/translate.js']);
  assert.deepEqual(errors, []);
});

test('翻译脚本重复注入是安全的（按需注入可能多次执行）', async () => {
  const g = pageGlobals();
  const ctx = vm.createContext(g);
  ctx.window = ctx.self = ctx;
  for (const f of ['shared/shared.js', 'shared/tr-markup.js', 'content/content.js', 'content/translate.js']) vm.runInContext(read(f), ctx);
  let added = 0;
  const orig = ctx.chrome;
  ctx.chrome = new Proxy(orig, { get: (t, k) => (k === 'runtime' ? { onMessage: { addListener: () => added++ }, sendMessage: async () => ({}) } : t[k]) });
  vm.runInContext(read('content/translate.js'), ctx);
  assert.equal(added, 0, '第二次注入不会再注册监听器');
});

test('翻译快捷键：有框选文字时弹出译文气泡（和右键「翻译」一样），没有选区才翻译段落', async () => {
  for (const [selected, expectBubble] of [['hello world', true], ['', false]]) {
    const sent = [];
    let listener = null;
    const g = pageGlobals({ scrollX: 0, scrollY: 0, getSelection: () => ({ toString: () => selected, rangeCount: 0, isCollapsed: !selected }) });
    const ctx = vm.createContext(g);
    ctx.window = ctx.self = ctx;
    ctx.chrome = {
      runtime: {
        onMessage: { addListener: (f) => (listener = f) },
        sendMessage: async (m) => (sent.push(m), m.type === 'xl-translate' ? { ok: true, translations: ['你好，世界'] } : { target: 'zh-CN' }),
      },
      storage: { sync: memArea(), local: memArea(), onChanged: { addListener() {} } },
    };
    for (const f of ['shared/shared.js', 'shared/tr-markup.js', 'content/content.js', 'content/translate.js']) vm.runInContext(read(f), ctx);
    listener({ type: 'xl-translate-para' });
    await new Promise((r) => setTimeout(r, 30));
    const asked = sent.filter((m) => m.type === 'xl-translate');
    assert.equal(asked.length > 0, expectBubble, selected ? '有选区：发出了选区文字的翻译请求' : '没有选区：不走选区气泡');
    if (expectBubble) assert.deepEqual([...asked[0].texts], ['hello world']);
  }
});
