// shared.js / schema.js 的单元测试：消息常量、存储键表、译文显示设置的整理
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('./load.js');

test('XL_MSG：值唯一，且都以 xl- 开头', () => {
  const vals = Object.values(X.XL_MSG);
  assert.equal(new Set(vals).size, vals.length);
  for (const v of vals) assert.match(v, /^xl-[a-z-]+$/);
  assert.throws(() => { 'use strict'; X.XL_MSG.NEW = 'x'; }, TypeError, '常量表是冻结的');
});

test('schema：译文显示的键都标记了备份；令牌不备份', () => {
  for (const k of X.XL_TR_KEYS) assert.equal(X.XL_SCHEMA.sync[k].backup, true, k);
  assert.ok(!X.xlStoreKeys('local', 'backup').includes('linkdingToken'));
  assert.ok(X.XL_SCHEMA.local.linkdingToken.secret);
  assert.deepEqual(X.xlStoreKeys('local', 'backup').sort(), ['mtransCfg', 'proxyCfg', 'trServices', 'ytServices']);
  assert.ok(X.xlStoreKeys('sync', 'backup').includes('ytStyle'));
  assert.ok(!X.xlStoreKeys('local', 'backup').includes('aiCfg'), 'AI 密钥不备份');
  assert.ok(X.xlStoreKeys('sync', 'backup').includes('speedKeys'));
  assert.ok(!X.xlStoreKeys('sync', 'backup').includes('newtabUrl'), '新标签页网址单独处理');
});

test('xlTrCfg：只接受合法值', () => {
  assert.deepEqual(X.xlTrCfg({}), { mode: 'below', style: 'quote', accent: '#4f8ff7', color: '', size: '0.95' });
  const c = X.xlTrCfg({ trMode: 'replace', trStyle: 'block', trAccent: '#AABBCC', trColor: 'red;}body{', trSize: 0.9 });
  assert.equal(c.mode, 'replace');
  assert.equal(c.style, 'block');
  assert.equal(c.accent, '#AABBCC');
  assert.equal(c.color, '', '非 #rrggbb 的颜色会被丢弃，避免拼进样式');
  assert.equal(c.size, '0.9');
  assert.equal(X.xlTrCfg({ trSize: '3' }).size, '0.95');
  assert.equal(X.xlTrCfg({ trStyle: 'x' }).style, 'quote');
  assert.doesNotMatch(X.xlTrCss(X.xlTrCfg({ trColor: 'red;}' }), '.t'), /red/);
});

test('xlIsTargetText / xlDecode', () => {
  assert.equal(X.xlIsTargetText('这是一段中文内容 with', 'zh-CN'), true);
  assert.equal(X.xlIsTargetText('mostly English 中', 'zh-CN'), false);
  assert.equal(X.xlIsTargetText('中文', 'en'), false);
  assert.equal(X.xlDecode('a &amp; b &#39;c&#39;', 'a b'), "a & b 'c'");
  assert.equal(X.xlDecode('a &amp; b', 'x & y'), 'a &amp; b', '原文含 & 时不还原');
});

test('xlTranslateCfg：默认值与回退', () => {
  assert.equal(X.xlTranslateCfg().target, 'zh-CN');
  assert.equal(X.xlTranslateCfg({ url: '' }).url, '', '允许清空地址');
  assert.equal(X.xlTranslateCfg({ from: '', target: '' }).from, 'auto');
});

test('xlTrServices：默认开启微软和谷歌；以前自己填过 Mtrans 地址的保持只用 Mtrans', () => {
  const ids = ['microsoft', 'google', 'builtin', 'deepl', 'mtrans', 'openai', 'claude', 'gemini'];
  assert.deepEqual(X.XL_TR_SERVICES.map((x) => x.id), ids);
  const only = (...on) => Object.fromEntries(ids.map((id) => [id, on.includes(id)]));
  assert.deepEqual(X.xlTrServices(), only('microsoft', 'google'));
  assert.deepEqual(X.xlTrServices(undefined, { url: 'https://t.example/translate' }), only('mtrans'));
  assert.deepEqual(X.xlTrServices(undefined, { url: '  ' }), only('microsoft', 'google'));
  assert.deepEqual(X.xlTrServices(undefined, { target: 'ja' }), only('microsoft', 'google'), '只是保存过语言设置（没有填地址）不算自己配置过 Mtrans');
  assert.deepEqual(X.xlTrServices({ builtin: true, google: 'yes', claude: true }), only('builtin', 'claude'), '保存过就以保存的为准，只认 true');
});

test('xlAiCfg：整理 AI 服务设置', () => {
  const d = X.xlAiCfg();
  assert.equal(d.openai.url, 'https://api.openai.com/v1');
  assert.equal(d.claude.key, '');
  const c = X.xlAiCfg({ openai: { url: 'javascript:alert(1)', key: ' sk-1\n2 ', model: '' }, claude: 'x', prompt: '  人名保留英文\n术语表  ' });
  assert.equal(c.openai.url, 'https://api.openai.com/v1', '只接受 http(s) 地址');
  assert.equal(c.openai.key, 'sk-12', '密钥去掉换行和空白');
  assert.equal(c.openai.model, '', '清空模型就是空（不会悄悄换成默认值）');
  assert.equal(c.claude.model, 'claude-haiku-5-5');
  assert.equal(c.prompt, '人名保留英文\n术语表', '提示词可多行');
});

test('xlBiLang：转成 Translator API 的语言代码', () => {
  assert.equal(X.xlBiLang('zh-CN'), 'zh');
  assert.equal(X.xlBiLang('zh-TW'), 'zh-Hant');
  assert.equal(X.xlBiLang('pt-BR'), 'pt');
  assert.equal(X.xlBiLang('EN'), 'en');
});

test('xlYtStyle：字幕样式整理成合法值；xlYtBg 生成 rgba', () => {
  assert.deepEqual(X.xlYtStyle(), { oc: '#d8d8d8', os: 20, ow: 400, tc: '#ffffff', ts: 23, tw: 500, bg: '#000000', ba: 55 });
  const c = X.xlYtStyle({ oc: 'red', os: '999', ow: 450, tc: '#FFD400', ts: 3, tw: '700', bg: '#0b2a4a', ba: 120 });
  assert.equal(c.oc, '#d8d8d8', '颜色只接受 #rrggbb');
  assert.equal(c.os, 80, '大小限制在 10–80');
  assert.equal(c.ow, 400, '粗细只接受 300–700 的整百');
  assert.equal(c.tc, '#ffd400');
  assert.equal(c.ts, 10);
  assert.equal(c.tw, 700);
  assert.equal(c.ba, 100, '透明度限制在 0–100');
  assert.equal(X.xlYtStyle({ ts: '' }).ts, 23, '留空用默认值');
  assert.equal(X.xlYtBg(X.xlYtStyle({ bg: '#0b2a4a', ba: 40 })), 'rgba(11,42,74,0.4)');
  assert.equal(X.xlYtBg(X.xlYtStyle()), 'rgba(0,0,0,0.55)');
});

test('译文样式：点状边框和点状下划线', () => {
  assert.deepEqual(X.XL_TR_STYLES, ['quote', 'block', 'dotbox', 'dotline', 'plain']);
  assert.equal(X.xlTrCfg({ trStyle: 'dotbox' }).style, 'dotbox');
  assert.equal(X.xlTrCfg({ trStyle: 'dotline' }).style, 'dotline');
  assert.equal(X.xlTrCfg({ trStyle: 'wavy' }).style, 'quote', '不认识的样式回到默认');
  const box = X.xlTrCss(X.xlTrCfg({ trStyle: 'dotbox', trAccent: '#ff0000' }), '.t');
  assert.match(box, /border:1\.5px dotted #ff0000!important/);
  const line = X.xlTrCss(X.xlTrCfg({ trStyle: 'dotline', trAccent: '#00ff00' }), '.t');
  assert.match(line, /text-decoration:underline dotted #00ff00 2px!important/);
  assert.doesNotMatch(line, /border:|border-inline/, '下划线样式没有边框');
});

test('隐私防护下拉框：没人接管时显示「浏览器默认」，不能被浏览器当前生效的值顶掉', () => {
  const pick = (value, levelOfControl) => X.xlRtcChoice({ value, levelOfControl });
  // 选了「浏览器默认」→ clear 之后，get() 返回浏览器自己的生效值（Edge 等不一定是 default），仍应显示「浏览器默认」
  assert.equal(pick('default_public_interface_only', 'controllable_by_this_extension'), 'default');
  assert.equal(pick('default', 'controllable_by_this_extension'), 'default');
  // 本扩展或别的扩展接管：显示实际生效的值
  assert.equal(pick('disable_non_proxied_udp', 'controlled_by_this_extension'), 'disable_non_proxied_udp');
  assert.equal(pick('default_public_interface_only', 'controlled_by_other_extensions'), 'default_public_interface_only');
  assert.equal(pick('default_public_and_private_interfaces', 'not_controllable'), 'default_public_and_private_interfaces');
  assert.equal(X.xlRtcChoice(null), 'default');
  assert.equal(X.xlRtcChoice({}), 'default');
});
