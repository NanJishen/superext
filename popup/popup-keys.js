// 弹出菜单：键盘导航
/* ---------- 键盘导航：↑↓ 移动，Home/End 跳到首尾，→ 展开文件夹，← 收起或回到上级 ---------- */
const navItems = () => [...list.querySelectorAll('.item')].filter((el) => el.offsetParent !== null);

document.addEventListener('keydown', (e) => {
  if (sheetOpen || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const k = e.key;
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(k)) return;
  const act = document.activeElement;
  if (act && act !== q && /^(INPUT|SELECT)$/.test(act.tagName)) return; // 代理区的输入框、下拉框自己处理方向键和 Home/End
  const items = navItems();

  if (act === q) { // 搜索框里：↓ 进入列表，其余按键留给输入框
    if (k === 'ArrowDown' && items.length) {
      e.preventDefault();
      items[0].focus();
    }
    return;
  }

  const i = items.indexOf(act);
  if (k === 'ArrowLeft' || k === 'ArrowRight') {
    if (i < 0) return;
    const el = items[i];
    const isFolder = el.classList.contains('folder');
    const open = isFolder && el.classList.contains('open');
    if (k === 'ArrowRight' && isFolder) {
      e.preventDefault();
      if (!open) el.click();
      else if (items[i + 1] && el.parentElement.contains(items[i + 1])) items[i + 1].focus();
    } else if (k === 'ArrowLeft') {
      if (open) {
        e.preventDefault();
        el.click();
      } else {
        const head = el.closest('.children') && el.closest('.children').previousElementSibling;
        if (head) {
          e.preventDefault();
          head.focus();
        }
      }
    }
    return;
  }

  if (!items.length) return;
  e.preventDefault();
  let n;
  if (k === 'Home') n = 0;
  else if (k === 'End') n = items.length - 1;
  else if (i < 0) n = k === 'ArrowDown' ? 0 : items.length - 1;
  else if (k === 'ArrowUp' && i === 0 && !q.hidden) return q.focus();
  else n = Math.min(items.length - 1, Math.max(0, i + (k === 'ArrowDown' ? 1 : -1)));
  items[n].focus();
});
