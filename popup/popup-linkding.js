// 弹出菜单：Linkding 书签浏览、搜索、保存当前页面
/* ---------- Linkding：浏览与搜索 ---------- */
const ICON = {
  read: '<svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 5"/></svg>',
  archive: '<svg viewBox="0 0 16 16"><path d="M2.5 3.5h11v3h-11zM3.5 6.5v6h9v-6M6.5 9h3"/></svg>',
  del: '<svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8M7 7v3.5M9 7v3.5"/></svg>',
  tag: '<svg viewBox="0 0 16 16"><path d="M2.5 2.5h5l6 6-5 5-6-6z"/><circle cx="5.2" cy="5.2" r=".8"/></svg>',
};

function statusEl(text, err, retry) {
  const d = document.createElement('div');
  d.className = 'status' + (err ? ' err' : '');
  d.textContent = text;
  if (retry) {
    const b = document.createElement('button');
    b.textContent = '重试';
    b.onclick = retry;
    d.append(b);
  }
  return d;
}

chips.addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c || c.dataset.f === LD.filter) return;
  LD.filter = c.dataset.f;
  q.value = '';
  updatePlaceholder();
  render();
});

function renderLinkding() {
  chips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.f === LD.filter));
  if (LD.filter === 'tags') return renderTagList();

  const key = LD.filter + '\n' + q.value.trim();
  if (key !== LD.key) { // 筛选或搜索词变了：从头加载
    LD.key = key;
    LD.q = q.value.trim();
    LD.items = [];
    LD.offset = 0;
    LD.done = false;
    LD.error = '';
    LD.loading = false;
    LD.token++;
  }
  ldDraw(true);
  if (!LD.items.length && !LD.done && !LD.error && !LD.loading) ldMore();
}

// reset 为 true 时整体重绘，否则只追加新加载的条目（保持滚动位置）
function ldDraw(reset) {
  if (mode !== 'bm' || !LD.on || LD.filter === 'tags' || sheetOpen) return;
  if (reset) {
    list.innerHTML = '';
    LD.rendered = 0;
  }
  const old = list.querySelector('.status');
  if (old) old.remove();
  for (; LD.rendered < LD.items.length; LD.rendered++) list.append(ldItem(LD.items[LD.rendered]));

  let st = null;
  if (LD.error) st = statusEl(LD.error, true, () => { LD.error = ''; ldMore(); });
  else if (LD.loading || (!LD.done && !LD.items.length)) st = statusEl('加载中…');
  else if (!LD.items.length) {
    st = statusEl(LD.q ? '没有匹配的书签' : { unread: '没有未读的书签', archived: '没有已归档的书签' }[LD.filter] || '还没有书签');
  }
  if (st) list.append(st);

  // 内容还不够一屏时继续加载
  if (!LD.loading && !LD.done && !LD.error && list.scrollHeight <= list.clientHeight + 20) ldMore();
}

async function ldMore() {
  if (LD.loading || LD.done || mode !== 'bm' || !LD.on) return;
  const token = ++LD.token;
  const unreadOnly = LD.filter === 'unread';
  LD.loading = true;
  ldDraw();
  try {
    // 接口没有「只看未读」的参数，未读视图在这里过滤：一页取 100 条，凑够一屏再显示
    let got = 0;
    for (let tries = 0; tries < 10 && got < 20 && !LD.done; tries++) {
      const r = await ldList(LD.cfg, { q: LD.q, offset: LD.offset, limit: unreadOnly ? 100 : 30, archived: LD.filter === 'archived' });
      if (token !== LD.token) return; // 期间筛选条件变了，丢弃
      LD.offset += r.results.length;
      LD.done = !r.next || !r.results.length;
      const rows = unreadOnly ? r.results.filter((b) => b.unread) : r.results;
      LD.items.push(...rows);
      got += rows.length;
    }
  } catch (e) {
    if (token !== LD.token) return;
    LD.error = e.message;
  }
  LD.loading = false;
  ldDraw();
}

list.addEventListener('scroll', () => {
  if (mode === 'bm' && LD.on && LD.filter !== 'tags' && !sheetOpen && list.scrollTop + list.clientHeight > list.scrollHeight - 120) ldMore();
});

function ldItem(b) {
  const d = document.createElement('div');
  d.className = 'item ldi' + (b.unread ? ' unread' : '');
  d.tabIndex = 0;
  d.title = b.url + (b.description ? '\n' + b.description : '');
  d.append(favicon(b.url));

  const txt = document.createElement('div');
  txt.className = 'txt';
  const nm = document.createElement('div');
  nm.className = 'nm';
  nm.textContent = b.title || b.website_title || b.url;
  const meta = document.createElement('div');
  meta.className = 'meta';
  const host = document.createElement('i');
  try { host.textContent = new URL(b.url).hostname.replace(/^www\./, ''); } catch (e) { host.textContent = b.url; }
  meta.append(host);
  for (const t of b.tag_names || []) {
    const a = document.createElement('a');
    a.textContent = '#' + t;
    a.onclick = (e) => {
      e.stopPropagation();
      ldSearch('#' + t);
    };
    meta.append(a);
  }
  txt.append(nm, meta);
  d.append(txt);

  const acts = document.createElement('div');
  acts.className = 'acts';
  const addBtn = (kind, title) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ia ' + kind;
    btn.title = title;
    btn.innerHTML = ICON[kind];
    btn.onclick = (e) => {
      e.stopPropagation();
      ldDo(b, d, kind);
    };
    acts.append(btn);
  };
  if (b.unread) addBtn('read', '标为已读');
  addBtn('archive', b.is_archived ? '取消归档' : '归档');
  addBtn('del', '删除');
  d.append(acts);

  d.onclick = (e) => { if (!e.target.closest('.acts')) openUrl(b.url, e, true); };
  d.onauxclick = (e) => {
    if (e.button === 1) { e.preventDefault(); openUrl(b.url, e, true); }
  };
  d.onkeydown = (e) => { if (e.key === 'Enter' && e.target === d) openUrl(b.url, e, true); };
  return d;
}

function ldRemove(b, el) {
  const i = LD.items.indexOf(b);
  if (i >= 0) {
    LD.items.splice(i, 1);
    LD.rendered--;
  }
  el.remove();
  ldDraw();
}

async function ldDo(b, el, kind) {
  try {
    if (kind === 'read') {
      await ldUpdate(LD.cfg, b.id, { unread: false });
      b.unread = false;
      el.classList.remove('unread');
      const btn = el.querySelector('.ia.read');
      if (btn) btn.remove();
      if (LD.filter === 'unread') ldRemove(b, el);
      note('已标为已读');
    } else if (kind === 'archive') {
      const to = !b.is_archived;
      await ldArchive(LD.cfg, b.id, to);
      ldRemove(b, el);
      note(to ? '已归档' : '已取消归档');
    } else if (kind === 'del') {
      if (!confirm('从 Linkding 删除这个书签？')) return;
      await ldDelete(LD.cfg, b.id);
      ldRemove(b, el);
      note('已删除');
    }
  } catch (e) {
    note(e.message);
  }
}

// 点击标签：切到「全部」并按该标签搜索
function ldSearch(text) {
  LD.filter = 'all';
  q.value = text;
  updatePlaceholder();
  render();
}

async function renderTagList() {
  list.innerHTML = '';
  if (!LD.tags) {
    list.append(statusEl('加载中…'));
    try {
      LD.tags = await ldTags(LD.cfg);
    } catch (e) {
      if (LD.filter !== 'tags' || mode !== 'bm') return;
      list.innerHTML = '';
      return list.append(statusEl(e.message, true, renderTagList));
    }
    if (LD.filter !== 'tags' || mode !== 'bm' || sheetOpen) return;
    list.innerHTML = '';
  }
  const kw = q.value.trim().replace(/^#/, '').toLowerCase();
  const hits = LD.tags.filter((t) => t.toLowerCase().includes(kw));
  if (!hits.length) return list.append(statusEl(kw ? '没有匹配的标签' : '还没有标签'));
  for (const t of hits) {
    const d = document.createElement('div');
    d.className = 'item tagrow';
    d.tabIndex = 0;
    d.innerHTML = ICON.tag + '<div class="nm"></div>';
    d.querySelector('.nm').textContent = t;
    d.onclick = () => ldSearch('#' + t);
    d.onkeydown = (e) => { if (e.key === 'Enter') ldSearch('#' + t); };
    list.append(d);
  }
}

/* ---------- Linkding：保存当前页面（先检查是否已收藏，可编辑标题、标签） ---------- */
const sh = {
  info: $('sh-info'),
  title: $('sh-title'),
  tags: $('sh-tags'),
  sug: $('sh-sug'),
  unread: $('sh-unread'),
  save: $('sh-save'),
  del: $('sh-del'),
};
const S = { tab: null, existing: null, dirty: false };

async function openSheet() {
  if (!LD.on) {
    chrome.runtime.openOptionsPage();
    return window.close();
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/i.test(tab.url || '')) return note('当前页面无法保存到 Linkding');

  S.tab = tab;
  S.existing = null;
  S.dirty = false;
  sheetOpen = true;
  sheet.hidden = false;
  $('db').hidden = true;
  list.hidden = true;
  chips.hidden = true;
  q.hidden = true;

  sh.info.textContent = '正在检查是否已收藏…';
  sh.info.className = '';
  sh.title.value = tab.title || '';
  sh.tags.value = '';
  sh.unread.checked = LD.cfg.unread;
  sh.save.textContent = '保存';
  sh.save.disabled = false;
  sh.del.hidden = true;
  renderSug();
  sh.title.focus();
  sh.title.select();

  // 服务器会顺便抓取页面信息，可能要一两秒；期间可以先编辑
  ldCheck(LD.cfg, tab.url)
    .then((r) => {
      if (!sheetOpen || S.tab !== tab) return;
      if (r && r.bookmark) {
        S.existing = r.bookmark;
        if (!S.dirty) {
          sh.title.value = r.bookmark.title || sh.title.value;
          sh.tags.value = (r.bookmark.tag_names || []).join(' ');
          sh.unread.checked = !!r.bookmark.unread;
        }
        sh.info.textContent = '已在 Linkding 中，可以修改后更新';
        sh.info.className = 'saved';
        sh.save.textContent = '更新';
        sh.del.hidden = false;
      } else {
        sh.info.textContent = '';
        if (!S.dirty) {
          if (!tab.title && r && r.metadata && r.metadata.title) sh.title.value = r.metadata.title;
          sh.tags.value = ((r && r.auto_tags) || []).join(' '); // 服务器按规则会自动添加的标签
        }
      }
    })
    .catch((e) => {
      if (sheetOpen && S.tab === tab) sh.info.textContent = '检查失败：' + e.message;
    });

  if (!LD.tags) {
    ldTags(LD.cfg).then((t) => { LD.tags = t; renderSug(); }).catch(() => {});
  }
}

function closeSheet() {
  sheetOpen = false;
  sheet.hidden = true;
  applyView();
  render();
}

// 标签输入时，按当前正在输入的词提示已有标签
function renderSug() {
  sh.sug.innerHTML = '';
  if (!LD.tags) return;
  const v = sh.tags.value;
  const m = v.match(/(?:^|[\s,，、])#?([^\s,，、#]*)$/);
  const token = (m ? m[1] : '').toLowerCase();
  if (!token) return;
  const head = v.slice(0, v.length - m[1].length);
  const used = new Set(ldParseTags(head).map((t) => t.toLowerCase()));
  const hits = LD.tags.filter((t) => { const l = t.toLowerCase(); return l.startsWith(token) && l !== token && !used.has(l); }).slice(0, 6);
  for (const t of hits) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = '#' + t;
    b.onclick = () => {
      sh.tags.value = head + t + ' ';
      sh.tags.focus();
      renderSug();
    };
    sh.sug.append(b);
  }
}

async function saveSheet() {
  const body = { title: sh.title.value.trim(), tag_names: ldParseTags(sh.tags.value), unread: sh.unread.checked };
  sh.save.disabled = true;
  try {
    if (S.existing) await ldUpdate(LD.cfg, S.existing.id, body);
    else await ldSave(LD.cfg, { url: S.tab.url, ...body });
    note(S.existing ? '已更新' : '已保存到 Linkding');
    LD.key = ''; // 书签列表下次显示时重新加载
    LD.tags = null; // 可能新建了标签
    closeSheet();
  } catch (e) {
    note(e.message);
    sh.save.disabled = false;
  }
}

async function deleteFromSheet() {
  if (!S.existing || !confirm('从 Linkding 删除这个书签？')) return;
  try {
    await ldDelete(LD.cfg, S.existing.id);
    note('已删除');
    LD.key = '';
    closeSheet();
  } catch (e) {
    note(e.message);
  }
}

$('ld').onclick = () => (sheetOpen ? closeSheet() : openSheet());
sh.save.onclick = saveSheet;
sh.del.onclick = deleteFromSheet;
$('sh-cancel').onclick = closeSheet;
sh.title.addEventListener('input', () => (S.dirty = true));
sh.tags.addEventListener('input', () => {
  S.dirty = true;
  renderSug();
});
sheet.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeSheet();
  } else if (e.key === 'Enter' && e.target.matches('input[type=text]')) {
    e.preventDefault();
    saveSheet();
  }
});

