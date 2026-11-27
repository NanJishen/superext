// 翻译服务（后台，由 background.js 通过 importScripts 加载）：Mtrans 接口调用、批量请求、并发控制、译文缓存
// 对外：translate(texts)、runTest(cfg)
/* ---------- 网页翻译：Mtrans（POST { from, to, text, html } → { result }） ---------- */
// 校验接口地址和域名授权（翻译前检查一次；未授权时 fetch 只会报 Failed to fetch，先检查才能给出准确提示）
async function prepare(cfg) {
  if (!cfg.url) throw new Error('未设置翻译接口');
  let origins;
  try {
    origins = xlOrigins(cfg);
  } catch (e) {
    throw new Error('接口地址无效');
  }
  if (!(await chrome.permissions.contains({ origins }).catch(() => true))) {
    throw new Error('未授权该域名，请到设置页重新保存翻译设置并允许授权');
  }
}

// 从错误响应里尽量取出可读的原因
function errorDetail(raw) {
  try {
    const j = JSON.parse(raw);
    const d = (j.error && j.error.message) || j.detail || j.message;
    if (typeof d === 'string' && d) return d;
  } catch (e) {}
  return raw.replace(/\s+/g, ' ').trim().slice(0, 120); // 取不到时截取响应体一段，便于排查
}

async function call(cfg, body, url = cfg.url) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw new Error(e && e.name === 'TimeoutError' ? '请求超时' : '无法连接翻译接口（请检查地址、网络和证书）');
  }
  const raw = await res.text().catch(() => '');
  if (!res.ok) {
    const detail = errorDetail(raw);
    const err = new Error(`HTTP ${res.status}${detail ? '：' + detail : ''}`);
    err.status = res.status;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error('接口返回的不是 JSON');
  }
}

/* ---------- 批量接口：POST {接口地址}/batch，{ from, to, texts } → { results } ---------- */
// 一次请求翻译多段文字，比逐条请求少得多的网络往返；服务端不支持时自动回退到逐条请求
const batchState = new Map(); // 接口地址 -> true 支持 / false 不支持 / 未知
let batchReady = null;
// 后台休眠再唤醒后，从 storage.session 取回「接口是否支持批量」，避免每次唤醒都重新探测一次（探测失败还会多一轮逐条请求）
const batchLoad = () =>
  (batchReady ||= chrome.storage.session
    .get('batchState')
    .then((r) => Object.entries(r.batchState || {}).forEach(([k, v]) => !batchState.has(k) && batchState.set(k, v)))
    .catch(() => {}));
function batchSetState(url, v) {
  batchState.set(url, v);
  chrome.storage.session.set({ batchState: Object.fromEntries(batchState) }).catch(() => {});
}
const BATCH_ITEMS = 40;
const BATCH_CHARS = 3000;

function batchUrl(url) {
  const u = new URL(url);
  u.pathname = u.pathname.replace(/\/+$/, '') + '/batch';
  return u.toString();
}

async function callBatch(cfg, texts) {
  const json = await call(cfg, { from: cfg.from, to: cfg.target, texts, html: false }, batchUrl(cfg.url));
  const r = json && json.results;
  if (!Array.isArray(r) || r.length !== texts.length || r.some((x) => typeof x !== 'string')) {
    const err = new Error('批量接口返回格式不正确');
    err.unsupported = true;
    throw err;
  }
  return r;
}

function chunkIndexes(idx, texts) {
  const out = [];
  let cur = [];
  let len = 0;
  for (const i of idx) {
    const n = texts[i].length;
    if (cur.length && (cur.length >= BATCH_ITEMS || len + n > BATCH_CHARS)) {
      out.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(i);
    len += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/* ---------- 译文缓存：多个标签页、多次翻译之间共用（后台脚本存活期间有效） ---------- */
const MEM_MAX = 3000;
const mem = new Map();
const memGet = (k) => {
  const v = mem.get(k);
  if (v !== undefined) {
    mem.delete(k);
    mem.set(k, v); // 最近使用的放到最后
  }
  return v;
};
const memSet = (k, v) => {
  mem.delete(k);
  mem.set(k, v);
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value);
};

// 并发数不宜过大：浏览器对同一主机的连接数有限，多出的请求要排队，排队时间也计入超时。
const MAX_ACTIVE = 16;
let active = 0;
const waiters = [];
async function slot(fn) {
  while (active >= MAX_ACTIVE) await new Promise((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    const w = waiters.shift();
    if (w) w();
  }
}

// 单条失败不影响其他条：失败的位置返回 null，并带回第一个错误原因，由页面侧决定是否重试。
// 一条都没成功就连续失败 5 次时，认为服务不可用，剩下的不再尝试。
async function translate(texts) {
  if (!Array.isArray(texts) || !texts.length || texts.some((t) => typeof t !== 'string')) {
    throw new Error('待翻译内容无效');
  }
  const cfg = await xlLoadTranslateCfg();
  await prepare(cfg);
  await batchLoad();

  const prefix = `${cfg.url}\n${cfg.from}\n${cfg.target}\n`;
  const out = new Array(texts.length).fill(null);
  const todo = [];
  texts.forEach((t, i) => {
    const hit = memGet(prefix + t);
    if (hit !== undefined) out[i] = hit;
    else todo.push(i);
  });

  let ok = 0;
  let bad = 0;
  let error = '';
  const put = (i, r) => {
    out[i] = r;
    memSet(prefix + texts[i], r);
    ok++;
  };
  const fail = (e) => {
    bad++;
    error = error || e.message;
  };

  // 逐条请求
  const single = (i) =>
    slot(async () => {
      if (!ok && bad >= 5) return;
      try {
        const json = await call(cfg, { from: cfg.from, to: cfg.target, text: texts[i], html: false });
        if (!json || typeof json.result !== 'string') throw new Error('接口返回格式不正确');
        put(i, json.result);
      } catch (e) {
        fail(e);
      }
    });

  if (todo.length > 1 && batchState.get(cfg.url) !== false) {
    const retry = []; // 批量失败、需要改为逐条请求的位置
    await Promise.all(
      chunkIndexes(todo, texts).map((ch) =>
        slot(async () => {
          if (!ok && bad >= 5) return;
          try {
            const r = await callBatch(cfg, ch.map((i) => texts[i]));
            batchSetState(cfg.url, true);
            ch.forEach((i, k) => put(i, r[k]));
          } catch (e) {
            const unsupported = e.unsupported || [404, 405, 415, 501].includes(e.status);
            if (unsupported && batchState.get(cfg.url) !== true) batchSetState(cfg.url, false);
            if (unsupported || (e.status >= 400 && e.status < 500)) retry.push(...ch);
            else fail(e); // 网络错误、超时、5xx：交给页面侧重试
          }
        })
      )
    );
    await Promise.all(retry.map(single)); // 在 slot 之外执行，避免嵌套占用并发名额
  } else {
    await Promise.all(todo.map(single));
  }
  return { translations: out, error };
}

// 设置页「测试连接」：用当前填写的内容发请求，并检测是否支持批量接口
async function runTest(cfg) {
  await prepare(cfg);
  const lines = [];
  const t0 = Date.now();
  try {
    const json = await call(cfg, { from: cfg.from, to: cfg.target, text: 'Hello', html: false });
    lines.push(`POST ${cfg.url}`, `✓ ${Date.now() - t0}ms ${JSON.stringify(json).slice(0, 120)}`);
  } catch (e) {
    return [`POST ${cfg.url}`, `✗ ${e.message}`];
  }
  const bu = batchUrl(cfg.url);
  const t1 = Date.now();
  try {
    const r = await callBatch(cfg, ['Hello', 'World']);
    batchSetState(cfg.url, true);
    lines.push(`POST ${bu}`, `✓ ${Date.now() - t1}ms ${JSON.stringify(r).slice(0, 120)}`);
  } catch (e) {
    lines.push(`POST ${bu}`, `✗ ${e.message}（不支持批量，翻译时会自动改为逐条请求，速度较慢）`);
  }
  return lines;
}
