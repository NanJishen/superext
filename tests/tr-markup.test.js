const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('./load.js');

const spec = { 0: { atom: false }, 1: { atom: true }, 2: { atom: false } };

test('标签：转义 / 还原往返，常见实体和数字实体都能还原', () => {
  assert.equal(X.xlMkEscape('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
  assert.equal(X.xlMkUnescape(X.xlMkEscape('a < b & c > d')), 'a < b & c > d');
  assert.equal(X.xlMkUnescape('it&#39;s &quot;ok&quot; &#x4e2d; a&nbsp;b'), 'it\'s "ok" 中 a\u00a0b');
  assert.equal(X.xlMkUnescape('&#0; &#99999999; &unknown;'), '&#0; &#99999999; &unknown;', '非法实体原样保留');
});

test('标签：构建 → 解析 → 与原结构一致（嵌套、空标签、特殊字符）', () => {
  const nodes = [{ text: 'Click ' }, { id: 0, children: [{ text: 'here ' }, { id: 2, children: [{ text: '& <there>' }] }] }, { text: ' to ' }, { id: 1, children: [] }, { text: ' go.' }];
  const str = X.xlMkBuild(nodes);
  assert.equal(str, 'Click <b0>here <b2>&amp; &lt;there&gt;</b2></b0> to <b1></b1> go.');
  const r = X.xlMkResolve(str, spec);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, nodes);
});

test('标签：译文里标签顺序可以和原文不同（语序变了）', () => {
  const r = X.xlMkResolve('<b2>第二</b2>然后<b0>第一</b0><b1></b1>', spec);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.id ?? i.text), [2, '然后', 0, 1]);
});

test('标签：宽松解析服务商改过格式的标签（空格、大小写）', () => {
  const r = X.xlMkResolve('点击 < b0 >这里</ b0>，<B2>继续</B2><b1></ b1>', spec);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.id ?? i.text), ['点击 ', 0, '，', 2, 1]);
});

test('标签：无效的译文一律判无效，不会把残缺的内容写进页面', () => {
  const bad = (str, why) => {
    const r = X.xlMkResolve(str, spec);
    assert.equal(r.ok, false, why);
    assert.ok(r.error);
  };
  bad('<b0>a</b0><b1></b1>', '丢了 b2');
  bad('<b0>a</b0><b1></b1><b2>c</b2><b2>d</b2>', 'b2 重复');
  bad('<b0>a</b0><b1></b1><b2>c</b2><b9>x</b9>', '多出没见过的编号');
  bad('<b0>a<b2>b</b0></b2><b1></b1>', '嵌套交叉');
  bad('<b0>a</b0><b1></b1><b2>c', '没闭合');
  bad('a</b0><b0>b</b0><b1></b1><b2>c</b2>', '先出现关闭标签');
  bad('纯文字，标签全丢了', '全丢');
  bad('', '空');
});

test('标签：空标签里被塞进文字时，文字挪到标签之后', () => {
  const r = X.xlMkResolve('<b0>a</b0><b1>被塞进去的</b1><b2>c</b2>', spec);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.id ?? i.text), [0, 1, '被塞进去的', 2]);
});

test('标签：没有任何标签的纯文字，对空表是有效的；strip', () => {
  assert.deepEqual(X.xlMkResolve('只是文字 &amp; 实体', {}), { ok: true, items: [{ text: '只是文字 & 实体' }] });
  assert.equal(X.xlMkStrip('x <b>bold</b> y'), 'x <b>bold</b> y', '真正的 <b> 标签不是占位，原样保留');
  assert.equal(X.xlMkStrip('点击<b0>这里 &amp; 那里</b0><b1></b1>。'), '点击这里 & 那里。');
});

test('目标语言判断：中日韩泰希伯来希腊按文字特征；拉丁字母语言不靠这个判断', () => {
  assert.equal(X.xlIsTargetText('これは日本語の文章です', 'ja'), true);
  assert.equal(X.xlIsTargetText('这是中文，没有假名', 'ja'), false, '只有汉字的不算日文');
  assert.equal(X.xlIsTargetText('이것은 한국어 문장입니다', 'ko-KR'), true);
  assert.equal(X.xlIsTargetText('นี่คือประโยคภาษาไทย', 'th'), true);
  assert.equal(X.xlIsTargetText('זהו משפט בעברית', 'he'), true);
  assert.equal(X.xlIsTargetText('Αυτή είναι μια πρόταση', 'el'), true);
  assert.equal(X.xlIsTargetText('This is English', 'en'), false, '英文靠语言检测，这里不判断');
  assert.equal(X.xlIsTargetText('123 !!!', 'ko'), false);
  assert.equal(X.xlIsTargetText('这是一段中文内容 with', 'zh-CN'), true, '中文判断保持原样');
});

test('语言代码：主语言、旧代码、非法值', () => {
  assert.equal(X.xlLangBase('zh-CN'), 'zh');
  assert.equal(X.xlLangBase('EN_us'), 'en');
  assert.equal(X.xlLangBase('iw'), 'he');
  assert.equal(X.xlLangBase('x-default'), '');
  assert.equal(X.xlLangBase(''), '');
  assert.equal(X.xlLangBase(null), '');
});

test('网站列表：规范化（协议、路径、端口、www、大小写、去重）和子域名匹配', () => {
  assert.deepEqual(X.xlTrSites('https://www.Example.com/a/b?x=1\nnews.site.org:8080, *.foo.net  example.com\nlocalhost 123'), ['example.com', 'news.site.org', 'foo.net']);
  assert.deepEqual(X.xlTrSites(['a.com', 'bad host', 'b.io']), ['a.com', 'b.io']);
  assert.deepEqual(X.xlTrSites(''), []);
  assert.equal(X.xlHostIn('www.news.example.com', ['example.com']), true);
  assert.equal(X.xlHostIn('example.com', ['example.com']), true);
  assert.equal(X.xlHostIn('notexample.com', ['example.com']), false, '不能只按后缀字符串匹配');
  assert.equal(X.xlHostIn('', ['example.com']), false);
});

test('自动翻译判定：从不 > 总是 > 自动（页面语言与目标语言不同）；页面语言不明或在不翻译列表里不翻', () => {
  const base = { host: 'a.example.com', pageLang: 'en-US', target: 'zh-CN', auto: 'auto', always: [], never: [], skip: [] };
  const d = (o) => X.xlTrAutoDecide({ ...base, ...o });
  assert.deepEqual(d({}), { translate: true, reason: 'foreign' });
  assert.deepEqual(d({ pageLang: 'zh-TW' }), { translate: false, reason: 'same' });
  assert.deepEqual(d({ pageLang: '' }), { translate: false, reason: 'unknown' });
  assert.deepEqual(d({ skip: ['en'] }), { translate: false, reason: 'skip' });
  assert.deepEqual(d({ auto: 'off' }), { translate: false, reason: 'off' });
  assert.deepEqual(d({ auto: 'off', always: ['example.com'] }), { translate: true, reason: 'always' }, '总是翻译的网站不受总开关影响');
  assert.deepEqual(d({ pageLang: 'zh-CN', always: ['example.com'] }), { translate: true, reason: 'always' });
  assert.deepEqual(d({ always: ['example.com'], never: ['a.example.com'] }), { translate: false, reason: 'never' }, '从不翻译优先');
});
