// 代理分流核心（proxy-core.js）的单元测试：运行 `npm test` 或 `node --test`（需要 Node 18+）
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const X = require('./load.js');

const ip = (s) => X.xlIp4(s);
const servers = (text) => X.xlParseServers(text).list;
const SV = servers('socks5://127.0.0.1:7890#本地\nhttp://u:p@10.1.1.1:8080#公司');

// 把规则文本解析并路由一个域名，返回 [令牌, 行号]
function route(rules, host, { geoSite = {}, geoIp = {}, dns = () => '', sv = SV, active = '' } = {}) {
  const c = X.xlProxyCompile({ mode: 'rules', servers: sv.map((s) => `${s.scheme}://${s.host}:${s.port}#${s.name}`).join('\n'), rules, active }, { site: geoSite, ip: geoIp });
  return X.xlRoute(host, c.R, c.SITES, c.IPS, c.FINAL, dns);
}

/* ---------- 基础工具 ---------- */
test('xlIp4：合法与非法地址', () => {
  assert.equal(ip('0.0.0.0'), 0);
  assert.equal(ip('1.2.3.4'), 16909060);
  assert.equal(ip('255.255.255.255'), 4294967295);
  for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', 'a.b.c.d', '', null, undefined, '1.2.3.-4']) assert.equal(ip(bad), -1, String(bad));
});

test('xlCidr：网段范围', () => {
  assert.deepEqual(X.xlCidr('1.2.3.0/24'), [ip('1.2.3.0'), ip('1.2.3.255')]);
  assert.deepEqual(X.xlCidr('1.2.3.4'), [ip('1.2.3.4'), ip('1.2.3.4')], '不写掩码按 /32');
  assert.deepEqual(X.xlCidr('0.0.0.0/0'), [0, 4294967295]);
  assert.deepEqual(X.xlCidr('10.1.2.3/8'), [ip('10.0.0.0'), ip('10.255.255.255')], '主机位会被对齐到网段起点');
  for (const bad of ['1.2.3.0/33', '1.2.3/24', 'abc', '::1', '256.0.0.0/8', '']) assert.equal(X.xlCidr(bad), null, bad);
});

test('xlMergeRanges：重叠、相邻合并，乱序输入', () => {
  assert.deepEqual(X.xlMergeRanges([[10, 20], [1, 5]]), [1, 5, 10, 20]);
  assert.deepEqual(X.xlMergeRanges([[1, 5], [3, 8]]), [1, 8]);
  assert.deepEqual(X.xlMergeRanges([[1, 5], [6, 9]]), [1, 9], '相邻（差 1）也合并');
  assert.deepEqual(X.xlMergeRanges([[1, 10], [2, 3]]), [1, 10], '被包含的区间');
  assert.deepEqual(X.xlMergeRanges([]), []);
});

test('xlInRanges：二分查找边界', () => {
  const a = [10, 20, 30, 40, 50, 50];
  for (const n of [10, 15, 20, 30, 40, 50]) assert.equal(X.xlInRanges(a, n), true, String(n));
  for (const n of [0, 9, 21, 29, 41, 49, 51, 999]) assert.equal(X.xlInRanges(a, n), false, String(n));
  assert.equal(X.xlInRanges([], 5), false);
  assert.equal(X.xlInRanges(undefined, 5), false);
  assert.equal(X.xlInRanges(a, -1), false, '无效 IP（-1）不匹配');
});

test('xlSuffixHit：逐级去掉左侧一段', () => {
  const m = { $example_com: 1 };
  const map = { '$example.com': 1, '$a.b.org': 1 };
  assert.equal(X.xlSuffixHit(map, 'example.com'), true);
  assert.equal(X.xlSuffixHit(map, 'www.example.com'), true);
  assert.equal(X.xlSuffixHit(map, 'x.y.example.com'), true);
  assert.equal(X.xlSuffixHit(map, 'notexample.com'), false, '不能只是字符串后缀');
  assert.equal(X.xlSuffixHit(map, 'com'), false);
  assert.equal(X.xlSuffixHit(map, 'b.org'), false, '父域名不命中子域名条目');
  assert.equal(X.xlSuffixHit(map, 'a.b.org'), true);
  void m;
});

test('xlAscii / xlNormHost：国际化域名与网址规范化', () => {
  assert.equal(X.xlAscii('example.com'), 'example.com');
  assert.match(X.xlAscii('例子.测试'), /^xn--.*\.xn--/);
  assert.equal(X.xlNormHost('HTTPS://WWW.Example.COM:8443/a?b#c'), 'www.example.com');
  assert.equal(X.xlNormHost('example.com.'), 'example.com');
  assert.equal(X.xlNormHost('  Example.com  '), 'example.com');
  assert.equal(X.xlNormHost('example.com/path'), 'example.com');
  assert.match(X.xlNormHost('例子.测试'), /^xn--/);
  assert.equal(X.xlNormHost(''), '');
});

test('xlGeoUrl：占位符替换与编码', () => {
  const t = X.XL_PROXY_SOURCES.loyalsoldier.site[0];
  assert.match(X.xlGeoUrl(t, 'cn'), /direct-list\.txt$/);
  assert.match(X.xlGeoUrl(t, 'geolocation-!cn'), /proxy-list\.txt$/);
  assert.match(X.xlGeoUrl(t, 'category-ads-all'), /reject-list\.txt$/);
  assert.match(X.xlGeoUrl(t, 'google'), /google\.txt$/);
  assert.equal(X.xlGeoUrl('https://x/{name}.list', 'a b'), 'https://x/a%20b.list');
});

/* ---------- 配置 ---------- */
test('xlProxyCfg：默认值与非法值', () => {
  const d = X.xlProxyCfg();
  assert.equal(d.mode, 'off');
  assert.equal(d.updateDays, 7);
  assert.equal(d.source, 'metacubex-cdn');
  assert.equal(X.xlProxyCfg({ mode: 'bogus' }).mode, 'off');
  assert.equal(X.xlProxyCfg({ mode: 'global' }).mode, 'global');
  assert.equal(X.xlProxyCfg({ updateDays: 3 }).updateDays, 7);
  assert.equal(X.xlProxyCfg({ updateDays: '1' }).updateDays, 1);
  assert.equal(X.xlProxyCfg({ servers: 123, rules: null }).servers, '');
  assert.equal(X.xlProxyCfg({ rules: '' }).rules, '', '用户清空规则时保留空字符串');
  assert.equal(X.xlProxyCfg(null).mode, 'off');
});

test('xlProxyCfg：旧配置没有 source 时按地址推断', () => {
  const p = X.XL_PROXY_SOURCES.metacubex;
  assert.equal(X.xlProxyCfg({ siteUrl: p.site[0], ipUrl: p.ip[0] }).source, 'metacubex');
  assert.equal(X.xlProxyCfg({ siteUrl: 'https://my.host/{name}', ipUrl: 'https://my.host/ip/{name}' }).source, 'custom');
  assert.equal(X.xlProxyCfg({ source: 'loyalsoldier' }).source, 'loyalsoldier');
  assert.equal(X.xlProxyCfg({ source: 'nope' }).source, 'metacubex-cdn');
});

/* ---------- 解析代理服务器 ---------- */
test('xlParseServers：协议、端口、名称、认证', () => {
  const r = X.xlParseServers(
    ['# 注释', '', 'socks5://127.0.0.1:7890#本地', 'http://user%40x:p%3Aw@host.example:8080#公司', 'https://h.example', 'socks4://1.1.1.1:1080', 'http://h2.example'].join('\n')
  );
  assert.deepEqual(r.errors, []);
  assert.equal(r.list.length, 5);
  assert.deepEqual(r.list[0], { name: '本地', pac: 'SOCKS5 127.0.0.1:7890', host: '127.0.0.1', port: '7890', scheme: 'socks5', user: '', pass: '' });
  assert.equal(r.list[1].pac, 'PROXY host.example:8080');
  assert.equal(r.list[1].user, 'user@x');
  assert.equal(r.list[1].pass, 'p:w');
  assert.equal(r.list[2].pac, 'HTTPS h.example:443', 'https 默认 443');
  assert.equal(r.list[2].name, 'h.example:443', '没写名称时用 主机:端口');
  assert.equal(r.list[3].pac, 'SOCKS 1.1.1.1:1080', 'socks4');
  assert.equal(r.list[4].pac, 'PROXY h2.example:80', 'http 默认 80');
});

test('xlParseServers：无效行报错但不影响其他行', () => {
  const r = X.xlParseServers('not a url\nftp://h:21\nsocks5://nohost\nsocks5://ok:1');
  assert.equal(r.list.length, 1);
  assert.equal(r.errors.length, 3);
  assert.equal(r.list[0].host, 'ok');
});

test('xlProxyFixed：socks4 与 IPv6', () => {
  assert.deepEqual(X.xlProxyFixed({ scheme: 'socks', host: '1.1.1.1', port: '1080' }).rules.fallbackProxy, { scheme: 'socks5', host: '1.1.1.1', port: 1080 });
  assert.equal(X.xlProxyFixed({ scheme: 'http', host: '[::1]', port: '8080' }).rules.fallbackProxy.host, '::1');
  assert.equal(X.xlProxyFixed({ scheme: 'http', host: 'h', port: '8080' }).rules.fallbackProxy.port, 8080);
  assert.ok(X.xlProxyFixed({ scheme: 'http', host: 'h', port: '1' }).rules.bypassList.includes('<local>'));
});

/* ---------- 解析规则 ---------- */
test('xlParseRules：类型、行号与 FINAL', () => {
  const text = ['# c', 'DOMAIN,a.com,DIRECT', '', 'DOMAIN-SUFFIX,.b.com,PROXY', 'DOMAIN-KEYWORD,Ads,BLOCK', 'IP-CIDR,1.2.3.0/24,DIRECT,no-resolve', 'GEOSITE,CN,DIRECT', 'GEOIP,cn,DIRECT', 'FINAL,PROXY'].join('\n');
  const r = X.xlParseRules(text, SV, '公司');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rules.map((x) => [x[0], x[3]]), [['d', 2], ['s', 4], ['k', 5], ['c', 6], ['gs', 7], ['gi', 8]], '行号从 1 开始，空行和注释也计数');
  assert.equal(r.rules[1][1], 'b.com', 'DOMAIN-SUFFIX 去掉开头的点');
  assert.equal(r.rules[2][1], 'ads', '值转小写');
  assert.equal(r.rules[2][2], 'B');
  assert.equal(r.rules[1][2], 'P1', 'PROXY 用默认出口（active）');
  assert.equal(r.rules[3][4], 1, 'no-resolve 标记');
  assert.equal(r.rules[5][4], 0);
  assert.equal(r.final, 'P1');
  assert.equal(r.finalLine, 9);
  assert.deepEqual(r.sites, ['cn']);
  assert.deepEqual(r.ips, ['cn']);
});

test('xlParseRules：动作写法', () => {
  const r = X.xlParseRules('DOMAIN,a.com,reject\nDOMAIN,b.com,本地\nDOMAIN,c.com,direct\nMATCH,DIRECT', SV, '');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rules.map((x) => x[2]), ['B', 'P0', 'D']);
  assert.equal(r.final, 'D', 'MATCH 等同 FINAL');
  assert.equal(X.xlParseRules('DOMAIN,a.com,公司', SV, '').rules[0][2], 'P1', '用服务器名称指定出口');
  assert.equal(X.xlParseRules('DOMAIN,a.com,PROXY', SV, '不存在').rules[0][2], 'P0', 'active 不存在时回到第一个');
});

test('xlParseRules：错误提示带行号', () => {
  const r = X.xlParseRules(['DOMAIN,,DIRECT', 'DOMAIN,a.com,NOPE', 'FOO,a.com,DIRECT', 'IP-CIDR,1.2.3.0/40,DIRECT', 'FINAL,NOPE', 'DOMAIN,ok.com,DIRECT'].join('\n'), SV, '');
  assert.equal(r.errors.length, 5);
  assert.match(r.errors[0], /第 1 行/);
  assert.match(r.errors[1], /第 2 行/);
  assert.match(r.errors[4], /第 5 行/);
  assert.equal(r.rules.length, 1, '有效行仍然保留');
});

test('xlParseRules：没有代理服务器时 PROXY 无效', () => {
  const r = X.xlParseRules('DOMAIN,a.com,PROXY\nFINAL,PROXY', [], '');
  assert.equal(r.errors.length, 2);
  assert.equal(r.rules.length, 0);
  assert.equal(r.final, 'D');
});

test('xlParseRules：国际化域名转 Punycode', () => {
  const r = X.xlParseRules('DOMAIN-SUFFIX,例子.测试,DIRECT', SV, '');
  assert.match(r.rules[0][1], /^xn--/);
});

/* ---------- 路由 ---------- */
test('xlRoute：内置直连（局域网 / 本地地址）', () => {
  const rules = 'FINAL,PROXY';
  for (const h of ['localhost', 'nas', 'printer.local', 'x.lan', 'a.internal', 'a.localdomain', '10.1.2.3', '127.0.0.1', '192.168.1.1', '172.16.0.1', '172.31.255.255', '169.254.1.1', '0.0.0.0']) {
    assert.deepEqual(route(rules, h), ['D', -1], h);
  }
  for (const h of ['172.15.0.1', '172.32.0.1', '8.8.8.8', '192.169.0.1', '11.0.0.1']) {
    assert.deepEqual(route(rules, h), ['P0', 0], h);
  }
});

test('xlRoute：DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD', () => {
  const rules = ['DOMAIN,exact.com,BLOCK', 'DOMAIN-SUFFIX,example.com,本地', 'DOMAIN-KEYWORD,track,BLOCK', 'FINAL,DIRECT'].join('\n');
  assert.deepEqual(route(rules, 'exact.com'), ['B', 1]);
  assert.deepEqual(route(rules, 'www.exact.com'), ['D', 0], 'DOMAIN 不含子域名');
  assert.deepEqual(route(rules, 'example.com'), ['P0', 2]);
  assert.deepEqual(route(rules, 'a.b.example.com'), ['P0', 2]);
  assert.deepEqual(route(rules, 'notexample.com'), ['D', 0], '后缀必须在点边界');
  assert.deepEqual(route(rules, 'my-tracker.net'), ['B', 3]);
  assert.deepEqual(route(rules, 'EXAMPLE.COM'), ['P0', 2], '主机名大小写不敏感');
});

test('xlRoute：先匹配到的规则生效', () => {
  const rules = ['DOMAIN-SUFFIX,a.com,DIRECT', 'DOMAIN-SUFFIX,a.com,BLOCK', 'FINAL,PROXY'].join('\n');
  assert.deepEqual(route(rules, 'x.a.com'), ['D', 1]);
});

test('xlRoute：没有 FINAL 时默认直连，行号为 0', () => {
  assert.deepEqual(route('DOMAIN,a.com,PROXY', 'other.com'), ['D', 0]);
});

test('xlRoute：GEOSITE（后缀、完整域名、关键字）', () => {
  const geoSite = { cn: { s: ['baidu.com', 'qq.com'], f: ['only.example.org'], k: ['taobao'] } };
  const rules = 'GEOSITE,cn,DIRECT\nFINAL,PROXY';
  const o = { geoSite };
  assert.deepEqual(route(rules, 'baidu.com', o), ['D', 1]);
  assert.deepEqual(route(rules, 'www.baidu.com', o), ['D', 1]);
  assert.deepEqual(route(rules, 'only.example.org', o), ['D', 1]);
  assert.deepEqual(route(rules, 'sub.only.example.org', o), ['P0', 0], 'full 不含子域名');
  assert.deepEqual(route(rules, 'shop.taobao.example.net', o), ['D', 1], '关键字');
  assert.deepEqual(route(rules, 'google.com', o), ['P0', 0]);
  assert.deepEqual(route(rules, 'baidu.com'), ['P0', 0], '没有下载规则库时该规则不生效');
});

test('xlRoute：IP-CIDR 先解析域名；no-resolve 只匹配 IP 字面量', () => {
  let calls = 0;
  const dns = () => (calls++, '1.2.3.77');
  assert.deepEqual(route('IP-CIDR,1.2.3.0/24,BLOCK\nFINAL,DIRECT', 'host.example', { dns }), ['B', 1]);
  assert.equal(calls, 1);

  calls = 0;
  assert.deepEqual(route('IP-CIDR,1.2.3.0/24,BLOCK,no-resolve\nFINAL,DIRECT', 'host.example', { dns }), ['D', 0]);
  assert.equal(calls, 0, 'no-resolve 对域名不会触发 DNS');

  assert.deepEqual(route('IP-CIDR,1.2.3.0/24,BLOCK,no-resolve\nFINAL,DIRECT', '1.2.3.4', { dns }), ['B', 1], '主机本身是 IP 时 no-resolve 也能匹配');
  assert.equal(calls, 0);
});

test('xlRoute：多条 IP 规则最多解析一次 DNS', () => {
  let calls = 0;
  const dns = () => (calls++, '9.9.9.9');
  const rules = ['IP-CIDR,1.0.0.0/8,DIRECT', 'IP-CIDR,2.0.0.0/8,DIRECT', 'GEOIP,cn,DIRECT', 'FINAL,PROXY'].join('\n');
  assert.deepEqual(route(rules, 'x.example', { dns, geoIp: { cn: [ip('3.0.0.0'), ip('3.255.255.255')] } }), ['P0', 0]);
  assert.equal(calls, 1);
});

test('xlRoute：GEOIP 用解析出的 IP 查表；DNS 失败不命中', () => {
  const geoIp = { cn: X.xlMergeRanges([X.xlCidr('1.2.3.0/24'), X.xlCidr('5.0.0.0/8')]) };
  const rules = 'GEOIP,cn,DIRECT\nFINAL,PROXY';
  assert.deepEqual(route(rules, 'a.example', { dns: () => '5.6.7.8', geoIp }), ['D', 1]);
  assert.deepEqual(route(rules, 'a.example', { dns: () => '6.6.6.6', geoIp }), ['P0', 0]);
  assert.deepEqual(route(rules, 'a.example', { dns: () => '', geoIp }), ['P0', 0], '解析失败（空字符串）');
  assert.deepEqual(route(rules, 'a.example', { dns: () => null, geoIp }), ['P0', 0]);
});

/* ---------- 解析规则库列表 ---------- */
test('xlParseGeoList：v2fly 源文件', () => {
  const r = X.xlParseGeoList(['# 注释', 'domain:Example.com @cn', 'full:www.only.com', 'keyword:ads', 'plain.org', 'regexp:^a.*$', 'include:geolocation-cn', 'plain2.org @ads'].join('\n'));
  assert.deepEqual([...r.s].sort(), ['example.com', 'plain.org', 'plain2.org']);
  assert.deepEqual([...r.f], ['www.only.com']);
  assert.deepEqual([...r.k], ['ads']);
  assert.deepEqual(r.inc, ['geolocation-cn']);
});

test('xlParseGeoList：Clash / mihomo 列表（含 YAML 写法）', () => {
  const r = X.xlParseGeoList(['payload:', "  - 'DOMAIN-SUFFIX,a.com'", '- "DOMAIN,b.com"', 'DOMAIN-KEYWORD,kw', 'IP-CIDR,1.2.3.0/24', 'IP-CIDR6,::1/128', 'DOMAIN-REGEX,^x'].join('\n'));
  assert.deepEqual([...r.s], ['a.com']);
  assert.deepEqual([...r.f], ['b.com']);
  assert.deepEqual([...r.k], ['kw']);
  assert.deepEqual(r.ip, [X.xlCidr('1.2.3.0/24')]);
});

test('xlParseGeoList：域名列表与 IP 列表', () => {
  const d = X.xlParseGeoList(['+.a.com', '.b.com', '*.c.com', 'd.com'].join('\n'));
  assert.deepEqual([...d.s].sort(), ['a.com', 'b.com', 'c.com', 'd.com']);
  const i = X.xlParseGeoList(['1.2.3.0/24', '5.5.5.5', '2001:db8::/32', 'bad.ip/99'].join('\n'));
  assert.deepEqual(i.ip, [X.xlCidr('1.2.3.0/24'), X.xlCidr('5.5.5.5')], 'IPv6 被忽略');
});

/* ---------- 编译与 PAC ---------- */
const PAC_SERVERS = 'socks5://127.0.0.1:7890#本地\nhttp://10.1.1.1:8080#公司';

// 在沙箱里执行生成的 PAC，验证嵌入的函数确实自包含（不依赖外部变量）
function pacFor(cfg, geo) {
  const c = X.xlProxyCompile(X.xlProxyCfg(cfg), geo);
  assert.deepEqual(c.errors, []);
  const sandbox = { dnsResolve: (h) => (sandbox.dns || (() => null))(h) };
  vm.runInNewContext(c.pac, sandbox);
  return { c, find: (host, dns) => ((sandbox.dns = dns), sandbox.FindProxyForURL('http://' + host + '/', host)) };
}

test('PAC：规则分流结果与 DNS 回调', () => {
  const geo = { site: { cn: { s: ['baidu.com'], f: [], k: [] } }, ip: { cn: [ip('5.0.0.0'), ip('5.255.255.255')] } };
  const { find } = pacFor({ mode: 'rules', servers: PAC_SERVERS, active: '公司', rules: ['GEOSITE,cn,DIRECT', 'DOMAIN,block.me,BLOCK', 'DOMAIN,viasocks.me,本地', 'GEOIP,cn,DIRECT', 'FINAL,PROXY'].join('\n') }, geo);
  assert.equal(find('www.baidu.com'), 'DIRECT');
  assert.equal(find('block.me'), 'PROXY 127.0.0.1:1');
  assert.equal(find('viasocks.me'), 'SOCKS5 127.0.0.1:7890');
  assert.equal(find('other.example', () => '5.1.1.1'), 'DIRECT');
  assert.equal(find('other.example', () => '8.8.8.8'), 'PROXY 10.1.1.1:8080', 'FINAL,PROXY 用默认出口');
  assert.equal(find('nas'), 'DIRECT', '内置直连');
});

test('PAC：生成内容是纯 ASCII，国际化域名不丢', () => {
  const { c, find } = pacFor({ mode: 'rules', servers: PAC_SERVERS, rules: 'DOMAIN-SUFFIX,例子.测试,PROXY\nDOMAIN,x.com,本地\nFINAL,DIRECT' });
  assert.match(c.pac, /^[\x00-\x7f]*$/);
  assert.equal(find(X.xlNormHost('www.例子.测试')), 'SOCKS5 127.0.0.1:7890');
});

test('xlProxyCompile：缺少规则库时给出警告，规则暂不生效', () => {
  const c = X.xlProxyCompile(X.xlProxyCfg({ mode: 'rules', servers: PAC_SERVERS, rules: 'GEOSITE,cn,DIRECT\nGEOIP,cn,DIRECT\nFINAL,PROXY' }), { site: {}, ip: {} });
  assert.equal(c.errors.length, 0);
  assert.equal(c.warnings.length, 2);
  assert.match(c.warnings[0], /geosite:cn/);
  assert.match(c.warnings[1], /geoip:cn/);
});

test('xlProxyCompile：全局模式', () => {
  const none = X.xlProxyCompile(X.xlProxyCfg({ mode: 'global', servers: '' }), {});
  assert.equal(none.errors.length, 1);
  const ok = X.xlProxyCompile(X.xlProxyCfg({ mode: 'global', servers: PAC_SERVERS, active: '公司' }), {});
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.active, 1);
  assert.equal(ok.FINAL, 'P1');
  assert.deepEqual(ok.R, [], '全局模式不使用规则');
});

test('xlProxyCompile：服务器和规则的错误会汇总', () => {
  const c = X.xlProxyCompile(X.xlProxyCfg({ mode: 'rules', servers: 'bad line', rules: 'FOO,x,DIRECT' }), {});
  assert.equal(c.errors.length, 2);
});

/* ---------- 弹窗里的「测试域名」 ---------- */
test('xlProxyLookup：标签、命中行号与原因', () => {
  const cfg = X.xlProxyCfg({ mode: 'rules', servers: PAC_SERVERS, rules: '# c\nDOMAIN-SUFFIX,a.com,公司\nFINAL,BLOCK' });
  const c = X.xlProxyCompile(cfg, {});
  let r = X.xlProxyLookup(cfg, c, 'x.a.com', '');
  assert.equal(r.label, '代理 · 公司');
  assert.equal(r.n, 2);
  assert.match(r.why, /命中第 2 行/);
  assert.equal(r.rough, false);

  r = X.xlProxyLookup(cfg, c, 'zzz.org', '');
  assert.equal(r.tok, 'B');
  assert.equal(r.label, '拦截');
  assert.equal(r.n, 0);
  assert.equal(r.line, 3);
  assert.match(r.why, /使用第 3 行/);

  r = X.xlProxyLookup(cfg, c, 'nas', '');
  assert.equal(r.label, '直连');
  assert.ok(r.n < 0);
  assert.match(r.why, /内置规则/);
});

test('xlProxyLookup：没有 FINAL；全局模式；IP 规则的 rough 标记', () => {
  let cfg = X.xlProxyCfg({ mode: 'rules', servers: PAC_SERVERS, rules: 'DOMAIN,a.com,DIRECT' });
  assert.match(X.xlProxyLookup(cfg, X.xlProxyCompile(cfg, {}), 'b.com', '').why, /未写 FINAL/);

  cfg = X.xlProxyCfg({ mode: 'global', servers: PAC_SERVERS, active: '本地' });
  const g = X.xlProxyLookup(cfg, X.xlProxyCompile(cfg, {}), 'b.com', '');
  assert.equal(g.label, '代理 · 本地');
  assert.match(g.why, /全局代理/);

  cfg = X.xlProxyCfg({ mode: 'rules', servers: PAC_SERVERS, rules: 'IP-CIDR,1.2.3.0/24,DIRECT\nFINAL,PROXY' });
  const c = X.xlProxyCompile(cfg, {});
  assert.equal(X.xlProxyLookup(cfg, c, 'h.example', '').rough, true, '涉及 IP 规则但没给 IP');
  assert.equal(X.xlProxyLookup(cfg, c, 'h.example', '1.2.3.4').rough, false);
  assert.equal(X.xlProxyLookup(cfg, c, 'h.example', '1.2.3.4').tok, 'D');
});

/* ---------- 授权 ---------- */
test('xlProxyOrigins：规则库下载地址与代理认证', () => {
  const base = { servers: PAC_SERVERS, rules: 'FINAL,PROXY' };
  assert.deepEqual(X.xlProxyOrigins(X.xlProxyCfg({ ...base, mode: 'rules' })), [], '没有 GEOSITE / GEOIP 时不需要额外授权');

  const geo = X.xlProxyOrigins(X.xlProxyCfg({ ...base, mode: 'rules', rules: 'GEOSITE,cn,DIRECT', source: 'metacubex-cdn' }));
  assert.deepEqual(geo, ['https://cdn.jsdelivr.net/*']);

  const auth = 'http://u:p@10.1.1.1:8080#a';
  const plain = 'FINAL,PROXY'; // 默认规则里带 GEOSITE / GEOIP，会额外带上规则库下载地址，这里去掉以便单独验证认证授权
  assert.deepEqual(X.xlProxyOrigins(X.xlProxyCfg({ mode: 'global', servers: auth, rules: plain })).sort(), ['http://*/*', 'https://*/*']);
  assert.deepEqual(X.xlProxyOrigins(X.xlProxyCfg({ mode: 'off', servers: auth, rules: plain })), [], '代理关闭时不需要');
  assert.deepEqual(X.xlProxyOrigins(X.xlProxyCfg({ mode: 'global', servers: 'socks5://u:p@1.1.1.1:1080', rules: plain })), [], 'SOCKS 不支持认证，不需要');
});
