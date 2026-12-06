// 译文缓存：内存（最近使用的 3000 条）+ IndexedDB（跨会话保存，上限 2 万条，超出时淘汰最久没用的）。
// 后台脚本约 30 秒没有活动就会休眠，内存里的缓存随之消失，所以要保存到 IndexedDB；浏览器重启后同一个网站再翻译也直接命中，
// 不再发请求（对按字数收费的 AI 服务尤其省）。IndexedDB 不受 storage 的配额限制，也不需要额外权限。
// 存储后端是可替换的（makeTrCache 的第一个参数），所以淘汰、批量写入等逻辑可以在 Node 里直接测试；浏览器里用 idbBackend()。
// 持久层出任何错都不影响翻译：只是退化成内存缓存。

function makeTrCache(backend, o) {
  const opt = { memMax: 3000, maxEntries: 20000, trimTo: 16000, flushMs: 1500, trimEvery: 500, ...(o || {}) };
  const mem = new Map();
  let queue = new Map(); // 等待写入持久层：键 → [值, 使用时间]
  let timer = 0;
  let writes = 0;
  const c = { persist: true };

  const memSet = (k, v) => {
    mem.delete(k);
    mem.set(k, v); // Map 的顺序 = 最近使用的在最后
    if (mem.size > opt.memMax) mem.delete(mem.keys().next().value);
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(() => void c.flush(), opt.flushMs);
  };
  const usable = () => c.persist && backend;

  // 取一批：先内存，再持久层；持久层命中的提升到内存，并刷新它的使用时间（LRU）。返回 Map（只含命中的）
  c.getMany = async (keys) => {
    const out = new Map();
    const miss = [];
    for (const k of keys) {
      const v = mem.get(k);
      if (v === undefined) miss.push(k);
      else {
        mem.delete(k);
        mem.set(k, v);
        out.set(k, v);
      }
    }
    if (miss.length && usable()) {
      try {
        const got = await backend.getMany(miss);
        const ts = Date.now();
        for (const [k, v] of got) {
          memSet(k, v);
          out.set(k, v);
          queue.set(k, [v, ts]);
        }
        if (got.size) schedule();
      } catch (e) {}
    }
    return out;
  };

  // 写入：内存里立即可用，持久层攒一批再写
  c.set = (k, v) => {
    memSet(k, v);
    if (usable()) {
      queue.set(k, [v, Date.now()]);
      schedule();
    }
  };

  c.flush = async () => {
    clearTimeout(timer);
    timer = 0;
    if (!queue.size) return;
    const entries = [...queue].map(([k, [v, ts]]) => [k, v, ts]);
    queue = new Map();
    if (!usable()) return;
    try {
      await backend.putMany(entries);
      writes += entries.length;
      if (writes >= opt.trimEvery) {
        writes = 0;
        const n = await backend.size();
        if (n > opt.maxEntries) await backend.trimOldest(n - opt.trimTo);
      }
    } catch (e) {}
  };

  c.clear = async () => {
    mem.clear();
    queue = new Map();
    clearTimeout(timer);
    timer = 0;
    if (backend) await backend.clear().catch(() => {});
  };

  return c;
}

// 浏览器里的 IndexedDB 后端。表 c：{ k 键, v 译文, ts 最后使用时间 }，ts 上有索引，淘汰时从最旧的开始删
function idbBackend(name) {
  let dbp = null;
  const open = () =>
    (dbp ||= new Promise((resolve, reject) => {
      const rq = indexedDB.open(name || 'xl-trcache', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('c', { keyPath: 'k' }).createIndex('ts', 'ts');
      rq.onsuccess = () => {
        rq.result.onclose = () => (dbp = null); // 浏览器回收了连接：下次重新打开
        resolve(rq.result);
      };
      rq.onerror = () => {
        dbp = null;
        reject(rq.error);
      };
    }));
  // 在一个事务里执行 fn(store)；fn 只能发起 IndexedDB 请求（不能 await 别的），事务完成时返回 fn 的结果
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction('c', mode);
      const result = fn(t.objectStore('c'));
      t.oncomplete = () => resolve(result);
      t.onerror = t.onabort = () => reject(t.error || new Error('IndexedDB 事务失败'));
    });
  };
  return {
    getMany: (keys) =>
      run('readonly', (st) => {
        const out = new Map();
        for (const k of keys) {
          const rq = st.get(k);
          rq.onsuccess = () => rq.result && typeof rq.result.v === 'string' && out.set(k, rq.result.v);
        }
        return out;
      }),
    putMany: (entries) =>
      run('readwrite', (st) => {
        for (const [k, v, ts] of entries) st.put({ k, v, ts });
      }),
    size: () =>
      run('readonly', (st) => {
        const box = { n: 0 };
        st.count().onsuccess = (e) => (box.n = e.target.result);
        return box;
      }).then((box) => box.n),
    trimOldest: (n) =>
      run('readwrite', (st) => {
        let left = n;
        st.index('ts').openCursor().onsuccess = (e) => {
          const cur = e.target.result;
          if (cur && left-- > 0) {
            cur.delete();
            cur.continue();
          }
        };
      }),
    clear: () => run('readwrite', (st) => void st.clear()),
  };
}

// 缓存键里的「服务签名」：开启的翻译服务及顺序，加上 AI 服务用的模型和额外提示词。
// 换了服务、模型或改了提示词，签名就变，旧译文不会再命中（它们不是新设置会产生的译文）。简单的 32 位字符串哈希，够区分即可
function trHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
function trServiceSig(order, ai) {
  const parts = order.map((id) => {
    const c = ai && ai[id];
    return id === 'openai' || id === 'claude' || id === 'gemini' ? `${id}:${(c && c.model) || ''}:${trHash((ai && ai.prompt) || '')}` : id;
  });
  return trHash(parts.join('|'));
}
