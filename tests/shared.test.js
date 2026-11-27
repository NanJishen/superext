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
  assert.deepEqual(X.xlStoreKeys('local', 'backup').sort(), ['mtransCfg', 'proxyCfg']);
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
