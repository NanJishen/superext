const store = chrome.storage.sync;

function toast(id, text, ms = 1800) {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle('err', /无效|失败|未授权|无法|已被|请使用|忽略|但未/.test(text)); // 错误提示显示为红色
  clearTimeout(el.timer);
  el.timer = setTimeout(() => (el.textContent = ''), ms);
}

// 写入同步存储，并在 msgId 处提示结果
async function saveSync(obj, msgId, okText = '已保存') {
  try {
    await store.set(obj);
    toast(msgId, okText);
  } catch (e) {
    toast(msgId, '保存失败');
  }
}

/* ---------- 新标签页网址（存 localStorage，newtab.js 同步读取） ---------- */
$('url').value = localStorage.getItem('url') || '';
if (!$('url').value) {
  // 本地没有时（新设备、清除数据后），从同步存储恢复
  store.get('newtabUrl').then(({ newtabUrl }) => {
    if (newtabUrl && !$('url').value) {
      $('url').value = newtabUrl;
      try { localStorage.setItem('url', newtabUrl); } catch (e) {}
    }
  });
}

function saveUrl() {
  let v = $('url').value.trim();
  if (v && !/^[a-z][a-z0-9+.-]*:/i.test(v)) v = 'https://' + v;
  try {
    if (v && !/^(https?|file):$/.test(new URL(v).protocol)) throw 0;
  } catch (e) {
    return toast('msg', '网址无效（不支持 chrome:// 等内部页面）');
  }
  localStorage.setItem('url', v);
  store.set({ newtabUrl: v }).catch(() => {}); // 同时存一份到同步存储，新设备上可恢复
  $('url').value = v;
  toast('msg', '已保存');
}
$('save').onclick = saveUrl;
$('url').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveUrl();
});

/* ---------- Linkding 地址 ---------- */
// 返回规范化的地址（保留子路径、去掉末尾斜杠）；空返回 ''；无效返回 null
function normBase(s) {
  s = s.trim();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol) || !u.hostname) return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch (e) {
    return null;
  }
}

async function saveLinkding() {
  const v = normBase($('linkding').value);
  if (v === null) return toast('lmsg', '地址无效');
  const token = $('ld-token').value.trim();
  const granted = v ? await grantHost({ url: v }) : true; // 访问该服务器需要授权，首次保存会弹出授权
  try {
    await store.set({ linkdingUrl: v });
    await chrome.storage.local.set({ linkdingToken: token }); // 令牌只存本机
  } catch (e) {
    return toast('lmsg', '保存失败');
  }
  $('linkding').value = v;
  if (!v) return toast('lmsg', '已清空，Linkding 功能不可用');
  if (!granted) return toast('lmsg', '已保存，但未授权该域名，无法连接 Linkding', 3500);
  toast('lmsg', token ? '已保存' : '已保存，但还没有填写 API 令牌', 3000);
}
$('lsave').onclick = saveLinkding;
for (const el of [$('linkding'), $('ld-token')]) {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveLinkding();
  });
}

// 用当前填写的内容请求一条书签，验证地址、令牌和授权；不需要先保存
$('ltest').onclick = async () => {
  const base = normBase($('linkding').value);
  const token = $('ld-token').value.trim();
  if (!base) return toast('lmsg', '请先填写服务器地址');
  if (!token) return toast('lmsg', '请先填写 API 令牌');
  if (!(await grantHost({ url: base }))) return toast('lmsg', '未授权该域名');
  toast('lmsg', '测试中…', 10000);
  try {
    const r = await ldList({ base, token, ready: true }, { limit: 1 });
    toast('lmsg', `连接成功，共 ${r.count} 条书签`, 4000);
  } catch (e) {
    toast('lmsg', '连接失败：' + e.message, 5000);
  }
};

const unreadSel = $('ld-unread');
unreadSel.addEventListener('change', () => saveSync({ linkdingUnread: unreadSel.value !== 'off' }, 'lumsg'));

/* ---------- 按键录入（倍速、翻译、Linkding 三处快捷键共用） ---------- */
// 点击按钮进入录入状态，之后按下的键交给该按钮的 onKey 处理，返回值：
//   true      已接受，结束录入
//   字符串    错误提示，继续等待
//   undefined 忽略这次按键（如单独按下修饰键），继续等待
// Esc / Tab 取消录入
let cap = null;       // { btn, render, msgId, onKey }
let swallowUp = '';   // 需吞掉的 keyup（避免空格/回车触发按钮点击）
const capturing = (btn) => !!cap && cap.btn === btn;
const isModifierKey = (e) => ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key);

function bindCapture(btn, render, msgId, onKey) {
  btn.onclick = () => {
    cap = { btn, render, msgId, onKey };
    render();
  };
  btn.onblur = () => {
    if (capturing(btn)) {
      cap = null;
      render();
    }
  };
}

document.addEventListener(
  'keydown',
  (e) => {
    if (!cap) return;
    e.preventDefault();
    e.stopPropagation();
    const c = cap;
    if (e.code === 'Escape' || e.code === 'Tab') {
      swallowUp = e.code;
      cap = null;
      return c.render();
    }
    const r = c.onKey(e);
    if (r === undefined) return;
    swallowUp = e.code;
    if (r === true) {
      cap = null;
      c.render();
    } else {
      toast(c.msgId, r);
    }
  },
  true
);

document.addEventListener(
  'keyup',
  (e) => {
    if (swallowUp && e.code === swallowUp) {
      e.preventDefault();
      swallowUp = '';
    }
  },
  true
);

/* ---------- 倍速快捷键 ---------- */
const keyBtns = [...document.querySelectorAll('button.key[data-act]')];
let keys = structuredClone(XL_KEYS);

function renderKeys() {
  for (const b of keyBtns) {
    b.classList.toggle('on', capturing(b));
    b.textContent = capturing(b) ? '请按下按键…' : keys[b.dataset.act].label;
  }
}

const persistKeys = () => saveSync({ speedKeys: keys }, 'kmsg');
const labelOf = (e) => (e.code === 'Space' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key);

for (const b of keyBtns) {
  bindCapture(b, renderKeys, 'kmsg', (e) => {
    if (isModifierKey(e)) return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return '请使用单个按键（不带 Ctrl/Alt/Shift）';
    if (e.code === tkey.code || Object.keys(keys).some((a) => a !== b.dataset.act && keys[a].code === e.code)) {
      return '该按键已被其他功能使用';
    }
    keys[b.dataset.act] = { code: e.code, label: labelOf(e) };
    persistKeys();
    return true;
  });
}

$('kdef').onclick = () => {
  keys = structuredClone(XL_KEYS);
  cap = null;
  renderKeys();
  persistKeys();
};

/* ---------- 深色样式网站 ---------- */
// 返回规范化的域名；空行返回 ''；无效返回 null
function normHost(s) {
  s = s
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, '')
    .replace(/^\*\./, '')
    .replace(/^www\./, '');
  if (!s) return '';
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(s) && (s.includes('.') || s === 'localhost') ? s : null;
}

$('dsave').onclick = async () => {
  const list = [];
  const bad = [];
  for (const line of $('dark').value.split(/[\s,;，；]+/).filter(Boolean)) {
    const h = normHost(line);
    if (h === null) bad.push(line);
    else if (h && !list.includes(h)) list.push(h);
  }
  try {
    await store.set({ darkSites: list });
  } catch (e) {
    return toast('dmsg', '保存失败');
  }
  $('dark').value = list.join('\n');
  toast('dmsg', bad.length ? `已保存 ${list.length} 个，忽略无效：${bad.join('、')}` : `已保存 ${list.length} 个网站`, 2500);
};

/* ---------- 扫码：图片右键菜单开关（qrMenu，默认开启）与「右键前预览」网站（qrSites） ---------- */
$('qr-menu').addEventListener('change', (e) => saveSync({ qrMenu: e.target.checked }, 'qrmsg'));
$('qrsave').onclick = async () => {
  const list = [];
  const bad = [];
  for (const line of $('qr-sites').value.split(/[\s,;，；]+/).filter(Boolean)) {
    const h = normHost(line);
    if (h === null) bad.push(line);
    else if (h && !list.includes(h)) list.push(h);
  }
  try {
    await store.set({ qrSites: list });
  } catch (e) {
    return toast('qrsmsg', '保存失败');
  }
  $('qr-sites').value = list.join('\n');
  toast('qrsmsg', bad.length ? `已保存 ${list.length} 个，忽略无效：${bad.join('、')}` : `已保存 ${list.length} 个网站`, 2500);
};
store.get(['qrMenu', 'qrSites']).then((r) => {
  const c = xlQrCfg(r);
  $('qr-menu').checked = c.menu;
  $('qr-sites').value = c.sites.join('\n');
});

/* ---------- 网页翻译：服务列表（trServices）与语言、Mtrans 地址（mtransCfg），都存 storage.local ---------- */
const tl = { url: $('tl-url'), from: $('tl-from'), target: $('tl-target') };

const fillTranslate = (c) => {
  tl.url.value = c.url;
  tl.from.value = c.from;
  tl.target.value = c.target;
  $('bi-tgt').textContent = c.target;
};
const readTranslate = () => ({
  url: tl.url.value.trim(),
  from: tl.from.value.trim() || XL_TRANSLATE.from,
  target: tl.target.value.trim() || XL_TRANSLATE.target,
});

// 后台脚本跨域请求需要该域名的访问权限，首次使用新域名时会弹出授权；返回是否已授权，地址无效返回 null
async function grantHost(cfg) {
  if (!cfg.url) return true;
  let origins;
  try {
    origins = xlOrigins(cfg);
  } catch (e) {
    return null;
  }
  if (await chrome.permissions.contains({ origins })) return true;
  return chrome.permissions.request({ origins }).catch(() => false);
}

// 保存语言和 Mtrans 地址；msgId 是提示显示的位置
async function saveTranslate(msgId = 'tmsg') {
  const cfg = readTranslate();
  const granted = await grantHost(cfg);
  if (granted === null) return toast(msgId, '接口地址无效');
  try {
    await chrome.storage.local.set({ mtransCfg: cfg });
  } catch (e) {
    return toast(msgId, '保存失败');
  }
  fillTranslate(cfg);
  toast(msgId, granted ? '已保存' : '已保存，但未授权该域名，翻译将无法使用', 3500);
}
$('tsave').onclick = () => saveTranslate('tmsg');
$('tl-url-save').onclick = () => saveTranslate('tl-url-msg');
tl.url.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveTranslate('tl-url-msg');
});
for (const el of [tl.from, tl.target]) {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveTranslate('tmsg');
  });
}

/* AI / DeepL 设置（存 storage.local，含密钥：不同步、不导出） */
const aiEl = {
  preset: $('ai-preset'),
  oUrl: $('ai-openai-url'),
  oKey: $('ai-openai-key'),
  oModel: $('ai-openai-model'),
  cKey: $('ai-claude-key'),
  cModel: $('ai-claude-model'),
  gKey: $('ai-gemini-key'),
  gModel: $('ai-gemini-model'),
  dKey: $('ai-deepl-key'),
  prompt: $('ai-prompt'),
};
const fillAi = (c) => {
  aiEl.oUrl.value = c.openai.url;
  aiEl.oKey.value = c.openai.key;
  aiEl.oModel.value = c.openai.model;
  aiEl.cKey.value = c.claude.key;
  aiEl.cModel.value = c.claude.model;
  aiEl.gKey.value = c.gemini.key;
  aiEl.gModel.value = c.gemini.model;
  aiEl.dKey.value = c.deepl.key;
  aiEl.prompt.value = c.prompt;
};
const readAi = () =>
  xlAiCfg({
    openai: { url: aiEl.oUrl.value, key: aiEl.oKey.value, model: aiEl.oModel.value },
    claude: { key: aiEl.cKey.value, model: aiEl.cModel.value },
    gemini: { key: aiEl.gKey.value, model: aiEl.gModel.value },
    deepl: { key: aiEl.dKey.value },
    prompt: aiEl.prompt.value,
  });
fillAi(xlAiCfg());
chrome.storage.local.get('aiCfg').then((r) => fillAi(xlAiCfg(r.aiCfg)));

async function saveAi(msgId) {
  const cfg = readAi();
  try {
    await chrome.storage.local.set({ aiCfg: cfg });
  } catch (e) {
    return toast(msgId, '保存失败');
  }
  fillAi(cfg);
  toast(msgId, '已保存');
}
for (const id of ['ai-openai', 'ai-claude', 'ai-gemini', 'ai-deepl']) $(`${id}-save`).onclick = () => saveAi(`${id}-msg`);
$('ai-psave').onclick = () => saveAi('ai-pmsg');
aiEl.preset.onchange = () => {
  const p = XL_AI_PRESETS.find((x) => x.id === aiEl.preset.value);
  if (p) {
    aiEl.oUrl.value = p.url;
    aiEl.oModel.value = p.model;
  }
  aiEl.preset.value = '';
};
for (const el of Object.values(aiEl)) {
  if (el.tagName === 'INPUT') el.addEventListener('keydown', (e) => e.key === 'Enter' && saveAi('ai-pmsg'));
}

// 开启一个还没配置好的服务时，直接展开它的编辑面板
const needsSetup = (id) => {
  const c = readAi();
  if (id === 'deepl') return !c.deepl.key;
  if (id === 'openai') return !c.openai.url || !c.openai.model;
  if (id === 'claude') return !c.claude.key || !c.claude.model;
  if (id === 'gemini') return !c.gemini.key || !c.gemini.model;
  if (id === 'mtrans') return !tl.url.value.trim();
  return false;
};

/* 服务列表：开关、测试、编辑 */
const svcRows = Object.fromEntries([...document.querySelectorAll('.svc-wrap')].map((w) => [w.dataset.svc, w]));
// 网页翻译和视频字幕各有一份服务开关：trServices（网页）、ytServices（字幕；不存在时沿用网页）
let svcScope = 'page';
let svcPage = xlTrServices();
let svcVideo = null; // null = 视频字幕沿用网页翻译的设置
const svcCur = () => (svcScope === 'video' ? svcVideo || svcPage : svcPage);

function renderSvc() {
  const on = svcCur();
  for (const [id, w] of Object.entries(svcRows)) w.querySelector('.sw input').checked = !!on[id];
  document.querySelectorAll('#svc-scope button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === svcScope);
    b.setAttribute('aria-checked', String(b.dataset.v === svcScope));
  });
  $('svc-scope-note').textContent =
    svcScope === 'page'
      ? '网页翻译（整页、划词、段落翻译）使用的服务'
      : svcVideo
        ? 'YouTube 等视频字幕使用的服务（已单独设置）'
        : 'YouTube 等视频字幕使用的服务（现在沿用网页翻译的设置，改动开关后会单独保存）';
  $('svc-inherit').hidden = !(svcScope === 'video' && svcVideo);
}
renderSvc();
chrome.storage.local.get(['trServices', 'ytServices', 'mtransCfg']).then((r) => {
  svcPage = xlTrServices(r.trServices, r.mtransCfg);
  svcVideo = r.ytServices && typeof r.ytServices === 'object' ? xlTrServices(r.ytServices) : null;
  renderSvc();
});
$('svc-scope').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  svcScope = b.dataset.v;
  renderSvc();
};
$('svc-inherit').onclick = async () => {
  try {
    await chrome.storage.local.remove('ytServices');
  } catch (e) {
    return;
  }
  svcVideo = null;
  renderSvc();
};

const svcOut = (id, text, cls = '') => {
  const o = svcRows[id].querySelector('.svc-out');
  o.textContent = text;
  o.className = 'svc-out ' + cls;
};
const svcMore = (id, open) => {
  const m = svcRows[id].querySelector('.svc-more');
  if (m) m.hidden = open === undefined ? !m.hidden : !open;
  return m && !m.hidden;
};

for (const [id, w] of Object.entries(svcRows)) {
  w.querySelector('.sw input').onchange = async (e) => {
    const next = { ...svcCur(), [id]: e.target.checked };
    try {
      if (svcScope === 'video') await chrome.storage.local.set({ ytServices: next });
      else await chrome.storage.local.set({ trServices: next });
    } catch (err) {
      e.target.checked = !e.target.checked;
      return svcOut(id, '保存失败', 'err');
    }
    if (svcScope === 'video') svcVideo = next;
    else svcPage = next;
    $('svc-inherit').hidden = !(svcScope === 'video' && svcVideo);
    if (svcScope === 'video') renderSvc();
    if (e.target.checked && needsSetup(id)) svcMore(id, true); // 开启了还没配置好的服务：直接展开编辑
  };
  w.querySelector('.svc-edit').onclick = () => {
    if (svcMore(id) && id === 'builtin') biStatus();
  };
  w.querySelector('.svc-test').onclick = () => testService(id);
}

async function testService(id) {
  const btn = svcRows[id].querySelector('.svc-test');
  btn.disabled = true;
  svcOut(id, '测试中…');
  try {
    if (id === 'builtin') {
      const cfg = readTranslate();
      const t0 = Date.now();
      // 点击测试属于用户操作，允许在这里下载缺少的语言模型
      const out = await xlBuiltinTranslate('Hello, world!', { ...cfg, from: cfg.from === 'auto' ? 'en' : cfg.from }, true);
      return svcOut(id, `✓ ${Date.now() - t0}ms  Hello, world! → ${out}`, 'ok');
    }
    const cfg = readTranslate();
    if (id === 'mtrans') {
      const granted = await grantHost(cfg);
      if (granted === null) return svcOut(id, '✗ 接口地址无效', 'err');
      if (!granted) return svcOut(id, '✗ 未授权该域名', 'err');
    }
    const r = await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_TEST, cfg, service: id, ai: readAi() }).catch(() => null);
    if (!r || !r.lines) return svcOut(id, '✗ 后台无响应，请重新加载扩展', 'err');
    svcOut(id, r.lines.join('\n'), r.lines.some((l) => l.startsWith('✗')) ? 'err' : 'ok');
  } catch (e) {
    svcOut(id, '✗ ' + (e && e.message ? e.message : e), 'err');
  } finally {
    btn.disabled = false;
  }
}

/* 浏览器内置 AI：查看 / 下载语言模型（下载需要用户点击触发，所以放在设置页） */
const BI_STATE = { available: '已下载，可以使用', downloadable: '未下载，点击右侧按钮下载', downloading: '正在下载', unavailable: '不支持这个语言组合' };
async function biStatus() {
  const el = $('bi-status');
  if (!xlBuiltinSupported()) {
    el.textContent = '当前浏览器不支持内置翻译（Translator API），需要 Chrome 138+ 或 Edge 148+。';
    $('bi-dl').disabled = true;
    return;
  }
  const src = $('bi-src').value;
  const tgt = xlBiLang(readTranslate().target);
  el.textContent = `${src} → ${tgt}：检查中…`;
  try {
    const a = await Promise.race([
      Translator.availability({ sourceLanguage: src, targetLanguage: tgt }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('超时，请稍后再试')), 5000)),
    ]);
    el.textContent = `${src} → ${tgt}：${BI_STATE[a] || a}`;
  } catch (e) {
    el.textContent = `${src} → ${tgt}：无法检查（${e.message}）`;
  }
}
$('bi-src').onchange = biStatus;
$('bi-dl').onclick = async () => {
  const btn = $('bi-dl');
  const src = $('bi-src').value;
  const tgt = xlBiLang(readTranslate().target);
  btn.disabled = true;
  try {
    xlBi.bad.delete(`${src}>${tgt}`);
    await xlBuiltinGet(src, tgt, true, (p) => toast('bi-msg', `下载中 ${Math.round(p * 100)}%`, 0));
    toast('bi-msg', '语言模型已就绪');
  } catch (e) {
    toast('bi-msg', '失败：' + e.message, 4000);
  } finally {
    btn.disabled = false;
    biStatus();
  }
};

/* ---------- WebRTC 防泄露（chrome.privacy） ---------- */
const rtcSel = $('rtc');
const RTC = chrome.privacy && chrome.privacy.network.webRTCIPHandlingPolicy;

function rtcHelp(level) {
  const map = {
    controlled_by_this_extension: '当前由本扩展控制。',
    controllable_by_this_extension: '当前未被任何扩展接管（浏览器默认）。',
    controlled_by_other_extensions: '⚠ 已被其他扩展控制，本扩展无法修改，请先停用对方的 WebRTC 设置。',
    not_controllable: '⚠ 该设置被浏览器或企业策略锁定，无法修改。',
  };
  $('rtc-help').textContent = map[level] || '';
  rtcSel.disabled = level === 'controlled_by_other_extensions' || level === 'not_controllable';
}

async function loadRtc() {
  if (!RTC) {
    rtcSel.disabled = true;
    $('rtc-help').textContent = '当前浏览器不支持该功能。';
    return;
  }
  try {
    const d = await RTC.get({});
    const v = xlRtcChoice(d);
    if ([...rtcSel.options].some((o) => o.value === v)) rtcSel.value = v; // 别的扩展设了这里没有的值（如 proxy_only）时保持原样，只显示提示
    rtcHelp(d.levelOfControl);
  } catch (e) {}
}

rtcSel.addEventListener('change', async () => {
  try {
    // 选「默认」时释放控制权，而不是写入 default
    if (rtcSel.value === 'default') await RTC.clear({});
    else await RTC.set({ value: rtcSel.value });
    toast('rmsg', '已保存');
  } catch (e) {
    toast('rmsg', '保存失败');
  }
  loadRtc();
});
if (RTC && RTC.onChange) RTC.onChange.addListener(loadRtc);
loadRtc();

/* ---------- 翻译快捷键（鼠标所在段落） ---------- */
let tkey = { ...XL_TKEY };
const tkBtn = $('tk-key');
const tkMode = $('tk-mode');
tkMode.value = XL_TMODE;

const isModCode = (c) => /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(c);
const MOD_NAME = { Shift: 'Shift', Control: 'Ctrl', Alt: 'Alt', Meta: 'Meta' };
function tLabelOf(e) {
  const m = /^(Shift|Control|Alt|Meta)(Left|Right)$/.exec(e.code);
  return m ? (m[2] === 'Left' ? '左 ' : '右 ') + MOD_NAME[m[1]] : labelOf(e);
}

function renderTkey() {
  tkBtn.classList.toggle('on', capturing(tkBtn));
  tkBtn.textContent = capturing(tkBtn) ? '请按下按键…' : tkey.label;
}

const saveT = () => saveSync({ translateKey: tkey, translateMode: tkMode.value }, 'tkmsg');

// 可以单独使用左/右修饰键（如默认的右 Shift），但不接受组合键
bindCapture(tkBtn, renderTkey, 'tkmsg', (e) => {
  const held = [e.ctrlKey, e.altKey, e.metaKey, e.shiftKey].filter(Boolean).length;
  if (held > (isModCode(e.code) ? 1 : 0)) return '请使用单个按键（不带组合键）';
  if (Object.values(keys).some((k) => k.code === e.code)) return '该按键已被倍速功能使用';
  tkey = { code: e.code, label: tLabelOf(e) };
  saveT();
  return true;
});
tkMode.addEventListener('change', saveT);
$('tk-def').onclick = () => {
  tkey = { ...XL_TKEY };
  tkMode.value = XL_TMODE;
  cap = null;
  renderTkey();
  saveT();
};
renderTkey();

/* ---------- Linkding 快捷键（组合键） ---------- */
let lkey = { ...XL_LKEY };
const lkBtn = $('lk-key');

function mainLabel(e) {
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
  if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
  return labelOf(e);
}

function renderLkey() {
  lkBtn.classList.toggle('on', capturing(lkBtn));
  lkBtn.textContent = capturing(lkBtn) ? '请按下组合键…' : lkey.code ? lkey.label : '未设置';
}

const saveLkey = () => saveSync({ linkdingKey: lkey }, 'lkmsg', lkey.code ? '已保存' : '已清除，快捷键不可用');

// 必须带 Ctrl / Alt / Meta 之一；单独按下修饰键时继续等待主键
bindCapture(lkBtn, renderLkey, 'lkmsg', (e) => {
  if (isModifierKey(e)) return;
  if (!(e.ctrlKey || e.altKey || e.metaKey)) return '请使用包含 Ctrl / Alt / Meta 的组合键';
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(mainLabel(e));
  lkey = { code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, label: parts.join(' + ') };
  saveLkey();
  return true;
});
$('lk-def').onclick = () => {
  lkey = { ...XL_LKEY };
  cap = null;
  renderLkey();
  saveLkey();
};
$('lk-off').onclick = () => {
  lkey = { code: '', label: '' };
  cap = null;
  renderLkey();
  saveLkey();
};
renderLkey();

/* ---------- 扩展启停列表：隐藏项 ---------- */
const hx = $('hx');

function hxIcon(e) {
  const icons = e.icons || [];
  const best = icons.find((i) => i.size >= 32) || icons[icons.length - 1];
  const ph = () => {
    const d = document.createElement('div');
    d.className = 'ph';
    d.textContent = (e.name || '?').trim().charAt(0).toUpperCase();
    return d;
  };
  if (!best) return ph();
  const img = document.createElement('img');
  img.alt = '';
  img.src = best.url;
  img.onerror = () => img.replaceWith(ph());
  return img;
}

async function loadHx() {
  let hidden = new Set();
  let all = [];
  try {
    const r = await store.get('hiddenExts');
    if (Array.isArray(r.hiddenExts)) hidden = new Set(r.hiddenExts);
    all = await chrome.management.getAll();
  } catch (e) {}
  const exts = sortExts(all.filter((e) => e.type === 'extension' && e.id !== chrome.runtime.id));
  hx.innerHTML = '';
  if (!exts.length) {
    const d = document.createElement('div');
    d.className = 'none';
    d.textContent = '没有其他扩展';
    return hx.append(d);
  }
  for (const e of exts) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = hidden.has(e.id);
    const name = document.createElement('span');
    name.textContent = e.name;
    label.title = e.name;
    label.append(cb, hxIcon(e), name);
    cb.addEventListener('change', () => {
      cb.checked ? hidden.add(e.id) : hidden.delete(e.id); // 已卸载扩展的 ID 也保留，重装后仍然隐藏
      saveSync({ hiddenExts: [...hidden] }, 'hxmsg');
    });
    hx.append(label);
  }
}
loadHx();

/* ---------- YouTube 字幕翻译 ---------- */
const ytSel = $('yt-mode');
ytSel.value = XL_YTMODE;
ytSel.addEventListener('change', () => saveSync({ ytMode: ytSel.value }, 'ytmsg'));
const ytSegSel = $('yt-seg');
ytSegSel.value = XL_YTSEG;
ytSegSel.addEventListener('change', () => saveSync({ ytSeg: ytSegSel.value }, 'ytsegmsg'));
const ytPolSel = $('yt-policy');
ytPolSel.value = XL_YTPOLICY;
ytPolSel.addEventListener('change', () => saveSync({ ytPolicy: ytPolSel.value }, 'ytpolmsg'));
const ytCcSel = $('yt-cc');
ytCcSel.addEventListener('change', () => saveSync({ ytFollowCc: ytCcSel.value === 'on' }, 'ytccmsg'));
$('sel-btn').addEventListener('change', (e) => saveSync({ selTrBtn: e.target.checked }, 'selmsg'));

/* ---------- 自动翻译、不翻译的语言、译文缓存 ---------- */
const trAutoSel = $('tr-auto');
trAutoSel.addEventListener('change', () => saveSync({ trAuto: trAutoSel.value }, 'trautomsg'));
const langList = (v) => [...new Set(String(v).split(/[\s,;，；]+/).map(xlLangBase).filter(Boolean))];
$('trsitesave').onclick = async () => {
  const always = xlTrSites($('tr-always').value);
  const never = xlTrSites($('tr-never').value);
  const skip = langList($('tr-skip').value);
  await saveSync({ trSiteAlways: always, trSiteNever: never, trSkipLangs: skip }, 'trsitemsg', '已保存');
  $('tr-always').value = always.join('\n'); // 显示整理后的结果（去掉协议和路径、去重）
  $('tr-never').value = never.join('\n');
  $('tr-skip').value = skip.join(', ');
};
const trCacheSel = $('tr-cache');
trCacheSel.addEventListener('change', () => saveSync({ trCachePersist: trCacheSel.value === 'on' }, 'trcachemsg'));
$('tr-cache-clear').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: XL_MSG.CACHE_CLEAR }).catch(() => null);
  toast('trclearmsg', r && r.ok ? '已清除译文缓存' : '清除失败', 2200);
};

/* ---------- 备份与恢复 ---------- */
const BACKUP_KEYS = xlStoreKeys('sync', 'backup'); // 见 shared/schema.js
const isStr = (v) => typeof v === 'string';
const isKeyObj = (v) => !!v && typeof v === 'object' && isStr(v.code);
const isHttpUrl = (u) => {
  try {
    return /^(https?|file):$/.test(new URL(u).protocol);
  } catch (e) {
    return false;
  }
};

// 只保留认识的字段，格式不对的字段直接丢弃，避免导入一份损坏的文件把设置搞坏
function sanitizeBackup(d) {
  const s = d.sync && typeof d.sync === 'object' ? d.sync : {};
  const out = { sync: {}, local: {}, newtab: null };

  if (s.speedKeys && typeof s.speedKeys === 'object') {
    const k = {};
    for (const a of ['dec', 'inc', 'reset']) {
      const v = s.speedKeys[a];
      if (isKeyObj(v) && v.code) k[a] = { code: v.code, label: isStr(v.label) ? v.label : v.code };
    }
    if (Object.keys(k).length) out.sync.speedKeys = k;
  }
  if (Array.isArray(s.darkSites)) {
    const list = [];
    for (const x of s.darkSites) {
      const h = isStr(x) ? normHost(x) : null;
      if (h && !list.includes(h)) list.push(h);
    }
    out.sync.darkSites = list;
  }
  if (isStr(s.linkdingUrl)) {
    const v = normBase(s.linkdingUrl);
    if (v !== null) out.sync.linkdingUrl = v;
  }
  if (typeof s.linkdingUnread === 'boolean') out.sync.linkdingUnread = s.linkdingUnread;
  if (['off', 'auto'].includes(s.trAuto)) out.sync.trAuto = s.trAuto;
  if (Array.isArray(s.trSiteAlways)) out.sync.trSiteAlways = xlTrSites(s.trSiteAlways);
  if (Array.isArray(s.trSiteNever)) out.sync.trSiteNever = xlTrSites(s.trSiteNever);
  if (Array.isArray(s.trSkipLangs)) out.sync.trSkipLangs = [...new Set(s.trSkipLangs.filter(isStr).map(xlLangBase).filter(Boolean))];
  if (typeof s.trCachePersist === 'boolean') out.sync.trCachePersist = s.trCachePersist;
  if (XL_TR_KEYS.some((k) => k in s)) {
    const c = xlTrCfg(s); // 译文显示设置：整理成合法值再导入
    Object.assign(out.sync, { trMode: c.mode, trStyle: c.style, trAccent: c.accent, trColor: c.color, trSize: c.size });
  }
  if (isKeyObj(s.linkdingKey)) {
    const v = s.linkdingKey;
    out.sync.linkdingKey = { code: v.code, ctrl: !!v.ctrl, alt: !!v.alt, shift: !!v.shift, meta: !!v.meta, label: isStr(v.label) ? v.label : '' };
  }
  if (isKeyObj(s.translateKey) && s.translateKey.code) {
    out.sync.translateKey = { code: s.translateKey.code, label: isStr(s.translateKey.label) ? s.translateKey.label : s.translateKey.code };
  }
  if (['single', 'double', 'off'].includes(s.translateMode)) out.sync.translateMode = s.translateMode;
  if (['bilingual', 'only', 'off'].includes(s.ytMode)) out.sync.ytMode = s.ytMode;
  if (['sentence', 'raw'].includes(s.ytSeg)) out.sync.ytSeg = s.ytSeg;
  if (['captions', 'audio'].includes(s.ytPolicy)) out.sync.ytPolicy = s.ytPolicy;
  if (typeof s.ytSrc === 'string' && (s.ytSrc === '' || /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/.test(s.ytSrc))) out.sync.ytSrc = s.ytSrc;
  if (typeof s.ytFollowCc === 'boolean') out.sync.ytFollowCc = s.ytFollowCc;
  if (typeof s.selTrBtn === 'boolean') out.sync.selTrBtn = s.selTrBtn;
  if (typeof s.qrMenu === 'boolean') out.sync.qrMenu = s.qrMenu;
  if (Array.isArray(s.qrSites)) {
    const list = [];
    for (const x of s.qrSites) {
      const h = isStr(x) ? normHost(x) : null;
      if (h && !list.includes(h)) list.push(h);
    }
    out.sync.qrSites = list;
  }
  if (s.ytStyle && typeof s.ytStyle === 'object') out.sync.ytStyle = xlYtStyle(s.ytStyle);
  if (typeof s.ytPos === 'number') out.sync.ytPos = xlYtPos(s.ytPos);
  if (Array.isArray(s.hiddenExts)) out.sync.hiddenExts = s.hiddenExts.filter(isStr);
  if (isStr(s.newtabUrl) && (s.newtabUrl === '' || isHttpUrl(s.newtabUrl))) {
    out.sync.newtabUrl = s.newtabUrl;
    out.newtab = s.newtabUrl;
  }

  // 代理服务：整理成合法配置；规则库地址只接受 http(s)
  const pc = d.local && d.local.proxyCfg;
  if (pc && typeof pc === 'object') {
    const c = xlProxyCfg(pc);
    const httpUrl = (u) => /^https?:\/\//i.test(u) && isHttpUrl(u);
    out.local.proxyCfg = {
      ...c,
      servers: c.servers.slice(0, 50000),
      rules: c.rules.slice(0, 200000),
      siteUrl: httpUrl(c.siteUrl) ? c.siteUrl : XL_PROXY_DEFAULT.siteUrl,
      ipUrl: httpUrl(c.ipUrl) ? c.ipUrl : XL_PROXY_DEFAULT.ipUrl,
    };
  }

  const m = d.local && d.local.mtransCfg;
  if (m && typeof m === 'object' && (!isStr(m.url) || m.url === '' || isHttpUrl(m.url))) out.local.mtransCfg = xlTranslateCfg(m);
  const sv = d.local && d.local.trServices;
  if (sv && typeof sv === 'object') out.local.trServices = xlTrServices(sv);
  const yv = d.local && d.local.ytServices;
  if (yv && typeof yv === 'object') out.local.ytServices = xlTrServices(yv);
  return out;
}

async function exportSettings() {
  try {
    const sync = await store.get(BACKUP_KEYS);
    const { mtransCfg, trServices, ytServices, proxyCfg } = await chrome.storage.local.get(xlStoreKeys('local', 'backup'));
    const url = localStorage.getItem('url');
    if (url !== null) sync.newtabUrl = url;
    const data = {
      app: 'xl-extension',
      version: chrome.runtime.getManifest().version,
      exportedAt: new Date().toISOString(),
      sync,
      local: { ...(mtransCfg ? { mtransCfg } : {}), ...(trServices ? { trServices: xlTrServices(trServices) } : {}), ...(ytServices ? { ytServices: xlTrServices(ytServices) } : {}), ...(proxyCfg ? { proxyCfg: xlProxyCfg(proxyCfg) } : {}) }, // 代理规则库（Geosite / GeoIP 数据）不导出，导入后会重新下载
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `极限扩展-设置-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('bkmsg', '已导出');
  } catch (e) {
    toast('bkmsg', '导出失败');
  }
}

async function importSettings(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    return toast('bkmsg', '导入失败：不是有效的 JSON 文件', 3500);
  }
  if (!data || data.app !== 'xl-extension' || typeof data.sync !== 'object') {
    return toast('bkmsg', '导入失败：不是本扩展导出的设置文件', 3500);
  }
  const r = sanitizeBackup(data);
  const n = Object.keys(r.sync).length + (r.local.mtransCfg ? 1 : 0) + (r.local.trServices ? 1 : 0) + (r.local.ytServices ? 1 : 0) + (r.local.proxyCfg ? 1 : 0);
  if (!n) return toast('bkmsg', '导入失败：文件里没有可用的设置', 3500);
  if (!confirm(`将导入 ${n} 项设置，并覆盖当前的同名设置。继续吗？`)) return;
  try {
    if (Object.keys(r.sync).length) await store.set(r.sync);
    if (r.local.mtransCfg) await chrome.storage.local.set({ mtransCfg: r.local.mtransCfg });
    if (r.local.trServices) await chrome.storage.local.set({ trServices: r.local.trServices });
    if (r.local.ytServices) await chrome.storage.local.set({ ytServices: r.local.ytServices });
    if (r.local.proxyCfg) await chrome.storage.local.set({ proxyCfg: r.local.proxyCfg });
    if (r.newtab !== null) localStorage.setItem('url', r.newtab);
  } catch (e) {
    return toast('bkmsg', '导入失败：保存出错', 3500);
  }
  let text = '已导入，正在刷新…';
  let wait = 800;
  const cfg = r.local.mtransCfg;
  if (cfg && cfg.url && (!r.local.trServices || r.local.trServices.mtrans) && !(await chrome.permissions.contains({ origins: xlOrigins(cfg) }).catch(() => false))) {
    text = '已导入，但翻译接口的域名未授权，请到「翻译服务」点一次保存';
    wait = 4000;
  }
  // 代理服务：已授权就在后台下载规则库并应用；否则提示去代理服务页点一次保存授权
  const pcfg = r.local.proxyCfg;
  if (pcfg) {
    const need = xlProxyOrigins(pcfg);
    const granted = !need.length || (await chrome.permissions.contains({ origins: need }).catch(() => false));
    chrome.runtime.sendMessage({ type: granted ? XL_MSG.PROXY_UPDATE : XL_MSG.PROXY_APPLY }).catch(() => {});
    if (!granted) {
      text = '已导入，但代理的规则库地址或认证需要授权，请到「代理服务」点一次「保存并应用」';
      wait = 4000;
    }
  }
  toast('bkmsg', text, wait + 500);
  setTimeout(() => location.reload(), wait);
}

$('export').onclick = exportSettings;
$('import').onclick = () => $('import-file').click();
$('import-file').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = ''; // 允许重复选择同一个文件
  if (f) importSettings(f);
};

/* ---------- 译文显示（保留原文 / 引用样式） ---------- */
const trEl = { mode: $('tr-mode'), style: $('tr-style'), accent: $('tr-accent'), color: $('tr-color'), size: $('tr-size') };
let trColorSet = false; // false 表示译文颜色跟随页面

const readTr = () => ({
  trMode: trEl.mode.value,
  trStyle: trEl.style.value,
  trAccent: trEl.accent.value,
  trColor: trColorSet ? trEl.color.value : '',
  trSize: trEl.size.value,
});

// 预览用和网页里同一套样式；直接替换时，预览只显示被替换成译文的一行
function renderTr() {
  const c = xlTrCfg(readTr());
  const replace = c.mode === 'replace';
  $('tr-preview-style').textContent = xlTrCss(c, '#tr-preview xl-tr') + (replace ? '#tr-preview xl-tr{display:none!important}' : '');
  $('tr-orig').textContent = replace ? '敏捷的棕色狐狸跳过了那只懒狗。' : 'The quick brown fox jumps over the lazy dog.';
  $('tr-color-note').textContent = trColorSet ? trEl.color.value.toUpperCase() : '跟随页面';
  for (const el of [trEl.style, trEl.accent, trEl.color, trEl.size, $('tr-color-clear')]) el.disabled = replace; // 替换模式下这些样式不起作用
  trEl.color.style.opacity = trColorSet && !replace ? '' : '.35'; // 跟随页面时把色块变淡，表示没有自定义颜色
  $('tr-color-clear').disabled = replace || !trColorSet;
}

function fillTr(raw) {
  const c = xlTrCfg(raw);
  trEl.mode.value = c.mode;
  trEl.style.value = c.style;
  trEl.accent.value = c.accent;
  trColorSet = !!c.color;
  trEl.color.value = c.color || '#808080';
  trEl.size.value = c.size;
  renderTr();
}

function saveTr() {
  renderTr();
  return saveSync(readTr(), 'trmsg');
}

for (const el of [trEl.mode, trEl.style, trEl.accent, trEl.size]) el.addEventListener('change', saveTr);
trEl.accent.addEventListener('input', renderTr); // 拖动取色时实时预览
trEl.color.addEventListener('input', () => {
  trColorSet = true;
  renderTr();
});
trEl.color.addEventListener('change', saveTr);
$('tr-color-clear').onclick = () => {
  trColorSet = false;
  saveTr();
};
$('tr-def').onclick = () => {
  fillTr({});
  saveTr();
};
fillTr({});
store.get(XL_TR_KEYS).then(fillTr);

/* ---------- 字幕样式（YouTube）：原文 / 译文的颜色、大小、粗细，背景颜色与透明度 ---------- */
const ysEl = { oc: $('yts-oc'), tc: $('yts-tc'), bg: $('yts-bg'), os: $('yts-os'), ow: $('yts-ow'), ts: $('yts-ts'), tw: $('yts-tw'), ba: $('yts-ba') };
let ys = xlYtStyle();
let ysTimer = 0;

function ysRender() {
  $('yts-box').style.background = xlYtBg(ys); // 原文在上、译文在下，同一个底色框（和播放器里一致）
  Object.assign($('yts-o').style, { color: ys.oc, fontSize: ys.os + 'px', fontWeight: ys.ow });
  Object.assign($('yts-t').style, { color: ys.tc, fontSize: ys.ts + 'px', fontWeight: ys.tw });
  ysEl.oc.value = ys.oc;
  ysEl.tc.value = ys.tc;
  ysEl.bg.value = ys.bg;
  if (document.activeElement !== ysEl.os) ysEl.os.value = ys.os;
  if (document.activeElement !== ysEl.ts) ysEl.ts.value = ys.ts;
  ysEl.ow.value = String(ys.ow);
  ysEl.tw.value = String(ys.tw);
  ysEl.ba.value = ys.ba;
  $('yts-bav').textContent = ys.ba + '%';
}

// save=false：拖动中只更新预览；save=true：整理成合法值后保存（稍等一下合并连续的修改）
function ysSet(patch, save) {
  ys = xlYtStyle({ ...ys, ...patch });
  ysRender();
  if (save) {
    clearTimeout(ysTimer);
    ysTimer = setTimeout(() => saveSync({ ytStyle: ys }, 'yts-msg'), 200);
  }
}
// 取色器：拖动时实时预览，选定后保存（起始颜色就是当前值，默认文字白色、背景黑色）
for (const k of ['oc', 'tc', 'bg']) {
  ysEl[k].addEventListener('input', () => ysSet({ [k]: ysEl[k].value }, false));
  ysEl[k].addEventListener('change', () => ysSet({ [k]: ysEl[k].value }, true));
}
for (const k of ['os', 'ts']) {
  ysEl[k].addEventListener('input', () => {
    if (ysEl[k].value !== '') ysSet({ [k]: ysEl[k].value }, false);
  });
  ysEl[k].addEventListener('change', () => {
    ysSet({ [k]: ysEl[k].value }, true); // 超出 10–80 或留空时整理回合法值
    ysEl[k].value = ys[k];
  });
}
for (const k of ['ow', 'tw']) ysEl[k].addEventListener('change', () => ysSet({ [k]: ysEl[k].value }, true));
ysEl.ba.addEventListener('input', () => ysSet({ ba: ysEl.ba.value }, false));
ysEl.ba.addEventListener('change', () => ysSet({ ba: ysEl.ba.value }, true));
$('yts-def').onclick = () => {
  ys = xlYtStyle();
  ysRender();
  saveSync({ ytStyle: ys }, 'yts-msg');
};
ysRender();
store.get('ytStyle').then((r) => {
  ys = xlYtStyle(r.ytStyle);
  ysRender();
});

/* ---------- 载入已保存的设置 ---------- */
renderKeys();
store.get(['speedKeys', 'darkSites', 'linkdingUrl', 'linkdingUnread', 'translateKey', 'translateMode', 'linkdingKey', 'ytMode', 'ytSeg', 'ytPolicy', 'ytFollowCc', 'selTrBtn', 'trAuto', 'trSiteAlways', 'trSiteNever', 'trSkipLangs', 'trCachePersist']).then(({ speedKeys, darkSites, linkdingUrl, linkdingUnread, translateKey, translateMode, linkdingKey, ytMode, ytSeg, ytPolicy, ytFollowCc, selTrBtn, trAuto, trSiteAlways, trSiteNever, trSkipLangs, trCachePersist }) => {
  $('sel-btn').checked = selTrBtn === true;
  trAutoSel.value = trAuto === 'auto' ? 'auto' : 'off';
  $('tr-always').value = Array.isArray(trSiteAlways) ? trSiteAlways.join('\n') : '';
  $('tr-never').value = Array.isArray(trSiteNever) ? trSiteNever.join('\n') : '';
  $('tr-skip').value = Array.isArray(trSkipLangs) ? trSkipLangs.join(', ') : '';
  trCacheSel.value = trCachePersist === false ? 'off' : 'on';
  for (const act of Object.keys(keys)) {
    if (speedKeys && speedKeys[act] && speedKeys[act].code) keys[act] = speedKeys[act];
  }
  renderKeys();
  if (Array.isArray(darkSites)) $('dark').value = darkSites.join('\n');
  $('linkding').value = linkdingUrl ?? '';
  unreadSel.value = linkdingUnread === false ? 'off' : 'on';
  if (translateKey && translateKey.code) tkey = translateKey;
  if (['single', 'double', 'off'].includes(translateMode)) tkMode.value = translateMode;
  renderTkey();
  if (linkdingKey && typeof linkdingKey.code === 'string') lkey = linkdingKey;
  if (['bilingual', 'only', 'off'].includes(ytMode)) ytSel.value = ytMode;
  if (['sentence', 'raw'].includes(ytSeg)) ytSegSel.value = ytSeg;
  if (['captions', 'audio'].includes(ytPolicy)) ytPolSel.value = ytPolicy;
  ytCcSel.value = ytFollowCc === true ? 'on' : 'off';
  renderLkey();
});
fillTranslate(xlTranslateCfg());
xlLoadTranslateCfg().then(fillTranslate);
chrome.storage.local.get('linkdingToken').then(({ linkdingToken }) => {
  $('ld-token').value = typeof linkdingToken === 'string' ? linkdingToken : '';
});

/* ---------- 左侧分类导航（地址栏 # 记住当前分类，刷新后停留在原处） ---------- */
const navBtns = [...document.querySelectorAll('.nav button')];
const panels = [...document.querySelectorAll('.panel')];

function showPanel(name) {
  if (!navBtns.some((b) => b.dataset.p === name)) name = navBtns[0].dataset.p;
  for (const b of navBtns) {
    const on = b.dataset.p === name;
    b.classList.toggle('on', on);
    on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  }
  for (const p of panels) p.hidden = p.id !== 'p-' + name;
}
for (const b of navBtns) {
  b.onclick = () => {
    history.replaceState(null, '', '#' + b.dataset.p);
    showPanel(b.dataset.p);
  };
}
window.addEventListener('hashchange', () => showPanel(location.hash.slice(1)));
showPanel(location.hash.slice(1));
