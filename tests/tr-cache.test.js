const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'background', 'tr-cache.js'), 'utf8');
const { makeTrCache, trServiceSig, trHash } = new Function(src + '\nreturn { makeTrCache, trServiceSig, trHash };')();

// 内存假后端：和 idbBackend 同样的接口；ts 越小越旧
function fakeBackend() {
  const rows = new Map();
  const calls = { get: 0, put: 0, trim: 0 };
  return {
    rows,
    calls,
    getMany: async (keys) => {
      calls.get++;
      return new Map(keys.filter((k) => rows.has(k)).map((k) => [k, rows.get(k).v]));
    },
    putMany: async (entries) => {
      calls.put++;
      for (const [k, v, ts] of entries) rows.set(k, { v, ts });
    },
    size: async () => rows.size,
    trimOldest: async (n) => {
      calls.trim++;
      for (const [k] of [...rows].sort((a, b) => a[1].ts - b[1].ts).slice(0, n)) rows.delete(k);
    },
    clear: async () => rows.clear(),
  };
}
const quick = { flushMs: 0 };

test('缓存：写入后内存立即命中；只返回命中的键', async () => {
  const c = makeTrCache(null, quick);
  c.set('a', '甲');
  const r = await c.getMany(['a', 'b']);
  assert.deepEqual([...r], [['a', '甲']]);
});

test('缓存：持久化 —— flush 后写入后端，新实例（模拟浏览器重启）能读到并提升到内存', async () => {
  const be = fakeBackend();
  const c1 = makeTrCache(be, quick);
  c1.set('k1', 'v1');
  c1.set('k2', 'v2');
  await c1.flush();
  assert.equal(be.rows.size, 2);
  const c2 = makeTrCache(be, quick);
  assert.deepEqual([...(await c2.getMany(['k1', 'zz']))], [['k1', 'v1']]);
  const before = be.calls.get;
  await c2.getMany(['k1']);
  assert.equal(be.calls.get, before, '第二次从内存取，不再查后端');
});

test('缓存：命中会刷新使用时间（LRU），淘汰的是最久没用的', async () => {
  const be = fakeBackend();
  be.rows.set('old', { v: 'o', ts: 1 });
  be.rows.set('mid', { v: 'm', ts: 2 });
  be.rows.set('new', { v: 'n', ts: 3 });
  const c = makeTrCache(be, { ...quick, maxEntries: 3, trimTo: 2, trimEvery: 1 });
  await c.getMany(['old']); // old 被用到：ts 刷新为现在
  await c.flush();
  c.set('x', 'xv'); // 第 4 条：超出上限
  await c.flush();
  assert.equal(be.rows.has('mid'), false, '最久没用的 mid 被淘汰');
  assert.equal(be.rows.has('old'), true, '刚用过的 old 保留');
  assert.ok(be.rows.size <= 2 + 0);
});

test('缓存：内存层按最近使用淘汰', async () => {
  const c = makeTrCache(null, { ...quick, memMax: 3 });
  for (const k of ['a', 'b', 'c']) c.set(k, k);
  await c.getMany(['a']); // a 变成最近使用
  c.set('d', 'd'); // 挤掉最久没用的 b
  const r = await c.getMany(['a', 'b', 'c', 'd']);
  assert.deepEqual([...r.keys()].sort(), ['a', 'c', 'd']);
});

test('缓存：关闭持久化后不碰后端；出错不影响使用；清除全部', async () => {
  const be = fakeBackend();
  const c = makeTrCache(be, quick);
  c.persist = false;
  c.set('a', '1');
  await c.flush();
  await c.getMany(['zz']);
  assert.deepEqual(be.calls, { get: 0, put: 0, trim: 0 });
  assert.deepEqual([...(await c.getMany(['a']))], [['a', '1']], '内存仍然可用');

  const bad = { getMany: async () => { throw new Error('boom'); }, putMany: async () => { throw new Error('boom'); }, size: async () => 0, trimOldest: async () => {}, clear: async () => { throw new Error('boom'); } };
  const c2 = makeTrCache(bad, quick);
  c2.set('x', 'y');
  await c2.flush();
  assert.deepEqual([...(await c2.getMany(['x', 'q']))], [['x', 'y']]);
  await c2.clear();
  assert.equal((await c2.getMany(['x'])).size, 0, '清除后内存也空了');

  c.persist = true;
  c.set('p', 'q');
  await c.flush();
  await c.clear();
  assert.equal(be.rows.size, 0);
});

test('服务签名：换服务、模型、提示词都会变；顺序变也会变；相同输入稳定', () => {
  const ai = { openai: { model: 'gpt-x' }, claude: { model: 'c-1' }, gemini: { model: 'g-1' }, prompt: '术语：A=甲' };
  const s = (order, a = ai) => trServiceSig(order, a);
  assert.equal(s(['microsoft', 'google']), s(['microsoft', 'google']));
  assert.notEqual(s(['microsoft', 'google']), s(['google', 'microsoft']));
  assert.notEqual(s(['microsoft']), s(['microsoft', 'google']));
  assert.notEqual(s(['openai']), s(['openai'], { ...ai, openai: { model: 'gpt-y' } }), '换模型');
  assert.notEqual(s(['openai']), s(['openai'], { ...ai, prompt: '' }), '改提示词');
  assert.equal(s(['microsoft']), s(['microsoft'], { ...ai, prompt: '' }), '没用 AI 时改提示词不影响');
  assert.equal(s(['openai']), s(['openai'], { ...ai, claude: { model: 'other' } }), '没开启的 AI 服务的模型不影响');
  assert.notEqual(trHash('a'), trHash('b'));
});
