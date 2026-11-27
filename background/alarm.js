// 闹钟（后台，由 background.js 通过 importScripts 加载）：
//   · 每个闹钟只对应一个 chrome.alarms 定时器，到点才唤醒后台脚本；没有轮询、没有 setInterval，其余时间后台可以完全休眠
//   · 到点：系统通知（chrome.notifications）+ 弹出提示窗口（alarm.html，可选「稍后再提醒」）
//   · 循环闹钟（每 N 小时）：到点后直接算出下一个未来时刻再挂一个定时器，不累积误差，也不会补发一串错过的提醒；
//     「每天」这类整天的间隔按日历日计算、保持当地同一个钟点（跨夏令时不会漂移一小时），其余按固定小时数
//   · chrome.alarms 在浏览器重启后不保留，所以启动 / 更新时按存储重新挂上，并对已过期的闹钟补发一次提醒
//   · 总开关 alarmOn（默认开）：关闭后清掉所有定时器、闹钟不再响；列表保留。重新打开时，期间错过的不补发（一次性的丢弃，循环的跳到下一个未来时刻）
// 数据放在 storage.local：alarmList = [{ id, time（下次响铃的毫秒时间戳）, repeat（循环小时数，0 不循环）, label, wall（当地钟点的分钟数，整天循环用）}]；alarmOn = false 表示总开关关闭
const AL_KEY = 'alarmList';
const AL_ON_KEY = 'alarmOn';
const AL_MAX = 50;
const AL_PREFIX = 'al:';

// 所有读写串行执行：到点处理、添加、删除可能同时发生，避免互相覆盖
let alQ = Promise.resolve();
const alRun = (fn) => {
  const p = alQ.then(fn);
  alQ = p.catch(() => {});
  return p;
};

const alValid = (i) => i && typeof i.id === 'string' && Number.isFinite(i.time) && Number.isFinite(i.repeat);

async function alGet() {
  const r = await chrome.storage.local.get(AL_KEY);
  return Array.isArray(r[AL_KEY]) ? r[AL_KEY].filter(alValid) : [];
}

async function alEnabled() {
  const r = await chrome.storage.local.get(AL_ON_KEY);
  return r[AL_ON_KEY] !== false;
}

// 让 chrome.alarms 和列表一致：多余的清掉，缺的或时间不对的重建
async function alSync(list) {
  const have = await chrome.alarms.getAll();
  const on = await alEnabled();
  const want = new Map((on ? list : []).map((i) => [AL_PREFIX + i.id, i.time]));
  for (const a of have) {
    if (a.name.startsWith(AL_PREFIX) && !want.has(a.name)) await chrome.alarms.clear(a.name);
  }
  for (const [name, when] of want) {
    const a = have.find((x) => x.name === name);
    if (!a || Math.abs(a.scheduledTime - when) > 1000) await chrome.alarms.create(name, { when: Math.max(when, Date.now() + 500) });
  }
}

// 循环闹钟的下一次响铃时间：在原来的节奏上往后找第一个晚于现在的时刻
function alNext(item, now) {
  if (!(item.repeat > 0)) return 0;
  if (item.repeat % 24 === 0) {
    // 整天的间隔：按日历日往后数，并保持当地钟点。固定加 24 小时的话，夏令时切换那天会差一小时
    const days = item.repeat / 24;
    const wall = Number.isFinite(item.wall) ? item.wall : alWall(item.time);
    const d = new Date(item.time);
    for (let k = Math.max(1, Math.floor((now - item.time) / (days * 864e5))); ; k++) {
      d.setTime(item.time);
      d.setDate(d.getDate() + k * days);
      d.setHours(Math.floor(wall / 60), wall % 60, 0, 0);
      if (d.getTime() > now) return d.getTime();
    }
  }
  const step = item.repeat * 36e5;
  return item.time + step * (Math.floor((now - item.time) / step) + 1);
}

// 当地钟点（当天第几分钟）
const alWall = (ms) => new Date(ms).getHours() * 60 + new Date(ms).getMinutes();

function alAnnounce(item, late) {
  const t = xlClock(item.time);
  const nid = `al-${item.id}-${Date.now()}`; // 同时交给提示窗口，点「知道了」时一起关掉这条系统通知
  try {
    chrome.notifications
      .create(nid, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/128.png'),
        title: item.label || '闹钟',
        message: late ? `${t} 的提醒（电脑休眠或浏览器未运行，已错过）` : `${t} 时间到了`,
        priority: 2,
        requireInteraction: true, // 一直显示到手动关闭，避免错过
      })
      .catch(() => {});
  } catch (e) {}
  const q = new URLSearchParams({ label: item.label || '', time: String(item.time), late: late ? '1' : '0', nid });
  alOpenWindow(chrome.runtime.getURL('pages/alarm.html') + '?' + q);
}

// 提示窗口：较大，居中在用户正在用的浏览器窗口上，并抢到最前面。
// Chrome 没有「窗口始终置顶」的接口，这里用 focused + drawAttention 尽量显示在最上；之后提示页自己在刚打开的几秒内被切走时会再抢回前台
async function alOpenWindow(url) {
  const W = 640;
  const H = 420;
  let pos = {};
  try {
    const b = await chrome.windows.getLastFocused();
    if (b && b.state !== 'minimized' && b.width) pos = { left: Math.round(b.left + (b.width - W) / 2), top: Math.round(b.top + (b.height - H) / 2) };
  } catch (e) {} // 没有浏览器窗口时由系统决定位置
  try {
    const w = await chrome.windows.create({ url, type: 'popup', width: W, height: H, focused: true, ...pos });
    if (w) chrome.windows.update(w.id, { focused: true, drawAttention: true }).catch(() => {});
  } catch (e) {}
}

// 处理所有到点的闹钟，然后重新同步定时器（到点事件、浏览器启动、扩展更新都走这里）
// silent：不提醒，只把已过期的整理掉（总开关关闭时，或刚重新打开总开关时）
async function alProcess(silent = false) {
  silent = silent || !(await alEnabled());
  const now = Date.now();
  const keep = [];
  for (const it of await alGet()) {
    if (it.time > now + 1500) {
      keep.push(it);
      continue;
    }
    if (!silent) alAnnounce(it, now - it.time > 120000);
    const nx = alNext(it, now);
    if (nx) keep.push({ ...it, time: nx });
  }
  await chrome.storage.local.set({ [AL_KEY]: keep });
  await alSync(keep);
}

async function alAdd({ time, repeat, label }) {
  time = Number(time);
  repeat = Number(repeat) || 0;
  if (!Number.isFinite(time) || time <= Date.now()) throw new Error('时间已经过去了');
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > 168) throw new Error('循环间隔无效');
  const list = await alGet();
  if (list.length >= AL_MAX) throw new Error(`最多 ${AL_MAX} 个闹钟`);
  const item = { id: crypto.randomUUID(), time, repeat, label: String(label || '').trim().slice(0, 60), wall: alWall(time) };
  list.push(item);
  await chrome.storage.local.set({ [AL_KEY]: list });
  await alSync(list);
  return item.id;
}

// 修改已有闹钟的时间（备注、循环不变）
async function alEdit({ id, time }) {
  time = Number(time);
  if (!Number.isFinite(time) || time <= Date.now()) throw new Error('时间已经过去了');
  const list = await alGet();
  const item = list.find((i) => i.id === String(id));
  if (!item) throw new Error('这个闹钟已经不存在');
  item.time = time;
  item.wall = alWall(time);
  await chrome.storage.local.set({ [AL_KEY]: list });
  await alSync(list);
}

async function alSwitch(on) {
  await chrome.storage.local.set({ [AL_ON_KEY]: !!on });
  await alProcess(true); // 关：清掉定时器；开：先把关闭期间错过的整理掉，再重新挂上
}

async function alDel(id) {
  const list = (await alGet()).filter((i) => i.id !== id);
  await chrome.storage.local.set({ [AL_KEY]: list });
  await alSync(list);
}

// 来自扩展自己页面（弹出菜单、提示窗口）的指令；返回 Promise，不是闹钟指令时返回 null
function alMessage(msg) {
  if (msg.type === XL_MSG.ALARM_ADD) return alRun(() => alAdd(msg)).then((id) => ({ ok: true, id }));
  if (msg.type === XL_MSG.ALARM_DEL) return alRun(() => alDel(String(msg.id))).then(() => ({ ok: true }));
  if (msg.type === XL_MSG.ALARM_EDIT) return alRun(() => alEdit(msg)).then(() => ({ ok: true }));
  if (msg.type === XL_MSG.ALARM_SWITCH) return alRun(() => alSwitch(msg.on)).then(() => ({ ok: true }));
  if (msg.type === XL_MSG.ALARM_SNOOZE) {
    const min = Math.min(1440, Math.max(1, Number(msg.minutes) || 10));
    return alRun(async () => {
      const list = await alGet();
      list.push({ id: crypto.randomUUID(), time: Date.now() + min * 6e4, repeat: 0, label: String(msg.label || '').slice(0, 60) });
      await chrome.storage.local.set({ [AL_KEY]: list });
      await alSync(list);
    }).then(() => ({ ok: true }));
  }
  return null;
}

// 以下监听器都在顶层同步注册，后台脚本被唤醒时才不会漏事件
try {
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name.startsWith(AL_PREFIX)) alRun(alProcess).catch(() => {});
  });
  chrome.runtime.onStartup.addListener(() => alRun(alProcess).catch(() => {}));
  chrome.runtime.onInstalled.addListener(() => alRun(alProcess).catch(() => {}));
  chrome.notifications.onClicked.addListener((id) => chrome.notifications.clear(id));
} catch (e) {}
