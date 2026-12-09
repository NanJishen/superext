// 测试用的模拟环境：假的 chrome API、假的 DOM，以及在 vm 里按顺序执行扩展脚本
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// 万能桩：任何属性、调用都返回另一个桩；可以当作字符串、可迭代，不会被当成 Promise
function stub() {
  const f = function () {};
  return new Proxy(f, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'then' || typeof k === 'symbol') return undefined;
      if (k === 'length') return 0;
      if (k === 'toString' || k === 'valueOf') return () => '';
      return stub();
    },
    set: () => true,
    apply: () => stub(),
    construct: () => stub(),
  });
}

// 万能 chrome 函数：调用返回 Promise；最后一个参数是回调时也会异步调用它
function fnStub() {
  const f = (...args) => {
    const cb = args[args.length - 1];
    if (typeof cb === 'function') Promise.resolve().then(() => cb([]));
    return Promise.resolve({});
  };
  return new Proxy(f, {
    get(t, k) {
      if (k === Symbol.toPrimitive || k === 'toString' || k === 'valueOf') return () => '';
      if (k === 'then' || typeof k === 'symbol') return undefined;
      return fnStub();
    },
    set: () => true,
  });
}

const isPlain = (v) => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

// 以 obj 为准，没写到的属性回退到万能桩
function withFallback(obj) {
  return new Proxy(obj, {
    get(t, k) {
      if (k in t) return isPlain(t[k]) ? withFallback(t[k]) : t[k];
      if (typeof k === 'symbol' || k === 'then') return undefined;
      return fnStub();
    },
  });
}

// 内存版 storage 区域
function memArea(init = {}) {
  const d = JSON.parse(JSON.stringify(init));
  const keysOf = (k) => (typeof k === 'string' ? [k] : Array.isArray(k) ? k : Object.keys(k));
  return {
    data: d,
    async get(k) {
      if (k == null) return JSON.parse(JSON.stringify(d));
      const out = {};
      for (const x of keysOf(k)) {
        if (x in d) out[x] = JSON.parse(JSON.stringify(d[x]));
        else if (typeof k === 'object' && !Array.isArray(k)) out[x] = k[x];
      }
      return out;
    },
    async set(o) {
      Object.assign(d, JSON.parse(JSON.stringify(o)));
    },
    async remove(k) {
      [].concat(k).forEach((x) => delete d[x]);
    },
  };
}

function makeChrome(over = {}) {
  return withFallback({
    runtime: { id: 'testid', getURL: (p = '') => 'chrome-extension://testid/' + String(p).replace(/^\//, ''), getManifest: () => ({ version: 'test', action: {} }) },
    ...over,
  });
}

// 在新的 vm 环境里执行后台脚本（模拟 service worker + importScripts）
function loadBackground(over = {}) {
  const listeners = { startup: [], installed: [], alarm: [], storageChanged: [] }; // 多个模块都会注册这些事件，所以用数组
  const store = { local: memArea(), sync: memArea(), session: memArea() };
  const alarms = new Map();
  const log = { notifications: [], windows: [], menuUpdates: [] };
  const chrome = makeChrome({
    runtime: {
      id: 'testid',
      getURL: (p = '') => 'chrome-extension://testid/' + String(p).replace(/^\//, ''),
      getManifest: () => ({ version: 'test', action: { default_title: 't' } }),
      onMessage: { addListener: (f) => (listeners.message = f) },
      onInstalled: { addListener: (f) => listeners.installed.push(f) },
      onStartup: { addListener: (f) => listeners.startup.push(f) },
      openOptionsPage() {},
      lastError: undefined, // 回调式 API 检查它；缺省时会落到万能桩（真值）被当成出错
    },
    storage: { ...store, onChanged: { addListener: (f) => listeners.storageChanged.push(f) } },
    alarms: {
      create: async (name, o) => alarms.set(name, o.when),
      clear: async (name) => alarms.delete(name),
      getAll: async () => [...alarms].map(([name, t]) => ({ name, scheduledTime: t })),
      onAlarm: { addListener: (f) => listeners.alarm.push(f) },
    },
    notifications: { create: async (id, o) => log.notifications.push({ id, ...o }), clear() {}, onClicked: { addListener() {} } },
    windows: { create: async (o) => log.windows.push(o), getLastFocused: async () => { throw new Error('none'); }, update: async () => {} },
    tabs: { onUpdated: { addListener: (f) => (listeners.tabUpdated = f) }, sendMessage: async () => {} },
    // update 同时支持回调写法（qr.js 用）和 Promise 写法（background.js 用）
    contextMenus: { update: (id, o, cb) => (log.menuUpdates.push(JSON.parse(JSON.stringify([id, o]))), typeof cb === 'function' && cb(), Promise.resolve()), create() {}, removeAll: (cb) => cb && cb(), onClicked: { addListener() {} } },
    ...over,
  });
  const ctx = vm.createContext({
    chrome, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, URL, URLSearchParams, AbortSignal,
    crypto: require('node:crypto').webcrypto, fetch: () => Promise.reject(new Error('no network')), TextEncoder, Promise, Date, Math, JSON, Object, Array, Map, Set, Error, String, Number,
  });
  ctx.self = ctx;
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(read(f.replace(/^\//, '')), ctx, { filename: f }));
  vm.runInContext(read('background/background.js'), ctx, { filename: 'background/background.js' });

  // 模拟收到一条消息；返回响应（没有响应则返回 undefined）
  const send = (msg, url = 'chrome-extension://testid/popup/popup.html', tab) =>
    new Promise((resolve) => {
      let responded = false;
      const r = listeners.message(msg, { url, tab }, (x) => ((responded = true), resolve(x === undefined ? x : JSON.parse(JSON.stringify(x))))); // 跨 vm 的对象统一成普通对象，便于断言
      if (!r && !responded) resolve(undefined); // 没有返回 true 也没有同步响应：消息被忽略
    });
  const fire = (name, ...args) => listeners[name].forEach((f) => f(...args)); // 触发某类事件的所有监听器
  return { ctx, chrome, listeners, store, alarms, log, send, fire };
}

module.exports = { root, read, stub, fnStub, withFallback, memArea, makeChrome, loadBackground };
