// 弹出菜单：扩展快速启用 / 停用
/* ---------- 扩展：快速启用 / 停用 ---------- */
function extIcon(e) {
  const icons = e.icons || [];
  const best = icons.find((i) => i.size >= 32) || icons[icons.length - 1];
  const placeholder = () => {
    const d = document.createElement('div');
    d.className = 'ph';
    d.textContent = (e.name || '?').trim().charAt(0).toUpperCase();
    return d;
  };
  if (!best) return placeholder();
  const img = document.createElement('img');
  img.alt = '';
  img.src = best.url;
  img.onerror = () => img.replaceWith(placeholder());
  return img;
}

function extEl(e) {
  const d = document.createElement('div');
  const locked = !e.mayDisable; // 被策略强制安装的扩展无法停用
  d.className = 'item ext' + (e.enabled ? ' on' : '') + (locked ? ' locked' : '');
  d.tabIndex = 0;
  d.title = e.name + (e.description ? '\n' + e.description : '') + (locked ? '\n（受策略管理，无法停用）' : '');
  const name = document.createElement('span');
  name.textContent = e.name;
  const sw = document.createElement('div');
  sw.className = 'sw';
  d.append(extIcon(e), name, sw);

  const toggle = async () => {
    if (locked) return;
    const want = !e.enabled;
    try {
      await chrome.management.setEnabled(e.id, want);
      e.enabled = want;
      d.classList.toggle('on', want);
    } catch (err) {} // 失败（如被策略禁止）时保持原状态
  };
  d.onclick = toggle;
  d.onkeydown = (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      toggle();
    }
  };
  return d;
}

function renderExts() {
  list.innerHTML = '';
  if (!extReady) return;
  if (!exts.length) return empty('没有其他扩展');
  exts.forEach((e) => list.append(extEl(e)));
}

