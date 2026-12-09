// 弹出菜单仪表盘的「扫码」按钮：识别当前标签页可见区域里的二维码（截图 + 本机识别，由后台 qr.js 完成，图片不会上传）。
// 结果逐条列出：点一项复制内容；是网页地址的再多一个「打开」按钮。依赖 shared.js（XL_MSG、xlQrWebUrl）。
(() => {
  const btn = $('pb-qr');
  const status = $('pb-qs');
  const box = $('pb-ql');
  let busy = false;

  function say(text, cls) {
    status.textContent = text || '';
    status.className = cls || '';
  }

  function clear() {
    say('');
    box.textContent = '';
  }

  function copyRow(text, row) {
    navigator.clipboard.writeText(text).then(() => {
      const meta = row.querySelector('.pbm');
      const old = meta.textContent;
      row.classList.add('copied');
      meta.textContent = '已复制';
      setTimeout(() => {
        row.classList.remove('copied');
        meta.textContent = old;
      }, 1000);
    }).catch(() => {});
  }

  function render(values) {
    box.textContent = '';
    for (const text of values) {
      const url = xlQrWebUrl(text);
      const row = document.createElement('div');
      row.className = 'pbr';
      const ic = document.createElement('span');
      ic.className = 'pbi ok';
      ic.textContent = '✓';
      const name = document.createElement('span');
      name.className = 'pbn';
      name.textContent = name.title = text;
      const meta = document.createElement('span');
      meta.className = 'pbm';
      meta.textContent = (url ? '网址' : '文本') + ' · 点击复制';
      row.append(ic, name, meta);
      if (url) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'pbo';
        open.textContent = '打开';
        open.onclick = (e) => {
          e.stopPropagation(); // 不触发整行的「复制」
          chrome.tabs.create({ url: url.href });
        };
        row.append(open);
      }
      row.onclick = () => copyRow(text, row);
      box.append(row);
    }
  }

  btn.onclick = async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    clear();
    say('正在识别…');
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !/^https?:/i.test(tab.url || '')) return say('当前页面不是普通网页，无法识别', 'err');
      const r = await chrome.runtime.sendMessage({ type: XL_MSG.QR_SCAN_TAB, tabId: tab.id });
      if (!r || !r.ok) return say('识别失败：' + ((r && r.error) || '没有收到结果'), 'err');
      if (!r.values.length) return say('没有识别到二维码：请让二维码完整显示在页面上（识别的是当前可见区域）');
      say(`识别到 ${r.values.length} 个二维码，点一项复制内容`, 'ok');
      render(r.values);
    } catch (e) {
      say('识别失败：' + e.message, 'err');
    } finally {
      busy = false;
      btn.disabled = false;
    }
  };
})();
