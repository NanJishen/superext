// 新标签页：优先读 localStorage（同步，跳转最快）；为空时从同步存储恢复（新设备、清除数据后）；
// 都没有设置过网址时，不跳转到任何网站，显示一个设置提示
let url = '';
try { url = localStorage.getItem('url') || ''; } catch (e) {}

function showSetup() {
  const wrap = document.createElement('div');
  wrap.className = 'setup';
  const text = document.createElement('p');
  text.textContent = '还没有设置新标签页要打开的网址';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '打开设置';
  btn.onclick = () => chrome.runtime.openOptionsPage();
  wrap.append(text, btn);
  document.body.append(wrap);
}

if (url) {
  location.replace(url);
} else {
  chrome.storage.sync.get('newtabUrl')
    .then(({ newtabUrl }) => {
      const u = typeof newtabUrl === 'string' ? newtabUrl : '';
      if (!u) return showSetup();
      try { localStorage.setItem('url', u); } catch (e) {}
      location.replace(u);
    })
    .catch(showSetup);
}
