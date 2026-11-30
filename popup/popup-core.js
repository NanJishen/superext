// 弹出菜单：公共状态与小工具（最先加载；之后的 popup-*.js 只定义函数，启动流程统一放在最后加载的 popup.js）
const list = $('list');
const q = $('q');
const tabBtns = [...document.querySelectorAll('.tab')];
let mode = ['ext', 'tr', 'px', 'al'].includes(localStorage.getItem('mode')) ? localStorage.getItem('mode') : 'bm'; // bm 书签栏 / ext 扩展 / tr 翻译 / px 代理 / al 闹钟
let barNodes = [];
let exts = [];
let bmReady = false; // 数据加载完成前不显示「为空」提示，避免闪一下
let extReady = false;

// Linkding 状态：配置是否可用、当前筛选、已加载的书签
const LD = {
  cfg: null,
  on: false,       // 已填写服务器地址和 API 令牌：书签页显示 Linkding；否则显示浏览器书签栏
  loaded: false,   // 配置读取完成前先不渲染，避免先闪一下浏览器书签
  filter: 'all',   // all / unread / archived / tags
  key: '',         // 当前列表对应的「筛选 + 搜索词」，变化时重新加载
  q: '',
  items: [],
  rendered: 0,
  offset: 0,
  done: false,
  loading: false,
  error: '',
  token: 0,        // 每次重置 +1，用来丢弃过期的请求结果
  tags: null,
  timer: 0,
};
const chips = $('chips');
const sheet = $('sheet');
let sheetOpen = false;

const isLink = (n) => n.url && !/^javascript:/i.test(n.url);

function empty(text) {
  list.innerHTML = '';
  const d = document.createElement('div');
  d.className = 'empty';
  d.textContent = text;
  list.append(d);
}

/* ---------- 提示条 ---------- */
function note(text) {
  const el = $('note');
  el.textContent = text;
  clearTimeout(el.timer);
  el.timer = setTimeout(() => (el.textContent = ''), 2200);
}

