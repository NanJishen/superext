// 代理核心（纯函数，不调用 chrome API）：解析代理服务器、分流规则、GeoIP / Geosite 列表，并生成 PAC 脚本。
// 后台脚本（应用设置）和设置页（预览、测试）共用。
//
// 规则语法（每行一条，从上到下匹配，先匹配到的生效，类似 Clash）：
//   DOMAIN,example.com,PROXY          完整域名
//   DOMAIN-SUFFIX,example.com,PROXY   域名后缀（含子域名）
//   DOMAIN-KEYWORD,ads,BLOCK          域名关键字
//   IP-CIDR,1.2.3.0/24,DIRECT         IPv4 网段（域名会先在本地解析）
//   GEOSITE,cn,DIRECT                 Geosite 分类（如 cn、google、category-ads-all）
//   GEOIP,cn,DIRECT                   GeoIP 国家（域名会先在本地解析；末尾加 ,no-resolve 则不解析，只匹配 IP 地址）
//   FINAL,PROXY                       以上都不匹配时的默认动作
// 动作：DIRECT 直连 / BLOCK 拦截 / PROXY 默认出口（可在设置页或弹出菜单里选择）/ 也可以写代理服务器的名称

// 规则库来源预设：同时决定 Geosite 和 GeoIP 的下载地址。{name} 替换为规则里的分类名（如 cn）；
// {alias} 在 {name} 的基础上，把 cn / geolocation-!cn / category-ads-all 换成对应的增强列表文件名。
// 同一类有多个地址时按顺序尝试，前一个下载失败（如分类不存在）就用下一个。
const XL_PROXY_SOURCES = {
  metacubex: {
    site: ['https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/{name}.list'],
    ip: ['https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/{name}.list'],
  },
  'metacubex-cdn': {
    site: ['https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/{name}.list'],
    ip: ['https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geoip/{name}.list'],
  },
  loyalsoldier: {
    site: [
      'https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/{alias}.txt',
      'https://raw.githubusercontent.com/Loyalsoldier/domain-list-custom/release/{name}.txt',
    ],
    ip: ['https://raw.githubusercontent.com/Loyalsoldier/geoip/release/text/{name}.txt'],
  },
  'loyalsoldier-cdn': {
    site: [
      'https://cdn.jsdelivr.net/gh/Loyalsoldier/v2ray-rules-dat@release/{alias}.txt',
      'https://cdn.jsdelivr.net/gh/Loyalsoldier/domain-list-custom@release/{name}.txt',
    ],
    ip: ['https://cdn.jsdelivr.net/gh/Loyalsoldier/geoip@release/text/{name}.txt'],
  },
};
const XL_GEO_ALIAS = { cn: 'direct-list', 'geolocation-!cn': 'proxy-list', 'category-ads-all': 'reject-list' };
const xlGeoUrl = (tpl, name) => tpl.replace('{alias}', encodeURIComponent(XL_GEO_ALIAS[name] || name)).replace('{name}', encodeURIComponent(name));

// 当前配置实际使用的下载地址列表；自定义时用设置里填的两个地址
function xlGeoSources(cfg) {
  const p = XL_PROXY_SOURCES[cfg.source];
  return p ? p : { site: [cfg.siteUrl], ip: [cfg.ipUrl] };
}

const XL_PROXY_DEFAULT = {
  mode: 'off', // off 关闭（交还给浏览器 / 系统）/ rules 规则分流 / global 全局代理
  servers: '',
  rules: ['# 从上到下匹配，先匹配到的生效', 'GEOSITE,cn,DIRECT', 'GEOIP,cn,DIRECT', 'FINAL,PROXY'].join('\n'),
  source: 'metacubex-cdn', // 规则库来源：XL_PROXY_SOURCES 里的名称，或 custom（自定义）
  siteUrl: 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/{name}.list', // 仅自定义时使用
  ipUrl: 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geoip/{name}.list',
  updateDays: 7, // 规则库自动更新周期（天）：1 每天 / 7 每周
  active: '', // 默认出口：规则里的 PROXY 和全局代理使用的服务器名称，空表示第一个
};

// 把存储里的设置整理成可靠的配置
function xlProxyCfg(s) {
  s = s || {};
  const str = (v, d) => (typeof v === 'string' && v.trim() ? v : d);
  const siteUrl = str(s.siteUrl, XL_PROXY_DEFAULT.siteUrl);
  const ipUrl = str(s.ipUrl, XL_PROXY_DEFAULT.ipUrl);
  // 没有 source 字段的旧配置：地址和某个预设一致就用该预设，否则视为自定义
  let source = s.source === 'custom' || XL_PROXY_SOURCES[s.source] ? s.source : '';
  if (!source) {
    source = XL_PROXY_DEFAULT.source;
    if (typeof s.siteUrl === 'string' || typeof s.ipUrl === 'string') {
      const hit = Object.keys(XL_PROXY_SOURCES).find((k) => XL_PROXY_SOURCES[k].site[0] === siteUrl && XL_PROXY_SOURCES[k].ip[0] === ipUrl);
      source = hit || 'custom';
    }
  }
  return {
    mode: ['off', 'rules', 'global'].includes(s.mode) ? s.mode : 'off',
    servers: typeof s.servers === 'string' ? s.servers : '',
    rules: typeof s.rules === 'string' ? s.rules : XL_PROXY_DEFAULT.rules,
    source,
    siteUrl,
    ipUrl,
    active: typeof s.active === 'string' ? s.active : '',
    updateDays: [1, 7].includes(Number(s.updateDays)) ? Number(s.updateDays) : XL_PROXY_DEFAULT.updateDays,
  };
}

/* ---------- 下面四个函数会被转成字符串原样嵌入 PAC 脚本：必须自包含（只能互相调用，不能引用外部变量），
   并且特意写成 ES5（用 var、不用箭头函数等），因为 PAC 脚本由浏览器的 PAC 解释器执行，不保证支持新语法 ---------- */
function xlIp4(s) {
  var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s || '');
  if (!m || +m[1] > 255 || +m[2] > 255 || +m[3] > 255 || +m[4] > 255) return -1;
  return ((+m[1] * 256 + +m[2]) * 256 + +m[3]) * 256 + +m[4];
}

// map 的键是 '$' + 域名；从完整域名开始逐级去掉最左边一段来查找
function xlSuffixHit(map, host) {
  var h = host;
  for (;;) {
    if (map['$' + h] === 1) return true;
    var i = h.indexOf('.');
    if (i < 0) return false;
    h = h.slice(i + 1);
  }
}

// a 是排好序、不重叠的 [起, 止, 起, 止, ...] 平铺数组，二分查找
function xlInRanges(a, ip) {
  if (!a || ip < 0) return false;
  var lo = 0, hi = a.length / 2 - 1;
  while (lo <= hi) {
    var mid = Math.floor((lo + hi) / 2);
    if (ip < a[mid * 2]) hi = mid - 1;
    else if (ip > a[mid * 2 + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}

// 返回 [动作令牌, 命中的规则行号]；行号 -1 表示内置规则，0 表示没有规则命中（FINAL 默认动作）。dns(host) 返回 IP 字符串（PAC 里是 dnsResolve）
function xlRoute(host, R, SITES, IPS, FINAL, dns) {
  host = String(host).toLowerCase();
  var ip = xlIp4(host), done = ip >= 0;
  // built-in direct: plain hostnames, local domains, private/loopback IPs
  if (host.indexOf('.') < 0 || /\.(local|lan|localdomain|internal)$/.test(host)) return ['D', -1];
  if (ip >= 0) {
    var a = Math.floor(ip / 16777216), b = Math.floor(ip / 65536) % 256;
    if (a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254)) return ['D', -1];
  }
  for (var i = 0; i < R.length; i++) {
    var r = R[i], t = r[0], v = r[1], hit = false;
    if (t === 'd') hit = host === v;
    else if (t === 's') hit = host === v || (host.length > v.length && host.slice(-v.length - 1) === '.' + v);
    else if (t === 'k') hit = host.indexOf(v) >= 0;
    else if (t === 'gs') {
      var g = SITES[v];
      if (g) {
        hit = xlSuffixHit(g.s, host) || g.f['$' + host] === 1;
        for (var j = 0; !hit && j < g.k.length; j++) hit = host.indexOf(g.k[j]) >= 0;
      }
    } else {
      // IP rules: resolve the host at most once; no-resolve rules skip non-IP hosts
      if (!done && r[4]) continue;
      if (!done) {
        ip = xlIp4(dns(host));
        done = true;
      }
      hit = t === 'c' ? ip >= v[0] && ip <= v[1] : xlInRanges(IPS[v], ip);
    }
    if (hit) return [r[2], r[3]];
  }
  return [FINAL, 0];
}

/* ---------- PAC 必须是纯 ASCII：国际化域名转成 Punycode（Chrome 传给 PAC 的主机名就是 Punycode） ---------- */
function xlAscii(d) {
  if (/^[\x00-\x7f]*$/.test(d)) return d;
  try {
    const h = new URL('http://' + d).hostname;
    return /^[\x00-\x7f]*$/.test(h) ? h : '';
  } catch (e) {
    return '';
  }
}

/* ---------- 解析 ---------- */
// IPv4 网段 → [起, 止]；无效返回 null
function xlCidr(s) {
  const m = /^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/.exec(s);
  if (!m) return null;
  const ip = xlIp4(m[1]);
  const bits = m[2] === undefined ? 32 : +m[2];
  if (ip < 0 || bits > 32) return null;
  const size = Math.pow(2, 32 - bits);
  const start = Math.floor(ip / size) * size;
  return [start, start + size - 1];
}

// 合并重叠 / 相邻的区间，返回平铺数组
function xlMergeRanges(list) {
  const a = list.slice().sort((x, y) => x[0] - y[0]);
  const out = [];
  let cur = null;
  for (const r of a) {
    if (cur && r[0] <= cur[1] + 1) cur[1] = Math.max(cur[1], r[1]);
    else out.push((cur = [r[0], r[1]]));
  }
  return out.flatMap((r) => r);
}

// 代理服务器：每行一个 URL，如 socks5://127.0.0.1:7890#本地 / http://user:pass@host:8080#公司
// 支持 http、https、socks5、socks4。注意 Chrome 不支持 SOCKS 代理的用户名密码认证。
function xlParseServers(text) {
  const list = [];
  const errors = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    let u;
    try {
      u = new URL(line);
    } catch (e) {
      errors.push('代理服务器格式无效：' + line);
      continue;
    }
    const scheme = { 'http:': 'PROXY', 'https:': 'HTTPS', 'socks5:': 'SOCKS5', 'socks:': 'SOCKS5', 'socks4:': 'SOCKS' }[u.protocol];
    const port = u.port || (u.protocol === 'http:' ? '80' : u.protocol === 'https:' ? '443' : '');
    if (!scheme || !u.hostname || !port) {
      errors.push('代理服务器格式无效（需要 协议://主机:端口）：' + line);
      continue;
    }
    let name = '';
    try {
      name = decodeURIComponent(u.hash.slice(1));
    } catch (e) {}
    list.push({
      name: name || `${u.hostname}:${port}`,
      pac: `${scheme} ${u.hostname}:${port}`,
      host: u.hostname,
      port,
      scheme: u.protocol.replace(':', ''),
      user: decodeURIComponent(u.username),
      pass: decodeURIComponent(u.password),
    });
  }
  return { list, errors };
}

// 规则文本 → { rules: [[类型, 值, 动作令牌, 行号]], final, errors, sites, ips }
// 动作令牌：D 直连 / B 拦截 / P0、P1… 第 N 个代理服务器
function xlParseRules(text, servers, active) {
  const rules = [];
  const errors = [];
  const sites = new Set();
  const ips = new Set();
  let final = 'D';
  let finalLine = 0;
  const act = (a) => {
    const u = (a || '').toUpperCase();
    if (u === 'DIRECT') return 'D';
    if (u === 'BLOCK' || u === 'REJECT') return 'B';
    if (u === 'PROXY') return servers.length ? 'P' + Math.max(0, servers.findIndex((s) => s.name === active)) : null;
    const i = servers.findIndex((s) => s.name.toLowerCase() === (a || '').toLowerCase());
    return i >= 0 ? 'P' + i : null;
  };
  String(text || '')
    .split(/\r?\n/)
    .forEach((raw, n) => {
      const line = raw.trim();
      if (!line || line[0] === '#') return;
      const p = line.split(',').map((x) => x.trim());
      const type = p[0].toUpperCase();
      const bad = (why) => errors.push(`规则第 ${n + 1} 行：${why}（${line}）`);
      if (type === 'FINAL' || type === 'MATCH') {
        const a = act(p[1]);
        if (!a) return bad('动作无效或没有可用的代理服务器');
        final = a;
        finalLine = n + 1;
        return;
      }
      const a = act(p[2]);
      if (!p[1]) return bad('缺少匹配内容');
      if (!a) return bad('动作无效或没有可用的代理服务器');
      const v = /^(DOMAIN|DOMAIN-SUFFIX)$/.test(type) ? xlAscii(p[1].toLowerCase()) : p[1].toLowerCase();
      if (!v && /^DOMAIN/.test(type) && type !== 'DOMAIN-KEYWORD') return bad('域名无法转换为 Punycode');
      const nr = /^no-resolve$/i.test(p[3] || '') ? 1 : 0;
      if (type === 'DOMAIN') rules.push(['d', v, a, n + 1]);
      else if (type === 'DOMAIN-SUFFIX') rules.push(['s', v.replace(/^\./, ''), a, n + 1]);
      else if (type === 'DOMAIN-KEYWORD') rules.push(['k', v, a, n + 1]);
      else if (type === 'IP-CIDR') {
        const c = xlCidr(v);
        if (!c) return bad('只支持 IPv4 网段');
        rules.push(['c', c, a, n + 1, nr]);
      } else if (type === 'GEOSITE') {
        sites.add(v);
        rules.push(['gs', v, a, n + 1]);
      } else if (type === 'GEOIP') {
        ips.add(v);
        rules.push(['gi', v, a, n + 1, nr]);
      } else bad('不支持的规则类型');
    });
  return { rules, final, finalLine, errors, sites: [...sites], ips: [...ips] };
}

// 解析 geosite / geoip 列表文本。兼容：
//   · v2fly 源文件：domain:x / full:x / keyword:x / 纯域名（后缀），行尾属性（如 @cn）忽略；include: 记入 inc，由调用方继续下载；regexp: 忽略
//   · Clash / mihomo 规则：DOMAIN-SUFFIX,x / DOMAIN,x / DOMAIN-KEYWORD,x / IP-CIDR,x（含 YAML 的 "- '...'" 写法）
//   · 域名列表：+.x / .x / *.x / 纯域名；IP 列表：每行一个 CIDR
function xlParseGeoList(text) {
  const out = { s: new Set(), f: new Set(), k: new Set(), ip: [], inc: [] };
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.replace(/\s+#.*$/, '').trim();
    line = line.replace(/^-\s*/, '').replace(/^['"]|['"]$/g, '').trim();
    if (!line || line[0] === '#' || /^(payload:|regexp:)/i.test(line)) continue;
    const inc = /^include:([^\s:@]+)/i.exec(line); // v2fly 源文件里引用其他分类
    if (inc) {
      out.inc.push(inc[1].toLowerCase());
      continue;
    }
    if (!line.includes(',')) line = line.split(/\s+/)[0]; // 去掉行尾的 @cn、@ads 等属性
    let t, v;
    if (line.includes(',')) {
      const p = line.split(',').map((x) => x.trim());
      t = { 'DOMAIN-SUFFIX': 's', DOMAIN: 'f', 'DOMAIN-KEYWORD': 'k', 'IP-CIDR': 'i' }[p[0].toUpperCase()];
      v = p[1];
    } else {
      const m = /^(domain|full|keyword):([^:\s]+)/i.exec(line);
      if (m) {
        t = { domain: 's', full: 'f', keyword: 'k' }[m[1].toLowerCase()];
        v = m[2];
      } else if (/^[\d.]+(\/\d+)?$/.test(line)) {
        t = 'i';
        v = line;
      } else if (line.includes(':')) continue; // IPv6 或其他不认识的写法
      else {
        t = 's';
        v = line.replace(/^(\+|\*)?\./, '');
      }
    }
    if (!t || !v) continue;
    v = v.toLowerCase();
    if (t === 'i') {
      const c = xlCidr(v);
      if (c) out.ip.push(c);
    } else out[t].add(v);
  }
  return out;
}

/* ---------- 全局代理：不用 PAC，直接用 fixed_servers（最简单、最稳） ---------- */
function xlProxyFixed(server) {
  return {
    mode: 'fixed_servers',
    rules: {
      // fallbackProxy 对所有协议（含 WebSocket）生效
      fallbackProxy: { scheme: server.scheme === 'socks' ? 'socks5' : server.scheme, host: server.host.replace(/^\[|\]$/g, ''), port: +server.port },
      bypassList: ['<local>', '*.local', '*.lan', '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16'],
    },
  };
}

/* ---------- 生成 PAC ---------- */
// geo：{ site: { 名称: { s:[], f:[], k:[] } }, ip: { 名称: [起,止,…] }, time }
function xlProxyCompile(cfg, geo) {
  geo = geo || {};
  const sv = xlParseServers(cfg.servers);
  const active = Math.max(0, sv.list.findIndex((s) => s.name === cfg.active));
  const pr = xlParseRules(cfg.rules, sv.list, cfg.active);
  const errors = [...sv.errors];
  const warnings = [];
  const T = { D: 'DIRECT', B: 'PROXY 127.0.0.1:1' }; // 拦截：指向一个连不上的本地端口
  sv.list.forEach((s, i) => (T['P' + i] = s.pac));

  let R = [];
  let FINAL = 'D';
  const SITES = {};
  const IPS = {};
  if (cfg.mode === 'global') {
    if (!sv.list.length) errors.push('全局代理需要至少一个代理服务器');
    FINAL = 'P' + active;
  } else {
    errors.push(...pr.errors);
    R = pr.rules;
    FINAL = pr.final;
    for (const n of pr.sites) {
      const g = geo.site && geo.site[n];
      if (!g) {
        warnings.push(`缺少 geosite:${n}，该规则暂时不会生效，请先「更新规则库」`);
        continue;
      }
      const o = { s: {}, f: {}, k: (g.k || []).filter((x) => /^[\x00-\x7f]*$/.test(x)) };
      for (const d of g.s) {
        const a = xlAscii(d);
        if (a) o.s['$' + a] = 1;
      }
      for (const d of g.f) {
        const a = xlAscii(d);
        if (a) o.f['$' + a] = 1;
      }
      SITES[n] = o;
    }
    for (const n of pr.ips) {
      const g = geo.ip && geo.ip[n];
      if (!g) warnings.push(`缺少 geoip:${n}，该规则暂时不会生效，请先「更新规则库」`);
      else IPS[n] = g;
    }
  }

  const fns = [xlIp4, xlSuffixHit, xlInRanges, xlRoute].map((f) => f.toString()).join('\n');
  const pac =
    `${fns}\n` +
    `var R=${JSON.stringify(R)},SITES=${JSON.stringify(SITES)},IPS=${JSON.stringify(IPS)},FINAL=${JSON.stringify(FINAL)},T=${JSON.stringify(T)};\n` +
    `function FindProxyForURL(url,host){return T[xlRoute(host,R,SITES,IPS,FINAL,dnsResolve)[0]];}\n`;
  const asciiPac = pac.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); // 兜底：任何残留的非 ASCII 字符都转义
  return { pac: asciiPac, errors, warnings, active, finalLine: pr.finalLine, R, SITES, IPS, FINAL, T, servers: sv.list };
}

/* ---------- 展示与测试共用 ---------- */
// 域名或网址 → 规范化的主机名（小写、Punycode）
function xlNormHost(raw) {
  let h = String(raw || '').trim();
  try {
    if (/[/:]/.test(h)) h = new URL(/^\w+:\/\//.test(h) ? h : 'http://' + h).hostname;
  } catch (e) {}
  h = h.toLowerCase().replace(/\.$/, '');
  return xlAscii(h) || h;
}

// 一个域名按当前设置走哪里。c 是 xlProxyCompile 的结果，ip 是该域名解析到的 IP（可空）。
// 返回 { tok 动作令牌, label 出口名称, why 命中原因, rough 结果涉及 IP 规则但没有给 IP（仅供参考） }
function xlProxyLookup(cfg, c, host, ip) {
  let resolved = false;
  const [tok, n] = xlRoute(host, c.R, c.SITES, c.IPS, c.FINAL, () => ((resolved = true), ip || ''));
  const label = tok === 'D' ? '直连' : tok === 'B' ? '拦截' : '代理 · ' + c.servers[+tok.slice(1)].name;
  const rules = cfg.rules.split(/\r?\n/);
  let why;
  if (n > 0) why = `命中第 ${n} 行：${rules[n - 1].trim()}`;
  else if (n < 0) why = '内置规则：局域网 / 本地地址直连';
  else if (cfg.mode === 'global') why = '全局代理，没有规则';
  else if (c.finalLine) why = `没有规则命中，使用第 ${c.finalLine} 行：${rules[c.finalLine - 1].trim()}`;
  else why = '没有规则命中，且未写 FINAL，默认直连';
  return { tok, label, why, n, line: c.finalLine || 0, rough: resolved && !ip }; // n：命中的规则行号（0 无、负数内置规则）；line：FINAL 所在行
}

// 当前设置需要额外授权的网站：规则库下载地址；代理带用户名密码时需要访问所有网站才能自动认证
function xlProxyOrigins(cfg) {
  const set = new Set();
  const sv = xlParseServers(cfg.servers).list;
  const pr = xlParseRules(cfg.rules, sv);
  const src = xlGeoSources(cfg);
  const add = (u) => {
    try {
      xlOrigins({ url: u }).forEach((o) => set.add(o));
    } catch (e) {}
  };
  if (pr.sites.length) src.site.forEach(add);
  if (pr.ips.length) src.ip.forEach(add);
  if (cfg.mode !== 'off' && sv.some((s) => s.user && /^https?$/.test(s.scheme))) {
    set.add('https://*/*');
    set.add('http://*/*');
  }
  return [...set];
}
