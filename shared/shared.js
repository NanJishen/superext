// 各脚本共用的默认值和小工具。内容脚本、后台、弹出菜单、设置页都会加载本文件，
// 所以这里的 XL_ 常量和 xl 开头的函数在各处都可以直接使用。

// 扩展内部消息类型（content / background / popup / options 之间的 chrome.runtime.sendMessage）：集中定义，避免拼错字符串
const XL_MSG = Object.freeze({
  TRANSLATE: 'xl-translate',
  TRANSLATE_INFO: 'xl-translate-info',
  TRANSLATE_TEST: 'xl-translate-test',
  TRANSLATE_TOGGLE: 'xl-translate-toggle',
  TRANSLATE_TAB: 'xl-translate-tab', // 弹出菜单 → 后台：翻译 / 恢复指定标签页
  TRANSLATE_SELECTION: 'xl-translate-selection',
  TRANSLATE_PARA: 'xl-translate-para',
  TRANSLATE_AUTO: 'xl-translate-auto', // 页面 → 后台：这个页面符合自动翻译的条件，请注入翻译脚本并开始翻译
  TRANSLATE_START: 'xl-translate-start', // 后台 → 翻译脚本：开始翻译整页（已经翻译过的不再动）
  CACHE_CLEAR: 'xl-cache-clear', // 设置页 → 后台：清除译文缓存
  HOTKEY: 'xl-hotkey',
  SELBTN: 'xl-selbtn', // 划词翻译按钮被点击：页面 → 后台，在选区旁显示译文
  LINKDING: 'xl-linkding',
  URL: 'xl-url',
  CTX: 'xl-ctx',
  PROXY_APPLY: 'xl-proxy-apply',
  PROXY_UPDATE: 'xl-proxy-update',
  PROBE_SET: 'xl-probe-set',
  PROBE_GET: 'xl-probe-get',
  ALARM_ADD: 'xl-alarm-add',
  ALARM_DEL: 'xl-alarm-del',
  ALARM_SNOOZE: 'xl-alarm-snooze',
  ALARM_EDIT: 'xl-alarm-edit',
  ALARM_SWITCH: 'xl-alarm-switch',
  QR_SCAN_TAB: 'xl-qr-scan-tab', // 弹出菜单 → 后台：识别指定标签页当前可见区域里的二维码
  QR_DECODE: 'xl-qr-decode', // 「右键前预览」的网页脚本 → 后台：识别一张图片（数据地址）
  QR_LABEL: 'xl-qr-label', // 网页脚本 → 后台：登记 / 撤销某张图片的右键菜单预览（识别结果）
  QR_SITE: 'xl-qr-site', // 后台 → 网页脚本：op = cached-values（要回已识别的结果）/ detach（网站被移出列表，停止工作）
  QR_OFFSCREEN: 'xl-qr-offscreen', // 后台 → 离屏文档：op = decode（识别）/ copy（复制到剪贴板）
});

// 扩展列表排序（弹出菜单、设置页共用）：英文（ASCII 开头）在前，中文及其他在后；各组内按名称排序
function sortExts(arr) {
  const ascii = (n) => /^[\x00-\x7F]/.test(n.trim());
  return arr.sort((a, b) => {
    const x = ascii(a.name);
    const y = ascii(b.name);
    if (x !== y) return x ? -1 : 1;
    return a.name.localeCompare(b.name, x ? 'en' : 'zh', { sensitivity: 'base' });
  });
}

// 域名名单（深色网站、扫码预览网站共用）：只留合法域名（小写、去重）；后台据此生成动态注册内容脚本用的匹配模式
const xlHostList = (list) => [...new Set((Array.isArray(list) ? list : []).filter((d) => typeof d === 'string' && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(d)).map((d) => d.toLowerCase()))];
const xlHostPatterns = (list) => xlHostList(list).flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);

// 二维码识别（扫码服务）的设置：menu 图片右键菜单「复制二维码内容」是否开启（默认开启）；
// sites 「右键前预览」生效的网站（域名列表，子域名同样生效）。后台、设置页共用
function xlQrCfg(saved) {
  const s = saved || {};
  return { menu: s.qrMenu !== false, sites: xlHostList(s.qrSites) };
}

// 二维码内容是不是网页地址：只认 http / https，是则返回 URL 对象，否则 null
function xlQrWebUrl(text) {
  const t = String(text == null ? '' : text).trim();
  if (!/^https?:\/\//i.test(t)) return null;
  try {
    return new URL(t);
  } catch (e) {
    return null;
  }
}

// 倍速快捷键默认值（content.js 与 options.js 共用）
const XL_KEYS = {
  dec: { code: 'KeyS', label: 'S' },
  inc: { code: 'KeyD', label: 'D' },
  reset: { code: 'KeyR', label: 'R' },
};

// 翻译鼠标所在段落的快捷键默认值（translate.js 与 options.js 共用）
const XL_TKEY = { code: 'ShiftRight', label: '右 Shift' };
const XL_TMODE = 'double'; // single 单击 / double 双击 / off 关闭

// YouTube 字幕翻译默认模式（youtube.js 与 options.js 共用）
const XL_YTMODE = 'bilingual'; // bilingual 双语 / only 仅译文 / off 关闭
// YouTube 字幕分句方式：sentence 按句子分段后翻译（默认）/ raw 保持字幕原有的分条
const XL_YTSEG = 'sentence';
// YouTube 字幕框的位置：距播放器底部的百分比（可在播放器里拖动调整，存 storage.sync：ytPos）
const XL_YTPOS = 10;
// YouTube 字幕的源语言来源：captions 先看播放器的字幕选择（CC 菜单），再看视频的音频语言；audio 先看音频语言
const XL_YTPOLICY = 'captions';
const xlYtPos = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(90, Math.max(0, Math.round(v * 10) / 10)) : XL_YTPOS);

// 网页翻译的译文显示方式（translate.js 与 options.js 共用）
//   mode：below 保留原文、译文显示在下方 / replace 直接替换原文
//   style：quote 竖线引用 / block 底色块 / plain 无装饰
const XL_TR = { mode: 'below', style: 'quote', accent: '#4f8ff7', color: '', size: '0.95' };
const XL_TR_KEYS = ['trMode', 'trStyle', 'trAccent', 'trColor', 'trSize'];
// 译文样式：引用（左侧竖线）、底色块、点状边框、点状下划线、无装饰
const XL_TR_STYLES = ['quote', 'block', 'dotbox', 'dotline', 'plain'];

// 把存储里的设置（或不完整、被篡改的数据）整理成可靠的配置；颜色只接受 #rrggbb，避免被拿去拼接样式
function xlTrCfg(r) {
  r = r || {};
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '');
  return {
    mode: r.trMode === 'replace' ? 'replace' : 'below',
    style: XL_TR_STYLES.includes(r.trStyle) ? r.trStyle : XL_TR.style,
    accent: hex(r.trAccent) || XL_TR.accent,
    color: hex(r.trColor),
    size: ['1', '0.95', '0.9', '0.85'].includes(String(r.trSize)) ? String(r.trSize) : XL_TR.size,
  };
}

// 生成译文块的样式，sel 是选择器（页面里是 xl-tr，设置页预览里带上前缀）
function xlTrCss(c, sel) {
  const color = c.color ? `color:${c.color}!important;opacity:1!important;` : 'color:inherit!important;opacity:.85!important;';
  let deco = '';
  if (c.style === 'quote') {
    deco = `border-inline-start:3px solid ${c.accent}!important;padding:.05em 0 .05em .8em!important;`;
  } else if (c.style === 'block') {
    deco = `background:color-mix(in srgb,${c.accent} 13%,transparent)!important;border-radius:6px!important;padding:.45em .75em!important;`;
  } else if (c.style === 'dotbox') {
    deco = `border:1.5px dotted ${c.accent}!important;border-radius:6px!important;padding:.4em .7em!important;`;
  } else if (c.style === 'dotline') {
    // 文字下方的点状下划线；折行时每一行都有，不会像边框那样撑出一个框
    deco = `text-decoration:underline dotted ${c.accent} 2px!important;text-underline-offset:.3em!important;text-decoration-skip-ink:none!important;padding:.05em 0!important;`;
  }
  return (
    `${sel}{display:block!important;box-sizing:border-box!important;margin:.4em 0 .3em!important;` +
    `font-size:${c.size}em!important;font-weight:400!important;font-style:normal!important;line-height:1.6!important;` +
    `letter-spacing:normal!important;text-transform:none!important;text-align:start!important;white-space:normal!important;` +
    `${color}${deco}}`
  );
}

// 保存到 Linkding 的快捷键默认值（content.js 与 options.js 共用）；code 为空表示已关闭
const XL_LKEY = { code: 'KeyL', ctrl: true, alt: true, shift: false, meta: false, label: 'Ctrl + Alt + L' };

// 网页翻译的语言默认值（所有翻译服务共用）。Mtrans 接口地址没有默认值，需要自己在设置页填写：
// POST { from, to, text, html } → { result }，一次一条文字
const XL_TRANSLATE = {
  from: 'auto',   // 源语言，auto = 自动检测
  target: 'zh-CN', // 目标语言
};

function xlTranslateCfg(saved) {
  const s = saved || {};
  return {
    url: typeof s.url === 'string' ? s.url : '',
    from: s.from || XL_TRANSLATE.from,
    target: s.target || XL_TRANSLATE.target,
  };
}

// 读取已保存的设置（存 storage.local）
async function xlLoadTranslateCfg() {
  const { mtransCfg } = await chrome.storage.local.get('mtransCfg');
  return xlTranslateCfg(mtransCfg);
}

// 翻译服务列表（设置页按此顺序显示）。
// 回退顺序：浏览器内置 AI 在页面里本地运行（后台拿不到 Translator API），开启时最先使用；
// 其余由后台依次尝试：AI 大模型（质量最好）→ DeepL → 微软 → 谷歌 → Mtrans，前一个没翻出来的交给下一个。
const XL_TR_SERVICES = [
  { id: 'microsoft', name: '微软', desc: '微软提供的翻译服务，使用统计机器翻译技术', edit: false },
  { id: 'google', name: '谷歌', desc: '谷歌提供的翻译服务，使用统计机器翻译技术', edit: false },
  { id: 'builtin', name: '浏览器内置 AI', desc: '使用浏览器内置模型在本地翻译，需要 Chrome 138+ 或 Edge 148+', edit: true },
  { id: 'deepl', name: 'DeepL', desc: 'DeepL 翻译，译文自然流畅，需要 API Key（有免费额度）', edit: true },
  { id: 'mtrans', name: 'Mtrans', desc: '自建的 Mtrans 翻译接口，需要填写接口地址', edit: true },
  { id: 'openai', name: 'OpenAI 兼容', desc: '大模型翻译：OpenAI、DeepSeek、OpenRouter、Ollama 等兼容接口', edit: true, ai: true },
  { id: 'claude', name: 'Claude', desc: 'Anthropic Claude 大模型翻译，需要 API Key', edit: true, ai: true },
  { id: 'gemini', name: 'Gemini', desc: 'Google Gemini 大模型翻译，需要 API Key', edit: true, ai: true },
];

// AI 翻译服务的设置（存 storage.local，含密钥，不同步、不导出）
const XL_AI_PRESETS = [
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { id: 'ollama', name: 'Ollama（本地）', url: 'http://localhost:11434/v1', model: '' },
  { id: 'custom', name: '自定义', url: '', model: '' },
];
const XL_AI = {
  openai: { url: XL_AI_PRESETS[0].url, key: '', model: XL_AI_PRESETS[0].model },
  claude: { key: '', model: 'claude-haiku-5-5' },
  gemini: { key: '', model: 'gemini-2.5-flash' },
  deepl: { key: '' },
  prompt: '',
};
function xlAiCfg(r) {
  r = r && typeof r === 'object' ? r : {};
  const str = (v, d, max) => (typeof v === 'string' ? v.replace(/[\r\n]/g, '').trim().slice(0, max) : d);
  const sub = (k) => (r[k] && typeof r[k] === 'object' ? r[k] : {});
  const url = str(sub('openai').url, XL_AI.openai.url, 300);
  return {
    openai: {
      url: /^https?:\/\//i.test(url) || url === '' ? url : XL_AI.openai.url,
      key: str(sub('openai').key, '', 400),
      model: str(sub('openai').model, XL_AI.openai.model, 120),
    },
    claude: { key: str(sub('claude').key, '', 400), model: str(sub('claude').model, XL_AI.claude.model, 120) },
    gemini: { key: str(sub('gemini').key, '', 400), model: str(sub('gemini').model, XL_AI.gemini.model, 120) },
    deepl: { key: str(sub('deepl').key, '', 400) },
    prompt: typeof r.prompt === 'string' ? r.prompt.trim().slice(0, 2000) : '', // 额外提示词（术语表、风格要求），可多行
  };
}

// 各服务是否开启。从没保存过时：默认开启微软和谷歌（以前填过 Mtrans 地址的保持只用 Mtrans）
function xlTrServices(saved, mtransSaved) {
  const ids = XL_TR_SERVICES.map((x) => x.id);
  if (saved && typeof saved === 'object') return Object.fromEntries(ids.map((id) => [id, saved[id] === true]));
  // 以前自己填过 Mtrans 地址的用户保持只用 Mtrans；地址为空（比如只保存过语言设置）不算
  const legacy = !!(mtransSaved && typeof mtransSaved.url === 'string' && mtransSaved.url.trim());
  return Object.fromEntries(ids.map((id) => [id, legacy ? id === 'mtrans' : id === 'microsoft' || id === 'google']));
}
// scope: 'page' 网页翻译（含划词、段落翻译）/ 'video' 视频字幕。字幕没有单独设置过（ytServices 不存在）时沿用网页翻译的设置
async function xlLoadTrServices(scope) {
  const r = await chrome.storage.local.get(['trServices', 'ytServices', 'mtransCfg']);
  if (scope === 'video' && r.ytServices && typeof r.ytServices === 'object') return xlTrServices(r.ytServices);
  return xlTrServices(r.trServices, r.mtransCfg);
}

/* ---------- 浏览器内置 AI 翻译（Translator / LanguageDetector API，在页面或设置页里运行） ---------- */
// 语言代码转成 Translator API 认的写法：简体 zh，繁体 zh-Hant，其余取主语言（pt-BR → pt）
const xlBiLang = (l) => {
  l = String(l || '');
  if (/^zh-(tw|hk|mo|hant)/i.test(l)) return 'zh-Hant';
  return l.split('-')[0].toLowerCase();
};
const xlBi = { tr: new Map(), bad: new Map(), det: null };
const xlBuiltinSupported = () => typeof Translator === 'function';

// 识别原文语言：优先用 LanguageDetector，没有（或模型没下载）时用简单规则兜底，识别不了返回空串
async function xlBuiltinDetect(text) {
  try {
    if (typeof LanguageDetector === 'function') {
      if (!xlBi.det && (await LanguageDetector.availability()) === 'available') xlBi.det = await LanguageDetector.create();
      if (xlBi.det) {
        const r = await xlBi.det.detect(text);
        if (r && r[0] && r[0].detectedLanguage && r[0].detectedLanguage !== 'und') return xlBiLang(r[0].detectedLanguage);
      }
    }
  } catch (e) {}
  const letters = (text.match(/\p{L}/gu) || []).length || 1;
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko';
  if ((text.match(/[A-Za-z]/g) || []).length * 10 >= letters * 9) return 'en';
  return '';
}

// 取得 src → tgt 的翻译器。模型没下载时只有 allowDownload（需要用户点击触发，如设置页的按钮）才会下载
async function xlBuiltinGet(src, tgt, allowDownload, onProgress) {
  if (!xlBuiltinSupported()) throw new Error('当前浏览器不支持内置翻译（需要 Chrome 138+ 或 Edge 148+）');
  const key = `${src}>${tgt}`;
  if (!allowDownload && (xlBi.bad.get(key) || 0) > Date.now()) throw new Error('语言模型未就绪');
  let p = xlBi.tr.get(key);
  if (!p) {
    p = (async () => {
      const a = await Translator.availability({ sourceLanguage: src, targetLanguage: tgt });
      if (a === 'unavailable') throw new Error(`不支持 ${src} → ${tgt}`);
      if (a !== 'available' && !allowDownload) throw new Error(`${src} → ${tgt} 的语言模型还没下载，请到设置页「翻译服务」下载`);
      return Translator.create({
        sourceLanguage: src,
        targetLanguage: tgt,
        monitor: (m) => m.addEventListener('downloadprogress', (e) => onProgress && onProgress(e.loaded)),
      });
    })();
    xlBi.tr.set(key, p);
    p.catch(() => {
      xlBi.tr.delete(key);
      xlBi.bad.set(key, Date.now() + 30000); // 失败后 30 秒内不再重复检查，直接交给后台服务
    });
  }
  return p;
}

async function xlBuiltinTranslate(text, cfg, allowDownload) {
  const tgt = xlBiLang(cfg.target);
  const src = cfg.from && cfg.from !== 'auto' ? xlBiLang(cfg.from) : await xlBuiltinDetect(text);
  if (!src) throw new Error('无法识别原文语言');
  if (src === tgt) return text;
  return (await xlBuiltinGet(src, tgt, allowDownload)).translate(text);
}

// 页面侧的翻译入口（translate.js、youtube.js 共用；scope 见 xlLoadTrServices）：先用浏览器内置 AI（已开启时），没翻出来的交给后台的在线服务。
// 返回 { ok, translations, error }，格式和后台的 XL_MSG.TRANSLATE 一致；后台没有响应时抛出异常，由调用方处理
// opts.markup：文字里带有行内标签占位（<b0>…</b0>，见 tr-markup.js），要用服务商的 HTML / 标签保留模式翻译
async function xlTranslateTexts(texts, scope, opts) {
  const [sv, cfg] = await Promise.all([xlLoadTrServices(scope), xlLoadTranslateCfg()]);
  const out = new Array(texts.length).fill(null);
  let error = '';
  const markup = !!(opts && opts.markup);
  const online = XL_TR_SERVICES.some((x) => x.id !== 'builtin' && sv[x.id]);
  const skipBuiltin = markup && online; // 浏览器内置 AI 不保证保留标签：带标签的文字交给在线服务
  if (sv.builtin && !skipBuiltin && xlBuiltinSupported()) {
    let next = 0;
    const worker = async () => {
      while (next < texts.length) {
        const i = next++;
        try {
          out[i] = await xlBuiltinTranslate(texts[i], cfg, false);
        } catch (e) {
          error = error || '浏览器内置 AI：' + e.message;
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  } else if (sv.builtin && !skipBuiltin) {
    error = '浏览器内置 AI：当前浏览器不支持（需要 Chrome 138+ 或 Edge 148+）';
  }
  const rest = out.map((t, i) => (t === null ? i : -1)).filter((i) => i >= 0);
  if (!rest.length) return { ok: true, translations: out, error: '' };
  if (!online) {
    // 只开了内置 AI：翻不了就直接报告原因（重试没有意义）
    if (sv.builtin && rest.length < texts.length) return { ok: true, translations: out, error };
    return { ok: false, error: sv.builtin ? error : '没有开启任何翻译服务，请到设置页「翻译服务」开启' };
  }
  const r = await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE, texts: rest.map((i) => texts[i]), scope, markup });
  if (!r || !r.ok) {
    if (rest.length < texts.length) return { ok: true, translations: out, error: (r && r.error) || error };
    return r || { ok: false, soft: true, error: '后台无响应' };
  }
  rest.forEach((i, k) => {
    if (typeof r.translations[k] === 'string') out[i] = r.translations[k];
  });
  return { ok: true, translations: out, error: r.error || '' };
}

// YouTube 字幕样式（存 storage.sync：ytStyle）。大小以 720 像素高的播放器为准，随播放器高度缩放（0.65–1.8 倍）
// 原文 o：颜色 / 大小 / 粗细；译文 t：同上；背景 bg：颜色 + 透明度 ba（0–100，百分比不透明度）
const XL_YT_STYLE = { oc: '#d8d8d8', os: 20, ow: 400, tc: '#ffffff', ts: 23, tw: 500, bg: '#000000', ba: 55 };
const XL_YT_WEIGHTS = [300, 400, 500, 600, 700];
function xlYtStyle(r) {
  r = r && typeof r === 'object' ? r : {};
  const d = XL_YT_STYLE;
  const hex = (v, def) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : def);
  const num = (v, min, max, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && v !== '' && v !== null ? Math.min(max, Math.max(min, n)) : def;
  };
  const wt = (v, def) => (XL_YT_WEIGHTS.includes(Number(v)) ? Number(v) : def);
  return {
    oc: hex(r.oc, d.oc), os: num(r.os, 10, 80, d.os), ow: wt(r.ow, d.ow),
    tc: hex(r.tc, d.tc), ts: num(r.ts, 10, 80, d.ts), tw: wt(r.tw, d.tw),
    bg: hex(r.bg, d.bg), ba: num(r.ba, 0, 100, d.ba),
  };
}
// 背景色 + 透明度 → rgba(...)
function xlYtBg(c) {
  const n = parseInt(c.bg.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${c.ba / 100})`;
}

// 文字里是否含有字母（纯数字、符号不需要翻译）
const xlHasLetter = (s) => /\p{L}/u.test(s);

// 目标语言是中文时，本来就以中文为主的文字不需要翻译
// 这段文字是不是已经是目标语言（是就不用翻）。只看文字本身的特征：中日韩泰希伯来希腊的文字有独特的字符集，一眼可辨；
// 拉丁、西里尔等共用字符集的语言分不出来，页面里另有语言检测补充（translate.js）
function xlIsTargetText(s, target) {
  const t = String(target || '').toLowerCase();
  const letters = (s.match(/\p{L}/gu) || []).length;
  const count = (re) => (s.match(re) || []).length;
  if (t.startsWith('zh')) return count(/[\u3400-\u9fff]/g) * 2 >= letters;
  if (!letters) return false;
  if (t.startsWith('ja')) {
    const kana = count(/[\u3040-\u30ff]/g);
    return kana > 0 && kana * 5 >= letters && (kana + count(/[\u3400-\u9fff]/g)) * 2 >= letters; // 日文一定有假名；只有汉字的可能是中文
  }
  if (t.startsWith('ko')) return count(/[\uac00-\ud7af]/g) * 2 >= letters;
  if (t.startsWith('th')) return count(/[\u0e00-\u0e7f]/g) * 2 >= letters;
  if (t.startsWith('he') || t.startsWith('iw')) return count(/[\u0590-\u05ff]/g) * 2 >= letters;
  if (t.startsWith('el')) return count(/[\u0370-\u03ff\u1f00-\u1fff]/g) * 2 >= letters;
  return false;
}

// 隐私防护下拉框该显示哪一项。chrome.privacy 的 get() 返回的是浏览器「当前生效的值」，没有任何扩展接管时也是一个具体的值
// （Chrome 是 default，Edge 等可能是别的），不能直接拿来选下拉框：选了「浏览器默认」（clear 释放控制权）后，
// 如果按生效值去选，下拉框会跳到别的选项。没人接管就是「浏览器默认」；本扩展或别的扩展接管时，显示实际生效的值
const xlRtcChoice = (d) => (d && d.levelOfControl === 'controllable_by_this_extension' ? 'default' : (d && d.value) || 'default');

// 语言代码的主语言：zh-CN → zh，iw → he（旧代码），无法识别返回 ''
function xlLangBase(l) {
  const b = String(l || '').toLowerCase().split(/[-_]/)[0];
  if (!/^[a-z]{2,3}$/.test(b)) return '';
  return { iw: 'he', in: 'id', ji: 'yi' }[b] || b;
}

// 设置页里「网站」文本框 → 规范化的域名列表：每行 / 逗号 / 空格分隔一个，去掉协议、路径、端口、www.，小写去重
function xlTrSites(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[\s,;，；]+/);
  const out = [];
  for (const raw of list) {
    const h = String(raw).trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^\*\./, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '');
    if (/^[a-z0-9.-]+$/.test(h) && h.includes('.') && !out.includes(h)) out.push(h);
  }
  return out;
}
const xlHostIn = (host, list) => {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  return list.some((d) => h === d || h.endsWith('.' + d));
};

// 自动翻译：打开页面时要不要自动翻译。
// c = { host, pageLang, target, auto: 'off' | 'auto', always: [网站], never: [网站], skip: [不翻译的语言] }
// 顺序：从不翻译的网站 → 总是翻译的网站 → 自动翻译开着且页面语言与目标语言不同（页面语言不明时不翻译）
function xlTrAutoDecide(c) {
  if (xlHostIn(c.host, c.never || [])) return { translate: false, reason: 'never' };
  if (xlHostIn(c.host, c.always || [])) return { translate: true, reason: 'always' };
  if (c.auto !== 'auto') return { translate: false, reason: 'off' };
  const page = xlLangBase(c.pageLang);
  if (!page) return { translate: false, reason: 'unknown' };
  if (page === xlLangBase(c.target)) return { translate: false, reason: 'same' };
  if ((c.skip || []).map(xlLangBase).includes(page)) return { translate: false, reason: 'skip' };
  return { translate: true, reason: 'foreign' };
}

// 接口有时会把 ' " & 转成 HTML 实体，这里还原；原文本身含 & 时不处理，避免误伤
const XL_ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&apos;': "'" };
const xlDecode = (t, src) => (src.includes('&') ? t : t.replace(/&(?:amp|lt|gt|quot|apos|#39|#x27);/g, (m) => XL_ENT[m]));

// 钟点显示 HH:mm（24 小时制，固定 ASCII 数字，也可以直接用作 <input type=time> 的值）。
// 用 hourCycle:'h23' 而不是 hour12:false：后者在部分语言下午夜会显示成 24:05
const xlClock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// 按键事件是否发生在输入框 / 可编辑区域里（此时不应触发单键快捷键）
function xlIsTyping(e) {
  const t = e.composedPath()[0];
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

// 接口地址对应需要的访问权限（地址无效时抛出异常）
function xlOrigins(cfg) {
  const u = new URL(cfg.url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('bad protocol');
  return [`${u.protocol}//${u.hostname}/*`];
}
