// 弹出菜单「闹钟」标签页：设置时间（可选每小时 / 每 5 / 8 / 12 / 24 小时循环）、查看、修改和删除闹钟
// 循环选择右侧是闹钟总开关；点列表里的时间可以直接改
// 数据由后台（alarm.js）读写和调度；这里只读 storage.local 的 alarmList / alarmOn，并通过消息发指令
(() => {
  const timeIn = $('al-time');
  const repSel = $('al-rep');
  const labelIn = $('al-label');
  const st = $('al-st');
  const listEl = $('al-list');
  const swEl = $('al-on');

  const ICON_OK = '<svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 5"/></svg>';
  const ICON_X = '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

  let alarms = [];
  let enabled = true;
  let editId = null; // 正在改时间的闹钟 id：期间不自动重绘列表，免得输入框被冲掉

  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

  function dayText(ms) {
    const diff = Math.round((startOfDay(new Date(ms)) - startOfDay(new Date())) / 864e5);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    const d = new Date(ms);
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }

  function leftText(ms) {
    const m = Math.round((ms - Date.now()) / 6e4);
    if (m < 1) return '不到 1 分钟后';
    if (m < 60) return `${m} 分钟后`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} 小时${m % 60 ? ` ${m % 60} 分钟` : ''}后`;
    return `${Math.floor(h / 24)} 天${h % 24 ? ` ${h % 24} 小时` : ''}后`;
  }

  const repText = (n) => (n === 1 ? '每小时' : n === 24 ? '每天' : n > 0 ? `每 ${n} 小时` : '');

  // 「今天这个时刻；已经过了就是明天」
  function nextTime(v) {
    const [h, m] = v.split(':').map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  const isClock = (v) => /^\d{2}:\d{2}$/.test(v);
  const status = (text) => (st.textContent = text || '');

  // 向后台发指令；失败时抛出带原因的错误
  async function send(msg) {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r || !r.ok) throw new Error((r && r.error) || '后台没有响应');
    return r;
  }

  // 做一件事，出错就显示在状态行里
  async function run(fn) {
    status('');
    try {
      await fn();
    } catch (e) {
      status(e.message);
    }
  }

  function button(act, title, icon, cls = '') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ia ${cls}`.trim();
    b.dataset.act = act;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = icon; // 只用本文件里的固定 SVG
    return b;
  }

  /* ---------- 列表 ---------- */
  function rowEl(a) {
    const row = document.createElement('div');
    row.className = 'alr';
    row.dataset.id = a.id;

    const d = document.createElement('span');
    d.className = 'd';
    if (a.label) {
      const n = document.createElement('div');
      n.className = 'n';
      n.textContent = n.title = a.label;
      d.append(n);
    }
    const m = document.createElement('div');
    m.className = 'm';
    m.textContent = (enabled ? [dayText(a.time), repText(a.repeat), leftText(a.time)] : ['已暂停', repText(a.repeat)]).filter(Boolean).join(' · ');
    d.append(m);

    if (a.id === editId) {
      const inp = document.createElement('input');
      inp.type = 'time';
      inp.className = 't';
      inp.value = xlClock(a.time);
      inp.setAttribute('aria-label', '新的时间');
      row.append(inp, d, button('ok', '确定', ICON_OK, 'ok'), button('cancel', '取消', ICON_X, 'del'));
    } else {
      const t = document.createElement('span');
      t.className = 't edit';
      t.dataset.act = 'edit';
      t.title = '点击修改时间';
      t.textContent = xlClock(a.time);
      row.append(t, d, button('del', '删除', ICON_X, 'del'));
    }
    return row;
  }

  function draw() {
    listEl.classList.toggle('off', !enabled);
    if (!alarms.length) {
      const e = document.createElement('div');
      e.className = 'empty';
      e.textContent = '没有闹钟';
      return listEl.replaceChildren(e);
    }
    listEl.replaceChildren(...[...alarms].sort((x, y) => x.time - y.time).map(rowEl));
    const inp = listEl.querySelector('input.t');
    if (inp) inp.focus();
  }

  function drawSwitch() {
    swEl.classList.toggle('on', enabled);
    swEl.setAttribute('aria-checked', String(enabled));
    swEl.title = enabled ? '闹钟总开关：已开启（点击全部暂停）' : '闹钟总开关：已关闭（点击恢复）';
  }

  async function load() {
    const r = await chrome.storage.local.get(['alarmList', 'alarmOn']);
    alarms = Array.isArray(r.alarmList) ? r.alarmList : [];
    enabled = r.alarmOn !== false;
    drawSwitch();
    draw();
  }

  // 点时间 → 变成时间输入框；Enter / 勾确认，Esc / 叉取消
  function stopEdit() {
    editId = null;
    draw();
  }

  async function saveEdit(id) {
    const inp = listEl.querySelector('input.t');
    if (!inp || !isClock(inp.value)) return status('请先选择时间');
    await run(async () => {
      await send({ type: XL_MSG.ALARM_EDIT, id, time: nextTime(inp.value) });
      editId = null;
      await load(); // 后台写入存储时的变化通知会被「正在修改」挡住，这里主动刷新
    });
  }

  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const row = btn && btn.closest('.alr');
    if (!row) return;
    const id = row.dataset.id;
    switch (btn.dataset.act) {
      case 'edit':
        status('');
        editId = id;
        draw();
        break;
      case 'ok':
        saveEdit(id);
        break;
      case 'cancel':
        stopEdit();
        break;
      case 'del':
        run(() => send({ type: XL_MSG.ALARM_DEL, id }));
        break;
    }
  });

  listEl.addEventListener('keydown', (e) => {
    if (!e.target.matches('input.t')) return;
    if (e.key === 'Enter') saveEdit(e.target.closest('.alr').dataset.id);
    else if (e.key === 'Escape') {
      e.preventDefault();
      stopEdit();
    }
  });

  swEl.addEventListener('click', () => run(() => send({ type: XL_MSG.ALARM_SWITCH, on: !enabled })));

  /* ---------- 添加 ---------- */
  const addBtn = $('al-add');

  // 手动设置：今天的这个时刻；已经过了就是明天
  addBtn.addEventListener('click', () => {
    if (!isClock(timeIn.value)) return status('请先选择时间');
    run(async () => {
      await send({ type: XL_MSG.ALARM_ADD, time: nextTime(timeIn.value), repeat: Number(repSel.value), label: labelIn.value });
      labelIn.value = '';
    });
  });

  for (const el of [timeIn, labelIn]) el.addEventListener('keydown', (e) => e.key === 'Enter' && addBtn.click());

  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && (c.alarmList || c.alarmOn) && editId === null) load();
  });
  setInterval(() => !$('db').hidden && editId === null && draw(), 30000); // 只刷新「还剩多久」；仪表盘隐藏时不做任何事
  load();
})();
