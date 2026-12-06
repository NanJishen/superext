// YouTube 字幕的纯逻辑：逐词解析 json3、按句子分段、生成 SRT。没有任何 DOM / chrome 依赖，
// 所以内容脚本（youtube.js）和单元测试都能直接用。加载顺序：shared.js → 本文件 → youtube.js（manifest 里已排好）。
// 时间单位都是毫秒；词 / 句子的格式：{ s: 开始, e: 结束, t: 文字, cueEnd?: 这个词之后是原字幕的一条边界 }。

/* ---------- 逐词解析 ---------- */

// 解析 YouTube 的 fmt=json3 字幕，得到按时间排好序的“词”流。
// 一个 seg 不一定是一个词：自动字幕一个 seg 一个词（前面带空格），人工字幕一个 seg 是整行，
// 电视转播的 CC 字幕甚至一个 seg 只有两个字符。所以词要靠空白字符切分，不能相信 seg 的边界。
function xlYtParseJson3(json) {
  const events = json && Array.isArray(json.events) ? json.events : [];
  const words = [];
  for (const ev of events) {
    const segs = ev && Array.isArray(ev.segs) ? ev.segs : [];
    if (!segs.length) continue;
    if (ev.aAppend) continue; // aAppend 是滚动显示时重复上一窗口的文字，跳过以免词重复
    const base = typeof ev.tStartMs === 'number' ? ev.tStartMs : 0;
    const dur = typeof ev.dDurationMs === 'number' ? ev.dDurationMs : typeof ev.dDurMs === 'number' ? ev.dDurMs : 0;
    const first = words.length;
    let open = null;
    for (let i = 0; i < segs.length; i++) {
      const raw = segs[i] && typeof segs[i].utf8 === 'string' ? segs[i].utf8 : '';
      if (raw === '') continue;
      const start = base + (typeof segs[i].tOffsetMs === 'number' ? segs[i].tOffsetMs : 0);
      let next;
      for (let j = i + 1; j < segs.length; j++) {
        if (segs[j] && typeof segs[j].tOffsetMs === 'number') {
          next = segs[j].tOffsetMs;
          break;
        }
      }
      const end = next !== undefined ? base + next : base + dur;
      for (const part of raw.match(/\s+|\S+/g) || []) {
        if (/^\s/.test(part)) {
          open = null; // 空白（含换行）结束当前词
          continue;
        }
        if (open) {
          open.t += part;
          open.e = Math.max(end, open.s);
        } else {
          open = { s: start, e: Math.max(end, start), t: part };
          words.push(open);
        }
      }
    }
    if (words.length > first) words[words.length - 1].cueEnd = true; // 原字幕这一条到这里结束
  }
  words.sort((a, b) => a.s - b.s);
  // 完全相同的词（时间和文字都一样）只留一个
  const uniq = words.filter((w, i) => !(i && w.s === words[i - 1].s && w.t === words[i - 1].t));
  // 没有时长的词：到下一个词开始为止（字幕会停留到被下一条替换）；最后一个补 4 秒
  for (let i = 0; i < uniq.length; i++) {
    if (uniq[i].e <= uniq[i].s) uniq[i].e = uniq[i + 1] ? uniq[i + 1].s : uniq[i].s + 4000;
  }
  return uniq;
}

/* ---------- 分句 ---------- */

const XL_YT_GAP_BREAK = 1800; // 词之间静音超过这么久，算新的一句
// 长度上限按 UTF-8 字节算而不是字符数：170 个汉字的内容量是 170 个英文字母的好几倍，按字符会让中日文字幕一行装不下
const XL_YT_SOFT_BYTES = 90;
const XL_YT_HARD_BYTES = 170;
const XL_YT_BYTES_PER_PUNCT = 120; // 标点密度：平均每 120 字节至少 1 个标点，才算“有标点”的字幕轨（英文正文约每 60 字节 1 个）

const XL_YT_TERMINAL_RE = /[.!?。！？…][)"'”’」』\]]*$/;
const XL_YT_CLAUSE_RE = /[,;:，；：、][)"'”’」』\]]*$/;
const XL_YT_ANY_PUNCT_RE = /[.!?。！？…,;:，；：、]/g;
// “Mr.” / “U.S.” / 单个大写字母加句号（人名缩写）这类以句号结尾但不是句尾的写法
const XL_YT_ABBREV_RE = /(?:^|\s)(?:[A-Z]\.|Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.|St\.|Jr\.|Sr\.|vs\.|etc\.|e\.g\.|i\.e\.|U\.S\.|U\.K\.|No\.)$/i;
const XL_YT_CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF66-\uFF9F\uAC00-\uD7AF]/;

// UTF-8 字节数（不依赖 TextEncoder）
function xlUtf8Len(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) {
      n += 4; // 代理对：一个字符占两个 UTF-16 单元
      i++;
    } else n += 3;
  }
  return n;
}

const xlYtCjkEdge = (a, b) => !!a && !!b && (XL_YT_CJK_RE.test(a[a.length - 1]) || XL_YT_CJK_RE.test(b[0]));

// 把词接成一句：只在需要空格的文字之间加空格（中日韩之间不加）
function xlYtJoin(words) {
  let out = '';
  for (const w of words) {
    if (!w.t) continue;
    out = out === '' || xlYtCjkEdge(out, w.t) ? out + w.t : out + ' ' + w.t;
  }
  return out;
}

const xlYtEndsSentence = (t) => XL_YT_TERMINAL_RE.test(t) && !XL_YT_ABBREV_RE.test(t);

// 这条字幕轨的标点够不够密。自动字幕通常没有标点，这时用原字幕的分条作为断句依据，而不是在长度上限处硬切
function xlYtHasPunct(words) {
  let marks = 0;
  let bytes = 0;
  for (const w of words) {
    bytes += xlUtf8Len(w.t);
    marks += (w.t.match(XL_YT_ANY_PUNCT_RE) || []).length;
  }
  return bytes > 0 && marks * XL_YT_BYTES_PER_PUNCT >= bytes;
}

// 把词流切成句子：句末标点 / 长静音 / （无标点的字幕轨）原字幕边界处断开；
// 太长时优先在逗号、原字幕边界、最大的时间间隔处断开
function xlYtSegment(wordsIn) {
  const out = [];
  const words = (wordsIn || []).filter((w) => w && typeof w.t === 'string' && w.t.trim() !== '');
  const punctuated = xlYtHasPunct(words);
  let cur = [];
  let bytes = 0;
  let softIdx = -1;
  let softScore = 0;

  const flush = (upTo) => {
    const take = upTo === undefined ? cur.length : upTo + 1;
    if (take <= 0) return;
    const part = cur.slice(0, take);
    const t = xlYtJoin(part).trim();
    if (t) out.push({ s: part[0].s, e: part[part.length - 1].e, t });
    cur = cur.slice(take);
    bytes = xlUtf8Len(xlYtJoin(cur));
    softIdx = -1;
    softScore = 0;
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    cur.push(w);
    bytes += xlUtf8Len(w.t) + 1; // +1 近似词间空格，flush 时会重新精确计算
    const next = words[i + 1];
    const gap = next ? next.s - w.e : 0;

    if (xlYtEndsSentence(w.t) || (next && gap >= XL_YT_GAP_BREAK) || (!punctuated && w.cueEnd)) {
      flush();
      continue;
    }

    // 记录太长时可以断开的最佳位置：逗号 > 原字幕边界 > 最大时间间隔
    const idx = cur.length - 1;
    let score = 0;
    if (XL_YT_CLAUSE_RE.test(w.t)) score = 3000 + Math.min(gap, 999);
    else if (w.cueEnd) score = 2000 + Math.min(gap, 999);
    else if (gap > 0) score = Math.min(gap, 1999);
    if (score >= softScore) {
      softScore = score;
      softIdx = idx;
    }

    if (bytes >= XL_YT_HARD_BYTES) flush(softIdx >= 0 ? softIdx : idx);
    else if (bytes >= XL_YT_SOFT_BYTES && softScore >= 2000) flush(softIdx); // 软上限：只在逗号 / 原字幕边界处断
  }
  flush();
  return out;
}

// 句子显示结束后再多留一会儿（最多 500 毫秒，且不超过到下一句开始的间隔），避免两句之间字幕闪一下
function xlYtLinger(cues, i, max) {
  const c = cues[i];
  const n = cues[i + 1];
  const cap = max === undefined ? 500 : max;
  return n ? Math.min(cap, Math.max(0, n.s - c.e)) : cap;
}

/* ---------- SRT 下载 ---------- */

// hh:mm:ss,mmm；负数按 0 处理
function xlYtSrtTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const p = (v, n = 2) => String(v).padStart(n, '0');
  return `${p(Math.floor(total / 3600000))}:${p(Math.floor((total % 3600000) / 60000))}:${p(Math.floor((total % 60000) / 1000))},${p(total % 1000, 3)}`;
}

// kind：original 原文 / translation 译文 / bilingual 双语（原文在上，译文在下）。
// trans 与 cues 一一对应；没有译文（还没翻、翻译失败、本来就是目标语言）的句子退回原文，不会出现空条目
function xlYtBuildSrt(cues, trans, kind) {
  const blocks = [];
  cues.forEach((c, i) => {
    const original = c.t.trim();
    const tr = typeof trans[i] === 'string' ? trans[i].trim() : '';
    const lines = kind === 'original' || !tr ? [original] : kind === 'translation' ? [tr] : [original, tr];
    const body = lines.filter((l) => l !== '');
    if (!body.length) return;
    blocks.push(`${blocks.length + 1}\n${xlYtSrtTime(c.s)} --> ${xlYtSrtTime(c.e)}\n${body.join('\n')}\n`);
  });
  return blocks.join('\n');
}

// 各系统都能接受的文件名：去掉路径分隔符、Windows 保留字符和控制字符，空白合并，最长 80 字符。保留空格和连字符
function xlYtSafeName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
}

// <视频标题>.<语言>.<类型>.srt；标题取不到时用视频 id
function xlYtFileName(title, kind, lang, fallback) {
  const stem = xlYtSafeName(title) || xlYtSafeName(fallback) || 'subtitle';
  const l = kind === 'original' ? '' : '.' + (xlYtSafeName(lang) || 'translated');
  return `${stem}${l}.${kind}.srt`;
}

/* ---------- 显示（浮层的尺寸与位置计算，纯函数） ---------- */

// 播放时刻 ms 应显示哪一句：开始时间不晚于 ms 的最后一句，且还没结束（加上停留）；没有返回 -1。
// 只取“最新开始的那一句”，所以自动字幕里时间重叠的相邻两句不会同时出现，显示稳定
function xlYtCueAt(cues, ms) {
  let lo = 0;
  let hi = cues.length - 1;
  let k = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (cues[m].s <= ms) {
      k = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  if (k < 0) return -1;
  return ms <= cues[k].e + xlYtLinger(cues, k) ? k : -1;
}

// 字号缩放：以 720 像素高的播放器为 1 倍，按播放器高度缩放并限制在 0.65–1.8 倍。
// 按高度而不是宽度：全屏时不会因为屏幕很宽而过大，竖屏（又高又窄）的播放器里也不会过小
const XL_YT_BASE_H = 720;
function xlYtFontScale(playerH) {
  const h = playerH > 0 ? playerH : XL_YT_BASE_H;
  return Math.min(1.8, Math.max(0.65, h / XL_YT_BASE_H));
}

// 字幕框距播放器底部的位置（占播放器高度的百分比）夹到当前放得下的范围：
// 下限是控制栏的高度（不挡进度条），上限是字幕框自己的高度加上边距（不超出顶部）。范围冲突时下限优先
function xlYtClampPct(v, playerH, reservedPx, boxH, margin) {
  let min = 0;
  let max = 88;
  if (playerH > 0) {
    if (reservedPx > 0) min = (reservedPx / playerH) * 100;
    if (boxH > 0) max = ((playerH - boxH - (margin === undefined ? 10 : margin)) / playerH) * 100;
  }
  if (max < min) max = min;
  return Math.min(max, Math.max(min, v));
}

// 弹出面板的位置：在按钮正上方、水平居中于按钮，并限制在播放器内（距边缘至少 margin）。
// 返回 { right, bottom, maxHeight }，都是相对播放器右下角的像素（面板用 right / bottom 定位）。
// 按按钮的实际位置算，而不是写死：控制栏的高度和按钮的位置会随窗口大小、全屏、影院模式变化
function xlYtPopPos(player, btn, panelW, gap, margin) {
  const g = gap === undefined ? 8 : gap;
  const m = margin === undefined ? 8 : margin;
  const bottom = Math.max(m, player.bottom - btn.top + g);
  const center = btn.left + btn.width / 2;
  const left = Math.min(Math.max(center - panelW / 2, player.left + m), Math.max(player.left + m, player.right - panelW - m));
  return { right: Math.max(m, player.right - (left + panelW)), bottom, maxHeight: Math.max(120, player.bottom - player.top - bottom - m) };
}

/* ---------- 选字幕轨 ---------- */
// 轨道是桥接返回的 { baseUrl, languageCode, kind, label }，kind 为 'asr' 表示自动生成。
// 播放器数据 data 里用到：selectedTrack（用户在 CC 菜单里选的，字幕关着时为 null）、audioLanguage（正在播放的音频语言）、defaultTrackIndex。
// 源语言来源策略（默认值 XL_YTPOLICY 在 shared.js）：captions 先看播放器的字幕选择，再看音频语言；audio 先看音频语言

const xlYtIsAuto = (t) => t.kind === 'asr';
// 轨道的标识：语言 + 类型，而不是地址（地址里带的签名参数会随播放器数据刷新而变，用它比较会误以为“换了轨道”）
const xlYtTrackKey = (t) => `${t.languageCode}|${t.kind || ''}`;
const xlYtBaseLang = (l) => String(l || '').split('-')[0].toLowerCase();

// 这个视频有哪些语言可选（每种语言一项）。一种语言常常既有自动生成的也有人工的，标签用人工的——它的名字是真正的标题，而不是“…（自动生成）”
function xlYtSourceOptions(tracks) {
  const byLang = new Map();
  for (const t of tracks) {
    const kept = byLang.get(t.languageCode);
    if (!kept || (xlYtIsAuto(kept) && !xlYtIsAuto(t))) byLang.set(t.languageCode, t);
  }
  return [...byLang.values()].map((t) => ({ languageCode: t.languageCode, label: t.label || t.languageCode }));
}

// 选出要当作“原文”的那条轨道。顺序：用户在菜单里固定的语言 → （按策略）播放器的字幕选择 / 音频语言 → YouTube 的默认轨道 →
// 自动生成的轨道（有同语言的人工轨道则用人工的）→ 第一条。固定的语言或策略在这个视频里满足不了不算错误，只是往下一级走：
// 这样固定的语言可以跨视频保留（只要这个视频有这种语言就生效），也不会让没有这种语言的视频没有字幕。
// 字幕关着时播放器不报告选中的轨道，列表本身也看不出说的是什么语言，所以要靠音频语言来回答“字幕关着时翻哪条”
function xlYtPickTrack(tracks, data, pref) {
  if (!tracks || !tracks.length) return null;
  const d = data || {};
  const p = pref || {};
  const byLanguage = (lang) => {
    if (!lang) return null;
    const base = xlYtBaseLang(lang);
    const same = tracks.filter((t) => xlYtBaseLang(t.languageCode) === base);
    if (!same.length) return null;
    // 先找完全匹配（含地区）的人工轨道，再找同语言的人工轨道，最后才是自动生成的——自动轨道是同样内容里质量较低的那份
    return same.find((t) => t.languageCode.toLowerCase() === String(lang).toLowerCase() && !xlYtIsAuto(t)) || same.find((t) => !xlYtIsAuto(t)) || same[0];
  };
  const fromSelection = () => {
    const sel = d.selectedTrack;
    if (!sel) return null;
    // 先按语言 + 类型；有的响应只在自动生成的轨道上给 kind，所以再退一步，只按语言
    return tracks.find((t) => t.languageCode === sel.languageCode && xlYtIsAuto(t) === (sel.kind === 'asr')) || tracks.find((t) => t.languageCode === sel.languageCode) || null;
  };
  const fromAudio = () => byLanguage(d.audioLanguage);
  const pinned = () => byLanguage(p.manualLang);
  const chain = p.policy === 'audio' ? [pinned, fromAudio, fromSelection] : [pinned, fromSelection, fromAudio];
  for (const resolve of chain) {
    const m = resolve();
    if (m) return m;
  }
  const di = typeof d.defaultTrackIndex === 'number' ? d.defaultTrackIndex : -1;
  if (di >= 0 && di < tracks.length) return tracks[di];
  const asr = tracks.find(xlYtIsAuto);
  if (asr) return tracks.find((t) => !xlYtIsAuto(t) && xlYtBaseLang(t.languageCode) === xlYtBaseLang(asr.languageCode)) || asr;
  return tracks[0];
}
