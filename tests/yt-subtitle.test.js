const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('./load.js');

// 自动字幕（ASR）：一个 seg 一个词，前面带空格；没有标点
const asr = (words, start = 0, step = 300) => ({
  events: [{ tStartMs: start, dDurationMs: words.length * step, segs: words.map((w, i) => ({ utf8: (i ? ' ' : '') + w, tOffsetMs: i * step })) }],
});

test('json3 逐词解析：按空白切词、记录开始 / 结束时间、原字幕边界', () => {
  const w = X.xlYtParseJson3(asr(['hello', 'big', 'world'], 1000));
  assert.deepEqual(w.map((x) => x.t), ['hello', 'big', 'world']);
  assert.deepEqual(w.map((x) => x.s), [1000, 1300, 1600]);
  assert.equal(w[0].e, 1300);
  assert.equal(w[2].e, 1900, '最后一个词用事件时长收尾');
  assert.equal(w[2].cueEnd, true);
  assert.equal(w[0].cueEnd, undefined);
});

test('json3 解析：人工字幕整行一个 seg、aAppend 事件、换行、重复词', () => {
  const w = X.xlYtParseJson3({
    events: [
      { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello there,\nmy friend.' }] },
      { tStartMs: 2000, dDurationMs: 100, aAppend: 1, segs: [{ utf8: '\n' }] },
      { tStartMs: 2500, dDurMs: 1000, segs: [{ utf8: 'Next' }] },
      { tStartMs: 2500, dDurMs: 1000, segs: [{ utf8: 'Next' }] },
    ],
  });
  assert.deepEqual(w.map((x) => x.t), ['Hello', 'there,', 'my', 'friend.', 'Next']);
  assert.equal(w[3].cueEnd, true);
  assert.equal(w[4].e, 3500, '兼容 dDurMs 写法');
});

test('json3 解析：CC 字幕一个 seg 只有两个字符，词靠空白还原', () => {
  const segs = ['an', 'd ', 'as', ' y', 'ou', ' c', 'an'].map((u, i) => ({ utf8: u, tOffsetMs: i * 33 }));
  const w = X.xlYtParseJson3({ events: [{ tStartMs: 0, dDurationMs: 300, segs }] });
  assert.deepEqual(w.map((x) => x.t), ['and', 'as', 'you', 'can']);
});

test('json3 解析：没有时长的词补到下一个词开始；坏数据不报错', () => {
  const w = X.xlYtParseJson3({ events: [{ tStartMs: 0, segs: [{ utf8: 'a' }] }, { tStartMs: 900, segs: [{ utf8: 'b' }] }] });
  assert.equal(w[0].e, 900);
  assert.equal(w[1].e, 4900);
  assert.deepEqual(X.xlYtParseJson3(null), []);
  assert.deepEqual(X.xlYtParseJson3({ events: [null, {}, { segs: [null] }] }), []);
});

test('分句：句末标点断开，缩写（Mr. / U.S. / 单字母）不算句尾', () => {
  const words = 'Mr. Smith lives in the U.S. now. He is happy! Really?'.split(' ').map((t, i) => ({ s: i * 300, e: i * 300 + 280, t }));
  const c = X.xlYtSegment(words);
  assert.deepEqual(c.map((x) => x.t), ['Mr. Smith lives in the U.S. now.', 'He is happy!', 'Really?']);
  assert.equal(c[0].s, 0);
  assert.equal(c[1].s, 7 * 300);
});

test('分句：长静音断开；无标点的字幕轨沿用原字幕边界', () => {
  const w = (t, s, cueEnd) => ({ s, e: s + 200, t, ...(cueEnd ? { cueEnd: true } : {}) });
  const gap = X.xlYtSegment([w('one', 0), w('two', 300), w('three', 3000), w('four', 3300)]);
  assert.deepEqual(gap.map((x) => x.t), ['one two', 'three four'], '间隔 ≥1.8 秒');
  const asrNoPunct = X.xlYtSegment([w('so', 0), w('today', 300, true), w('we', 600), w('talk', 900, true)]);
  assert.deepEqual(asrNoPunct.map((x) => x.t), ['so today', 'we talk'], '无标点：按原字幕条断开');
  const punctuated = X.xlYtSegment([w('Well,', 0, true), w('we', 300), w('talk.', 600, true)]);
  assert.deepEqual(punctuated.map((x) => x.t), ['Well, we talk.'], '有标点：原字幕边界不再断句');
});

test('分句：超长时在逗号处断开，且每句都不丢词', () => {
  const words = [];
  for (let i = 0; i < 60; i++) words.push({ s: i * 200, e: i * 200 + 180, t: i === 25 ? 'wordx,' : 'word' + (i % 10) });
  const c = X.xlYtSegment(words);
  assert.ok(c.length >= 2);
  assert.ok(c[0].t.endsWith('wordx,'), '优先在逗号断开');
  assert.equal(c.map((x) => x.t).join(' ').split(' ').length, 60, '词数不变');
  c.forEach((x) => assert.ok(X.xlUtf8Len(x.t) <= 175));
});

test('分句：中日文按字节算长度、词之间不加空格', () => {
  assert.equal(X.xlUtf8Len('abc'), 3);
  assert.equal(X.xlUtf8Len('汉字'), 6);
  assert.equal(X.xlUtf8Len('😀'), 4);
  assert.equal(X.xlYtJoin([{ t: '你好' }, { t: '世界' }]), '你好世界');
  assert.equal(X.xlYtJoin([{ t: 'hello' }, { t: '世界' }, { t: 'ok' }]), 'hello世界ok');
  assert.equal(X.xlYtJoin([{ t: 'a' }, { t: 'b' }]), 'a b');
  const zh = X.xlYtSegment('今天天气很好。我们去公园玩！'.split(/(?<=[。！])/).map((t, i) => ({ s: i * 1000, e: i * 1000 + 900, t })));
  assert.deepEqual(zh.map((x) => x.t), ['今天天气很好。', '我们去公园玩！']);
});

test('标点密度：只有零星数字小数点的转写不算有标点', () => {
  const bare = Array.from({ length: 80 }, (_, i) => ({ s: i, e: i + 1, t: i === 5 ? '3.5' : 'word' }));
  assert.equal(X.xlYtHasPunct(bare), false);
  assert.equal(X.xlYtHasPunct(Array.from({ length: 20 }, () => ({ t: 'Hello,' }))), true);
  assert.equal(X.xlYtHasPunct([]), false);
});

test('停留时间：不超过 500 毫秒，也不会压到下一句', () => {
  const cues = [{ s: 0, e: 1000, t: 'a' }, { s: 1200, e: 2000, t: 'b' }, { s: 9000, e: 9500, t: 'c' }];
  assert.equal(X.xlYtLinger(cues, 0), 200);
  assert.equal(X.xlYtLinger(cues, 1), 500);
  assert.equal(X.xlYtLinger(cues, 2), 500, '最后一句');
  assert.equal(X.xlYtLinger([{ s: 0, e: 2000 }, { s: 1000, e: 3000 }], 0), 0, '时间重叠时为 0');
});

test('SRT：时间格式、三种类型、没有译文时退回原文、空条目跳过', () => {
  assert.equal(X.xlYtSrtTime(3723004), '01:02:03,004');
  assert.equal(X.xlYtSrtTime(-5), '00:00:00,000');
  const cues = [{ s: 0, e: 1500, t: 'Hello' }, { s: 2000, e: 3000, t: 'Bye' }, { s: 4000, e: 5000, t: '  ' }];
  const trans = ['你好', '', null];
  assert.equal(X.xlYtBuildSrt(cues, trans, 'bilingual'), '1\n00:00:00,000 --> 00:00:01,500\nHello\n你好\n\n2\n00:00:02,000 --> 00:00:03,000\nBye\n');
  assert.equal(X.xlYtBuildSrt(cues, trans, 'translation'), '1\n00:00:00,000 --> 00:00:01,500\n你好\n\n2\n00:00:02,000 --> 00:00:03,000\nBye\n');
  assert.equal(X.xlYtBuildSrt(cues, trans, 'original'), '1\n00:00:00,000 --> 00:00:01,500\nHello\n\n2\n00:00:02,000 --> 00:00:03,000\nBye\n');
  assert.equal(X.xlYtBuildSrt([], [], 'original'), '');
});

test('文件名：去掉非法字符、限长，译文类型带语言', () => {
  assert.equal(X.xlYtFileName('A/B: "C"?', 'bilingual', 'zh-CN', 'vid'), 'A B C.zh-CN.bilingual.srt');
  assert.equal(X.xlYtFileName('Title', 'original', 'zh-CN', 'vid'), 'Title.original.srt');
  assert.equal(X.xlYtFileName('', 'translation', '', 'abc123'), 'abc123.translated.translation.srt');
  assert.equal(X.xlYtFileName('', 'original', '', ''), 'subtitle.original.srt');
  assert.ok(X.xlYtFileName('x'.repeat(300), 'original', '', '').length <= 100);
});

test('manifest：YouTube 内容脚本先加载 yt-subtitle.js 再加载 youtube.js；ytSeg 已登记备份', () => {
  const m = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'manifest.json'), 'utf8'));
  const yt = m.content_scripts.find((c) => (c.js || []).includes('content/youtube.js'));
  assert.ok(yt.js.indexOf('shared/yt-subtitle.js') >= 0 && yt.js.indexOf('shared/yt-subtitle.js') < yt.js.indexOf('content/youtube.js'));
  assert.equal(X.XL_SCHEMA.sync.ytSeg.backup, true);
});

test('当前句：取最新开始且未结束的一句，重叠时不会同时出现，句间空档返回 -1', () => {
  const cues = [{ s: 1000, e: 3000, t: 'a' }, { s: 2500, e: 4000, t: 'b' }, { s: 9000, e: 10000, t: 'c' }];
  assert.equal(X.xlYtCueAt(cues, 500), -1, '第一句之前');
  assert.equal(X.xlYtCueAt(cues, 1500), 0);
  assert.equal(X.xlYtCueAt(cues, 2800), 1, '重叠时只显示后开始的那句');
  assert.equal(X.xlYtCueAt(cues, 4300), 1, '结束后停留 500 毫秒以内');
  assert.equal(X.xlYtCueAt(cues, 4600), -1, '空档');
  assert.equal(X.xlYtCueAt(cues, 10400), 2);
  assert.equal(X.xlYtCueAt(cues, 10600), -1);
  assert.equal(X.xlYtCueAt([], 0), -1);
});

test('字号缩放：按播放器高度，限制在 0.65–1.8 倍（全屏不会过大，竖屏窄播放器不会过小）', () => {
  assert.equal(X.xlYtFontScale(720), 1);
  assert.equal(X.xlYtFontScale(1080), 1.5, '1080p 全屏');
  assert.equal(X.xlYtFontScale(2160), 1.8, '4K 封顶');
  assert.equal(X.xlYtFontScale(200), 0.65, '很小的播放器');
  assert.ok(Math.abs(X.xlYtFontScale(1280) - 1.7778) < 0.001, '竖屏：又高又窄的播放器按高度放大，不再因为宽度窄而变小');
  assert.equal(X.xlYtFontScale(0), 1, '还没布局时按 1 倍');
});

test('位置夹取：不低于控制栏、不超出顶部，范围冲突时下限优先', () => {
  assert.equal(X.xlYtClampPct(10, 720, 54, 80), 10);
  assert.equal(X.xlYtClampPct(2, 720, 72, 80), 10, '下限 = 72/720 = 10%');
  assert.equal(Math.round(X.xlYtClampPct(95, 720, 54, 100) * 10) / 10, 84.7, '上限 = (720-100-10)/720');
  assert.equal(X.xlYtClampPct(50, 100, 60, 80), 60, '放不下时贴着控制栏');
  assert.equal(X.xlYtClampPct(50, 0, 0, 0), 50, '还没布局');
  assert.equal(X.xlYtPos(12.34), 12.3);
  assert.equal(X.xlYtPos(-5), 0);
  assert.equal(X.xlYtPos(999), 90);
  assert.equal(X.xlYtPos('x'), X.XL_YTPOS);
});

test('弹出面板位置：在按钮上方、水平居中于按钮，贴近边缘时被限制在播放器内', () => {
  const player = { left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600 };
  // 按钮在控制栏右侧：x 880–928，控制栏顶部 y=552
  const p = X.xlYtPopPos(player, { left: 880, top: 552, width: 48, height: 48 }, 250);
  assert.equal(p.bottom, 600 - 552 + 8, '在按钮上方 8px');
  assert.equal(p.right, 8, '按钮靠右时本该超出播放器右边，被夹回距右边缘 8px');
  // 按钮在中间：不被夹
  const q = X.xlYtPopPos(player, { left: 476, top: 552, width: 48, height: 48 }, 250);
  assert.equal(q.right, 1000 - (500 + 125));
  // 按钮在最左：面板左边贴 8px
  const l = X.xlYtPopPos(player, { left: 0, top: 552, width: 48, height: 48 }, 250);
  assert.equal(1000 - l.right - 250, 8);
  // 播放器不在页面左上角（有偏移）也对
  const off = { left: 300, top: 100, right: 1300, bottom: 700, width: 1000, height: 600 };
  const o = X.xlYtPopPos(off, { left: 776, top: 652, width: 48, height: 48 }, 250);
  assert.equal(o.bottom, 700 - 652 + 8);
  assert.equal(o.right, 1300 - (800 + 125));
  // 播放器很矮：最大高度有下限，且不超出
  assert.equal(X.xlYtPopPos({ left: 0, top: 0, right: 400, bottom: 150, width: 400, height: 150 }, { left: 300, top: 102, width: 48, height: 48 }, 250).maxHeight, 120);
});

const T = (languageCode, kind = '', label = languageCode) => ({ baseUrl: `/api/timedtext?lang=${languageCode}&kind=${kind}`, languageCode, kind, label });
const TRACKS = [T('de', '', 'Deutsch'), T('en', 'asr', 'English (auto-generated)'), T('en', '', 'English'), T('ja', '', '日本語')];

test('选轨：策略 captions —— 先看播放器的字幕选择，再看音频，再看默认', () => {
  const pick = (data, pref) => X.xlYtPickTrack(TRACKS, data, { policy: 'captions', ...pref });
  assert.equal(pick({ selectedTrack: { languageCode: 'ja', kind: '' }, audioLanguage: 'en' }).languageCode, 'ja', '用户选了日语：跟随字幕选择');
  assert.equal(pick({ selectedTrack: null, audioLanguage: 'en' }).kind, '', '字幕关着：按音频语言，且人工轨道优先于自动生成的');
  assert.equal(pick({ selectedTrack: null, audioLanguage: 'fr', defaultTrackIndex: 3 }).languageCode, 'ja', '音频语言没有对应字幕：用 YouTube 的默认轨道');
  assert.equal(pick({ selectedTrack: { languageCode: 'en', kind: 'asr' } }).kind, 'asr', '选中的就是自动生成的那条：按语言 + 类型精确匹配');
  assert.equal(pick({ selectedTrack: { languageCode: 'en', kind: '' } }).label, 'English');
});

test('选轨：策略 audio —— 音频语言优先；固定的语言最优先；满足不了就往下走', () => {
  const d = { selectedTrack: { languageCode: 'ja', kind: '' }, audioLanguage: 'de' };
  assert.equal(X.xlYtPickTrack(TRACKS, d, { policy: 'audio' }).languageCode, 'de', '音频优先于字幕选择');
  assert.equal(X.xlYtPickTrack(TRACKS, d, { policy: 'audio', manualLang: 'ja' }).languageCode, 'ja', '固定的语言最优先');
  assert.equal(X.xlYtPickTrack(TRACKS, d, { policy: 'captions', manualLang: 'ko' }).languageCode, 'ja', '固定的语言这个视频没有：不报错，走字幕选择');
  assert.equal(X.xlYtPickTrack(TRACKS, { audioLanguage: 'en-US' }, {}).languageCode, 'en', '地区后缀按基础语言匹配');
});

test('选轨：没有任何线索时的兜底，空列表返回 null', () => {
  assert.equal(X.xlYtPickTrack([], {}, {}), null);
  assert.equal(X.xlYtPickTrack(null, {}, {}), null);
  assert.equal(X.xlYtPickTrack(TRACKS, {}, {}).kind, '', '有自动轨道时：取同语言的人工轨道而不是自动的');
  assert.equal(X.xlYtPickTrack([T('fr', 'asr'), T('es', '')], {}, {}).languageCode, 'fr', '自动生成轨道没有人工同语言版本：就用它');
  assert.equal(X.xlYtPickTrack([T('de', ''), T('ja', '')], {}, {}).languageCode, 'de', '都没有：第一条');
  assert.equal(X.xlYtPickTrack(TRACKS, { defaultTrackIndex: 99 }, {}).languageCode, 'en', '默认下标越界当作没有');
});

test('选轨：轨道标识只看语言 + 类型（不受地址里签名参数变化影响）；语言列表每种语言一项、标签用人工轨道的', () => {
  assert.equal(X.xlYtTrackKey({ languageCode: 'en', kind: 'asr', baseUrl: 'a?sig=1' }), X.xlYtTrackKey({ languageCode: 'en', kind: 'asr', baseUrl: 'a?sig=2' }));
  assert.notEqual(X.xlYtTrackKey({ languageCode: 'en', kind: 'asr' }), X.xlYtTrackKey({ languageCode: 'en', kind: '' }));
  assert.deepEqual(X.xlYtSourceOptions(TRACKS), [{ languageCode: 'de', label: 'Deutsch' }, { languageCode: 'en', label: 'English' }, { languageCode: 'ja', label: '日本語' }]);
  assert.deepEqual(X.xlYtSourceOptions([T('en', 'asr', 'English (auto)'), T('en', '', 'English')]).map((o) => o.label), ['English']);
  assert.deepEqual(X.xlYtSourceOptions([]), []);
});
