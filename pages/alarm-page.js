// 闹钟到点时弹出的提示窗口：显示时间和备注，可以关闭，或稍后再提醒（10 分钟 / 1 小时）
// 关闭这个窗口（点「知道了」、稍后提醒、或直接关窗）时，会同时关掉对应的系统通知
const q = new URLSearchParams(location.search);
const label = q.get('label') || '';
const time = Number(q.get('time')) || Date.now();

const $ = (id) => document.getElementById(id);
$('t').textContent = xlClock(time);
$('l').textContent = label;
$('m').textContent = q.get('late') === '1' ? '这是一个已错过的提醒（电脑休眠或浏览器未运行）' : '';
document.title = label || '闹钟';

const nid = q.get('nid');
function clearNotice() {
  try {
    if (nid) chrome.notifications.clear(nid).catch(() => {});
  } catch (e) {}
}
window.addEventListener('pagehide', clearNotice); // 直接点窗口的关闭按钮也算已读

async function closeWindow() {
  clearNotice();
  try {
    const w = await chrome.windows.getCurrent();
    await chrome.windows.remove(w.id);
  } catch (e) {
    window.close();
  }
}

$('ok').addEventListener('click', closeWindow);
for (const b of document.querySelectorAll('[data-min]')) {
  b.addEventListener('click', async () => {
    try {
      const r = await chrome.runtime.sendMessage({ type: XL_MSG.ALARM_SNOOZE, label, minutes: Number(b.dataset.min) });
      if (!r || !r.ok) throw new Error((r && r.error) || '后台没有响应');
    } catch (e) {
      $('m').textContent = '没能设置稍后提醒：' + e.message; // 失败时不关窗口，免得提醒就此丢了
      return;
    }
    closeWindow();
  });
}
$('ok').focus();

// 刚弹出的 8 秒内如果被切到别的窗口，立刻抢回前台（之后恢复正常，不再打扰）
const opened = Date.now();
window.addEventListener('blur', async () => {
  if (Date.now() - opened > 8000) return;
  try {
    const w = await chrome.windows.getCurrent();
    await chrome.windows.update(w.id, { focused: true });
  } catch (e) {}
});
