// 弹出菜单：翻译标签页 —— 翻译 / 恢复当前页、目标语言、译文显示方式、YouTube 字幕、「总是翻译此网站」、翻译服务开关
// 这些设置和设置页共用同一份存储，在这里改了设置页里也会变。
const TRP = {
  tab: null,
  host: '',
  ready: false,
  scope: 'page',     // 服务开关的适用范围：page 网页翻译 / video 视频字幕
  svcPage: null,
  svcVideo: null,    // null = 视频字幕沿用网页翻译的设置
  langs: [['zh-CN', '简体中文'], ['zh-TW', '繁體中文'], ['en', 'English'], ['ja', '日本語'], ['ko', '한국어'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'], ['ru', 'Русский'], ['pt', 'Português'], ['it', 'Italiano'], ['ar', 'العربية']],
};
const trSt = (text, err) => {
  $('tr-st').textContent = text || '';
  $('tr-st').classList.toggle('err', !!err);
};
const trSegSet = (id, v) => $(id).querySelectorAll('.chip').forEach((b) => {
  b.classList.toggle('on', b.dataset.v === v);
  b.setAttribute('aria-checked', String(b.dataset.v === v));
});
const trSiteMatch = (host, d) => host === d || host.endsWith('.' + d);

const trCur = () => (TRP.scope === 'video' ? TRP.svcVideo || TRP.svcPage : TRP.svcPage);
function trRenderSvc() {
  const sv = trCur();
  $('tr-svc').replaceChildren(
    ...XL_TR_SERVICES.map((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (sv[s.id] ? ' on' : '');
      b.dataset.id = s.id;
      b.textContent = s.name;
      b.setAttribute('role', 'switch');
      b.setAttribute('aria-checked', String(!!sv[s.id]));
      return b;
    })
  );
  trSegSet('tr-scope', TRP.scope);
}
$('tr-scope').onclick = (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  TRP.scope = b.dataset.v;
  trRenderSvc();
  trSt(TRP.scope === 'video' && !TRP.svcVideo ? '视频字幕现在沿用网页翻译的服务，改动开关后会单独保存' : '');
};

async function trInit() {
  TRP.ready = false;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  TRP.tab = tab || null;
  TRP.host = '';
  try {
    const u = new URL((tab && tab.url) || '');
    if (/^https?:$/.test(u.protocol)) TRP.host = u.hostname.toLowerCase().replace(/^www\./, '');
  } catch (e) {}

  const [cfg, local, sync] = await Promise.all([
    xlLoadTranslateCfg(),
    chrome.storage.local.get(['trServices', 'ytServices', 'mtransCfg']),
    chrome.storage.sync.get(['trMode', 'ytMode', 'trSites', 'selTrBtn']),
  ]);
  TRP.svcPage = xlTrServices(local.trServices, local.mtransCfg);
  TRP.svcVideo = local.ytServices && typeof local.ytServices === 'object' ? xlTrServices(local.ytServices) : null;

  // 目标语言：列表里没有的（在设置页里手填的）也加进去
  const sel = $('tr-lang');
  const langs = TRP.langs.some(([c]) => c === cfg.target) ? TRP.langs : [...TRP.langs, [cfg.target, cfg.target]];
  sel.replaceChildren(...langs.map(([c, n]) => Object.assign(document.createElement('option'), { value: c, textContent: n })));
  sel.value = cfg.target;

  trSegSet('tr-mode', xlTrCfg(sync).mode);
  trSegSet('tr-yt', ['off', 'bilingual', 'only'].includes(sync.ytMode) ? sync.ytMode : XL_YTMODE);

  const sel1 = $('tr-sel');
  sel1.classList.toggle('on', sync.selTrBtn === true);
  sel1.setAttribute('aria-checked', String(sync.selTrBtn === true));

  const sites = Array.isArray(sync.trSites) ? sync.trSites : [];
  const auto = $('tr-auto');
  auto.disabled = !TRP.host;
  auto.classList.toggle('on', !!TRP.host && sites.some((d) => trSiteMatch(TRP.host, d)));
  auto.setAttribute('aria-checked', String(auto.classList.contains('on')));

  trRenderSvc();

  // 当前页是否已翻译：页面里的 translate.js 没注入过时没有响应，按「未翻译」处理
  const btn = $('tr-page');
  btn.disabled = !TRP.host;
  trSt(TRP.host ? '' : '当前页面无法翻译');
  let state = 'idle';
  if (TRP.host) {
    const r = await chrome.tabs.sendMessage(tab.id, { type: XL_MSG.TRANSLATE_STATE }, { frameId: 0 }).catch(() => null);
    if (r && r.state) state = r.state;
  }
  btn.textContent = state === 'done' ? '显示原文' : state === 'busy' ? '正在翻译…' : '翻译此页';
  btn.disabled = !TRP.host || state === 'busy';
  TRP.ready = true;
}

$('tr-page').onclick = async () => {
  if (!TRP.tab || !TRP.host) return;
  await chrome.runtime.sendMessage({ type: XL_MSG.TRANSLATE_TAB, tabId: TRP.tab.id }).catch(() => {});
  window.close(); // 关掉弹窗，页面上会显示翻译进度
};

$('tr-lang').onchange = async (e) => {
  try {
    // 只改目标语言，其余字段保持存储里的原样（不把默认的接口地址写进去）
    const { mtransCfg } = await chrome.storage.local.get('mtransCfg');
    await chrome.storage.local.set({ mtransCfg: { ...(mtransCfg && typeof mtransCfg === 'object' ? mtransCfg : {}), target: e.target.value } });
  } catch (err) {
    note('保存失败');
  }
};

for (const [id, pack] of [['tr-mode', (v) => ({ trMode: v })], ['tr-yt', (v) => ({ ytMode: v })]]) {
  $(id).onclick = async (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    try {
      await chrome.storage.sync.set(pack(b.dataset.v));
      trSegSet(id, b.dataset.v);
    } catch (err) {
      note('保存失败');
    }
  };
}

$('tr-sel').onclick = async () => {
  const turnOn = !$('tr-sel').classList.contains('on');
  try {
    await chrome.storage.sync.set({ selTrBtn: turnOn });
    $('tr-sel').classList.toggle('on', turnOn);
    $('tr-sel').setAttribute('aria-checked', String(turnOn));
    trSt(turnOn ? '框选网页上的文字，旁边会出现翻译按钮' : '');
  } catch (err) {
    note('保存失败');
  }
};

$('tr-auto').onclick = async () => {
  if (!TRP.host) return;
  const { trSites } = await chrome.storage.sync.get('trSites');
  let sites = Array.isArray(trSites) ? [...trSites] : [];
  const had = sites.some((d) => trSiteMatch(TRP.host, d));
  sites = had ? sites.filter((d) => !trSiteMatch(TRP.host, d)) : [...sites, TRP.host]; // 父域名（如 example.com）也一并移除，否则关不掉
  try {
    await chrome.storage.sync.set({ trSites: sites });
    $('tr-auto').classList.toggle('on', !had);
    $('tr-auto').setAttribute('aria-checked', String(!had));
    trSt(had ? '' : '已加入：以后打开这个网站会自动翻译');
  } catch (err) {
    note('保存失败');
  }
};

$('tr-svc').onclick = async (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const id = b.dataset.id;
  const turnOn = !b.classList.contains('on');
  if (turnOn) {
    // 需要密钥 / 地址的服务：还没配置好就不开启，引导去设置页
    const { aiCfg, mtransCfg } = await chrome.storage.local.get(['aiCfg', 'mtransCfg']);
    const c = xlAiCfg(aiCfg);
    const missing = { deepl: !c.deepl.key, openai: !c.openai.url || !c.openai.model, claude: !c.claude.key || !c.claude.model, gemini: !c.gemini.key || !c.gemini.model, mtrans: !xlTranslateCfg(mtransCfg).url }[id];
    if (missing) return trSt(`请先在设置页配置「${XL_TR_SERVICES.find((x) => x.id === id).name}」`, true);
  }
  try {
    const next = { ...trCur(), [id]: turnOn };
    if (TRP.scope === 'video') {
      await chrome.storage.local.set({ ytServices: next });
      TRP.svcVideo = next;
    } else {
      await chrome.storage.local.set({ trServices: next });
      TRP.svcPage = next;
    }
    b.classList.toggle('on', turnOn);
    b.setAttribute('aria-checked', String(turnOn));
    trSt('');
  } catch (err) {
    note('保存失败');
  }
};

document.addEventListener('popup:mode', (e) => {
  if (e.detail === 'tr') trInit();
});
