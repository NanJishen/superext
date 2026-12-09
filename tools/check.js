#!/usr/bin/env node
// 静态检查（不需要安装依赖）：node tools/check.js   或   npm run check
//   1. 所有 .js 语法正确
//   2. manifest / HTML / importScripts / executeScript / getURL 引用的文件都存在
//   3. XL_MSG 消息类型：用到的都已定义，定义了的都有发送方和接收方
//   4. 读写的存储键都已在 shared/schema.js 登记
//   5. 页面脚本里 $('id') 引用的元素 id 在对应的 HTML 里存在
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const errors = [];
const warns = [];
const rel = (f) => path.relative(root, f).replace(/\\/g, '/');
const rd = (f) => fs.readFileSync(f, 'utf8');

function walk(dir, out = []) {
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    if (n.name === 'node_modules' || n.name.startsWith('.')) continue;
    const p = path.join(dir, n.name);
    n.isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
const all = walk(root);
const js = all.filter((f) => f.endsWith('.js'));
const html = all.filter((f) => f.endsWith('.html'));
const srcJs = js.filter((f) => !/^(tests|tools|vendor)\//.test(rel(f))); // vendor/ 是第三方的压缩文件，只检查语法
const exists = (p) => fs.existsSync(path.join(root, p.replace(/^\//, '')));
const quoted = (s) => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1]);

// 1. 语法
for (const f of js) {
  try {
    new vm.Script(rd(f), { filename: rel(f) });
  } catch (e) {
    errors.push(`语法错误 ${rel(f)}: ${e.message}`);
  }
}

// 2. 文件引用
const manifest = JSON.parse(rd(path.join(root, 'manifest.json')));
const refs = [
  manifest.background && manifest.background.service_worker,
  manifest.action && manifest.action.default_popup,
  manifest.options_ui && manifest.options_ui.page,
  manifest.side_panel && manifest.side_panel.default_path,
  ...Object.values(manifest.chrome_url_overrides || {}),
  ...(manifest.content_scripts || []).flatMap((c) => c.js || []),
].filter(Boolean);
for (const r of refs) if (!exists(r)) errors.push(`manifest 引用的文件不存在: ${r}`);
for (const i of [...Object.values(manifest.icons || {}), ...Object.values((manifest.action || {}).default_icon || {})]) {
  if (!exists(i)) warns.push(`图标文件不存在（打包时需要放入 icons/）: ${i}`);
}
for (const f of html) {
  const dir = path.dirname(f);
  for (const m of rd(f).matchAll(/(?:src|href)="([^"#?]+)[^"]*"/g)) {
    const u = m[1];
    if (/^(https?:|data:|mailto:)/.test(u)) continue;
    const abs = u.startsWith('/') ? path.join(root, u) : path.join(dir, u);
    if (!fs.existsSync(abs)) {
      if (/^\/?icons\//.test(u)) warns.push(`${rel(f)} 引用的图标不存在: ${u}`);
      else errors.push(`${rel(f)} 引用的文件不存在: ${u}`);
    }
  }
}
for (const f of srcJs) {
  const s = rd(f);
  const found = [];
  for (const m of s.matchAll(/importScripts\(([^)]*)\)/g)) found.push(...quoted(m[1]));
  for (const m of s.matchAll(/(?:files|js):\s*\[([^\]]*)\]/g)) found.push(...quoted(m[1]));
  for (const m of s.matchAll(/getURL\('([^']+)'\)/g)) found.push(m[1]);
  for (const p of found) {
    if (!/\.(js|html|png|css)$/.test(p)) continue;
    if (!exists(p)) (/^icons\//.test(p) ? warns : errors).push(`${rel(f)} 引用的文件不存在: ${p}`);
  }
}

// 扫码服务：ZXing 的 WASM 由 offscreen/qr.js 运行时按名字加载（getURL('vendor/' + 文件名)），上面的静态检查看不到，单独确认
if (!exists('vendor/zxing_reader.wasm')) errors.push('缺少 vendor/zxing_reader.wasm（扫码服务运行时加载，见 vendor/README.md）');

// ZXing 是 WASM：扩展页的 CSP 必须带 'wasm-unsafe-eval'（MV3 默认 CSP 不含它，缺了会报 CompileError），截图识别需要 <all_urls> 或 activeTab
{
  const m = manifest;
  const csp = (m.content_security_policy && m.content_security_policy.extension_pages) || '';
  if (!/'wasm-unsafe-eval'/.test(csp)) errors.push("manifest.json 的 content_security_policy.extension_pages 缺少 'wasm-unsafe-eval'（ZXing WASM 无法编译）");
  const perms = [...(m.permissions || []), ...(m.host_permissions || [])];
  if (!perms.includes('<all_urls>') && !perms.includes('activeTab')) errors.push('manifest.json 需要 <all_urls> 或 activeTab：tabs.captureVisibleTab 要求其一');
}

// 3. 消息类型
const shared = rd(path.join(root, 'shared/shared.js'));
const defined = new Set([...(shared.match(/const XL_MSG = Object\.freeze\(\{([\s\S]*?)\}\)/) || ['', ''])[1].matchAll(/^\s*(\w+):/gm)].map((m) => m[1]));
const used = new Map();
for (const f of srcJs) for (const m of rd(f).matchAll(/XL_MSG\.(\w+)/g)) used.set(m[1], (used.get(m[1]) || new Set()).add(rel(f)));
for (const k of used.keys()) if (!defined.has(k)) errors.push(`XL_MSG.${k} 没有在 shared/shared.js 里定义`);
for (const k of defined) {
  const files = [...(used.get(k) || [])];
  if (!files.length) warns.push(`XL_MSG.${k} 已定义但没有用到`);
  else if (files.length < 2) warns.push(`XL_MSG.${k} 只在 ${files[0]} 里出现（缺发送方或接收方？）`);
}
for (const f of srcJs) {
  rd(f).split('\n').forEach((l, i) => {
    if (/type:\s*'xl-|type\s*===\s*'xl-/.test(l)) errors.push(`${rel(f)}:${i + 1} 消息类型应使用 XL_MSG 常量`);
  });
}

// 4. 存储键
const schema = new vm.Script(rd(path.join(root, 'shared/schema.js')) + '\n;XL_SCHEMA').runInNewContext({});
const hasKey = (area, k) => Object.hasOwn(schema[area] || {}, k) || Object.entries(schema[area] || {}).some(([p, v]) => v.prefix && k.startsWith(p));
const constMap = {};
for (const f of srcJs) for (const m of rd(f).matchAll(/const (\w+) = '(\w+)';/g)) constMap[m[1]] = m[2];
for (const f of srcJs) {
  const s = rd(f);
  for (const m of s.matchAll(/storage\.(sync|local|session)\.(get|remove)\(\s*(\[[^\]]*\]|'[^']*'|\w+)/g)) {
    const [, area, , arg] = m;
    const names = /^\[/.test(arg) ? arg.slice(1, -1).split(',').map((x) => x.trim()) : [arg];
    for (let n of names) {
      if (!n || /^xlStoreKeys|^[A-Z_]*KEYS$/.test(n)) continue;
      n = /^'/.test(n) ? n.slice(1, -1) : constMap[n] || null;
      if (n && !hasKey(area, n)) errors.push(`${rel(f)} 读取了未登记的存储键 ${area}.${n}（请加入 shared/schema.js）`);
    }
  }
  for (const m of s.matchAll(/storage\.(sync|local|session)\.set\(\{\s*(\[?[\w' +:]+\]?)\s*:/g)) {
    let n = m[2].trim();
    n = /^\[(.*)\]$/.test(n) ? n.slice(1, -1).trim() : n;
    n = /^'/.test(n) ? n.slice(1, -1).replace(/\s*\+.*$/, '') : constMap[n] || n;
    if (n && !hasKey(m[1], n)) errors.push(`${rel(f)} 写入了未登记的存储键 ${m[1]}.${n}（请加入 shared/schema.js）`);
  }
}
// 备份键必须和译文显示设置的键一致
const trKeys = (shared.match(/const XL_TR_KEYS = \[(.*?)\]/) || ['', ''])[1].match(/'(\w+)'/g) || [];
for (const k of trKeys.map((x) => x.slice(1, -1))) if (!(schema.sync[k] && schema.sync[k].backup)) errors.push(`XL_TR_KEYS 里的 ${k} 没有在 schema 里标记备份`);

// 5. 页面脚本里的元素 id
const pageOf = (f) => {
  const r = rel(f);
  if (r.startsWith('popup/')) return 'popup/popup.html';
  if (r.startsWith('options/')) return 'options/options.html';
  if (r === 'pages/alarm-page.js') return 'pages/alarm.html';
  return null;
};
for (const f of srcJs) {
  const page = pageOf(f);
  if (!page) continue;
  const ids = new Set([...rd(path.join(root, page)).matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of rd(f).matchAll(/(?:\$|getElementById)\('([\w-]+)'\)/g)) {
    if (!ids.has(m[1])) errors.push(`${rel(f)} 引用了 ${page} 里不存在的元素 #${m[1]}`);
  }
}

for (const w of warns) console.log('警告  ' + w);
for (const e of errors) console.log('错误  ' + e);
console.log(errors.length ? `\n检查未通过：${errors.length} 个错误，${warns.length} 个警告` : `检查通过（${js.length} 个脚本，${html.length} 个页面，${warns.length} 个警告）`);
process.exit(errors.length ? 1 : 0);
