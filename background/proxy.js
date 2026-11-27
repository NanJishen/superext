// 后台代理模块（由 background.js 通过 importScripts 加载，依赖 shared.js、proxy-core.js）：
//   · 把设置编译成 PAC 脚本并交给浏览器（chrome.proxy）
//   · 下载 / 更新 GeoIP、Geosite 列表
//   · 为 HTTP / HTTPS 代理自动填写用户名密码
const PX_CFG = 'proxyCfg';
const PX_GEO = 'proxyGeo';

async function pxLoad() {
  const r = await chrome.storage.local.get([PX_CFG, PX_GEO]);
  const geo = r[PX_GEO] || {};
  return { cfg: xlProxyCfg(r[PX_CFG]), geo: { site: geo.site || {}, ip: geo.ip || {}, time: geo.time || 0, tried: geo.tried || 0 } };
}

// 应用当前设置。关闭时清除本扩展的代理设置，交还给浏览器 / 系统
async function pxApply() {
  const { cfg, geo } = await pxLoad();
  if (cfg.mode === 'off') {
    await chrome.proxy.settings.clear({ scope: 'regular' });
    pxSchedule(cfg);
    return { ok: true, mode: 'off', errors: [], warnings: [] };
  }
  const c = xlProxyCompile(cfg, geo);
  if (c.errors.length) return { ok: false, mode: cfg.mode, errors: c.errors, warnings: c.warnings };
  if (cfg.mode === 'global') {
    // 全局代理不需要 PAC：直接交给 Chrome 的 fixed_servers
    await chrome.proxy.settings.set({ value: xlProxyFixed(c.servers[c.active]), scope: 'regular' });
  } else {
    // mandatory：PAC 出错时不回退到直连，避免悄悄绕过代理
    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: c.pac, mandatory: true } },
      scope: 'regular',
    });
  }
  pxSchedule(cfg);
  const st = await chrome.proxy.settings.get({}).catch(() => null);
  return {
    ok: true,
    mode: cfg.mode,
    errors: [],
    warnings: c.warnings,
    bytes: c.pac.length,
    control: st && st.levelOfControl, // controlled_by_this_extension 才表示生效
  };
}

// 下载规则里引用到的所有 geosite / geoip 列表；单个失败不影响其他，旧数据保留
async function pxFetchText(url) {
  const origins = xlOrigins({ url });
  if (!(await chrome.permissions.contains({ origins }))) throw new Error('未授权访问 ' + origins[0] + '，请在设置页点「保存并应用」时允许授权');
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

// 按顺序尝试多个下载地址，第一个成功的为准
async function pxFetchFirst(tpls, name) {
  let last = new Error('没有可用的下载地址');
  for (const t of tpls) {
    try {
      return await pxFetchText(xlGeoUrl(t, name));
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

// Geosite：v2fly 源文件里的 include: 也一并下载合并（最多 3 层、40 个文件，避免循环引用）
async function pxLoadSite(name, tpls, seen, depth) {
  const p = xlParseGeoList(await pxFetchFirst(tpls, name));
  if (depth < 3) {
    for (const inc of p.inc) {
      if (seen.has(inc) || seen.size >= 40) continue;
      seen.add(inc);
      try {
        const q = await pxLoadSite(inc, tpls, seen, depth + 1);
        for (const k of ['s', 'f', 'k']) q[k].forEach((x) => p[k].add(x));
      } catch (e) {} // 引用的分类下载失败时忽略，不影响主列表
    }
  }
  return p;
}

async function pxUpdateGeo() {
  const { cfg, geo } = await pxLoad();
  const pr = xlParseRules(cfg.rules, xlParseServers(cfg.servers).list);
  const jobs = [...pr.sites.map((n) => ['site', n]), ...pr.ips.map((n) => ['ip', n])];
  const lines = [];
  if (!jobs.length) return ['规则里没有 GEOSITE / GEOIP，无需更新'];
  const src = xlGeoSources(cfg);

  await Promise.all(
    jobs.map(async ([kind, name]) => {
      const label = (kind === 'site' ? 'geosite:' : 'geoip:') + name;
      try {
        if (kind === 'site') {
          const p = await pxLoadSite(name, src.site, new Set([name]), 0);
          const n = p.s.size + p.f.size + p.k.size;
          if (!n) throw new Error('列表为空或格式不认识');
          geo.site[name] = { s: [...p.s], f: [...p.f], k: [...p.k] };
          lines.push(`✓ ${label}  ${n} 条`);
        } else {
          const flat = xlMergeRanges(xlParseGeoList(await pxFetchFirst(src.ip, name)).ip);
          if (!flat.length) throw new Error('列表为空或格式不认识');
          geo.ip[name] = flat;
          lines.push(`✓ ${label}  ${flat.length / 2} 段`);
        }
      } catch (e) {
        lines.push(`✗ ${label}  ${e && e.name === 'TimeoutError' ? '请求超时' : e.message}`);
      }
    })
  );
  // time = 最近一次成功更新；tried = 最近一次尝试（全部失败时不刷新 time，周期到了会继续重试）
  geo.tried = Date.now();
  if (lines.some((l) => l[0] === '✓')) geo.time = geo.tried;
  await chrome.storage.local.set({ [PX_GEO]: geo });
  return lines.sort();
}

/* ---------- 规则库自动更新：按设置的周期（天）更新 ---------- */
// 每小时检查一次是否到期（比一个长周期的闹钟可靠：浏览器关闭、电脑休眠后再打开也会补上）；
// 全部下载失败时 6 小时内不重试，避免反复请求
function pxSchedule(cfg) {
  try {
    if (cfg.mode === 'rules' && cfg.updateDays > 0) chrome.alarms.create('px-geo', { delayInMinutes: 1, periodInMinutes: 60 });
    else chrome.alarms.clear('px-geo');
  } catch (e) {}
}

async function pxAutoUpdate() {
  const { cfg, geo } = await pxLoad();
  if (cfg.mode !== 'rules' || !cfg.updateDays) return;
  const pr = xlParseRules(cfg.rules, xlParseServers(cfg.servers).list);
  if (!pr.sites.length && !pr.ips.length) return;
  const now = Date.now();
  const missing = pr.sites.some((n) => !geo.site[n]) || pr.ips.some((n) => !geo.ip[n]);
  const due = missing || now - geo.time >= cfg.updateDays * 864e5;
  if (!due || now - geo.tried < 6 * 36e5) return;
  await pxUpdateGeo();
  await pxApply();
}

try {
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === 'px-geo') pxAutoUpdate().catch(() => {});
  });
  chrome.runtime.onStartup.addListener(() => {
    pxLoad().then(({ cfg }) => {
      pxSchedule(cfg);
      return pxAutoUpdate();
    }).catch(() => {});
  });
} catch (e) {}

/* ---------- 代理认证（仅 HTTP / HTTPS 代理；Chrome 不支持 SOCKS 认证） ---------- */
// 需要在 Service Worker 顶层注册；同一请求只回答一次，密码错误时不会无限重试
const pxTried = new Set();
try {
  chrome.webRequest.onAuthRequired.addListener(
    (d, cb) => {
      if (!d.isProxy || pxTried.has(d.requestId)) return cb({});
      pxTried.add(d.requestId);
      setTimeout(() => pxTried.delete(d.requestId), 60000);
      chrome.storage.local
        .get(PX_CFG)
        .then((r) => {
          const host = String((d.challenger && d.challenger.host) || '').toLowerCase();
          const port = String(d.challenger && d.challenger.port);
          const s = xlParseServers(xlProxyCfg(r[PX_CFG]).servers).list.find((x) => x.user && x.host.toLowerCase() === host && x.port === port);
          cb(s ? { authCredentials: { username: s.user, password: s.pass } } : {});
        })
        .catch(() => cb({}));
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking']
  );
} catch (e) {}
