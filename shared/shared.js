// 各脚本共用的默认值和小工具。内容脚本、后台、弹出菜单、设置页都会加载本文件，
// 所以这里的 XL_ 常量和 xl 开头的函数在各处都可以直接使用。

// 扩展内部消息类型（content / background / popup / options 之间的 chrome.runtime.sendMessage）：集中定义，避免拼错字符串
const XL_MSG = Object.freeze({
  TRANSLATE: 'xl-translate',
  TRANSLATE_INFO: 'xl-translate-info',
  TRANSLATE_TEST: 'xl-translate-test',
  TRANSLATE_TOGGLE: 'xl-translate-toggle',
  TRANSLATE_SELECTION: 'xl-translate-selection',
  TRANSLATE_PARA: 'xl-translate-para',
  HOTKEY: 'xl-hotkey',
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
});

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

// 网页翻译的译文显示方式（translate.js 与 options.js 共用）
//   mode：below 保留原文、译文显示在下方 / replace 直接替换原文
//   style：quote 竖线引用 / block 底色块 / plain 无装饰
const XL_TR = { mode: 'below', style: 'quote', accent: '#4f8ff7', color: '', size: '0.95' };
const XL_TR_KEYS = ['trMode', 'trStyle', 'trAccent', 'trColor', 'trSize'];

// 把存储里的设置（或不完整、被篡改的数据）整理成可靠的配置；颜色只接受 #rrggbb，避免被拿去拼接样式
function xlTrCfg(r) {
  r = r || {};
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '');
  return {
    mode: r.trMode === 'replace' ? 'replace' : 'below',
    style: ['quote', 'block', 'plain'].includes(r.trStyle) ? r.trStyle : XL_TR.style,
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

// Linkding 服务器地址的默认值（可在设置页修改）
const XL_LINKDING = 'https://linkd.aaxyz.de:55';

// 网页翻译（Mtrans）：POST { from, to, text, html } → { result }，一次一条文字
const XL_TRANSLATE = {
  url: 'https://mtrans.aaxyz.de:55/translate',
  from: 'auto',   // 源语言，auto = 自动检测
  target: 'zh-CN', // 目标语言
};

function xlTranslateCfg(saved) {
  const s = saved || {};
  return {
    url: typeof s.url === 'string' ? s.url : XL_TRANSLATE.url,
    from: s.from || XL_TRANSLATE.from,
    target: s.target || XL_TRANSLATE.target,
  };
}

// 读取已保存的设置（存 storage.local）
async function xlLoadTranslateCfg() {
  const { mtransCfg } = await chrome.storage.local.get('mtransCfg');
  return xlTranslateCfg(mtransCfg);
}

// 文字里是否含有字母（纯数字、符号不需要翻译）
const xlHasLetter = (s) => /\p{L}/u.test(s);

// 目标语言是中文时，本来就以中文为主的文字不需要翻译
function xlIsTargetText(s, target) {
  if (!/^zh/i.test(target)) return false;
  const letters = (s.match(/\p{L}/gu) || []).length;
  const cjk = (s.match(/[\u3400-\u9fff]/g) || []).length;
  return cjk * 2 >= letters;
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
