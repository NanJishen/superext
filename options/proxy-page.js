// 设置页「代理」分类：读写设置、授权、触发后台应用 / 更新规则库、测试分流结果
// 依赖 shared.js、proxy-core.js；包在函数里，避免和 options.js 的全局名字冲突
(() => {
  let geo = { site: {}, ip: {}, time: 0 };

  function readForm() {
    return xlProxyCfg({
      mode: $('px-mode').value,
      servers: $('px-servers').value,
      rules: $('px-rules').value,
      source: $('px-src').value,
      siteUrl: $('px-site').value.trim(),
      ipUrl: $('px-ip').value.trim(),
      updateDays: $('px-days').value,
      active: $('px-active').value,
    });
  }

  // 默认出口下拉框：选项来自上面的服务器列表
  function fillActive(want) {
    const sel = $('px-active');
    const list = xlParseServers($('px-servers').value).list;
    const cur = want !== undefined ? want : sel.value;
    sel.innerHTML = '';
    list.forEach((s) => {
      const o = document.createElement('option');
      o.value = o.textContent = s.name;
      sel.append(o);
    });
    sel.value = list.some((s) => s.name === cur) ? cur : list[0] ? list[0].name : '';
  }
  $('px-servers').addEventListener('input', () => fillActive());

  // 只有选「自定义」时才显示两个下载地址输入框
  function toggleCustom() {
    const custom = $('px-src').value === 'custom';
    $('px-site-row').hidden = $('px-ip-row').hidden = !custom;
  }
  $('px-src').addEventListener('change', toggleCustom);

  function fillForm(cfg) {
    $('px-mode').value = cfg.mode;
    $('px-servers').value = cfg.servers;
    fillActive(cfg.active);
    $('px-rules').value = cfg.rules;
    $('px-src').value = cfg.source;
    $('px-site').value = cfg.siteUrl;
    $('px-ip').value = cfg.ipUrl;
    $('px-days').value = String(cfg.updateDays);
    toggleCustom();
  }

  // 输出多行结果；每项是 [文字, 样式类]
  function show(el, items) {
    el.textContent = '';
    items.forEach(([text, cls], i) => {
      const s = document.createElement('span');
      if (cls) s.className = cls;
      s.textContent = text + (i < items.length - 1 ? '\n' : '');
      el.appendChild(s);
    });
  }

  // 保存设置；必要时请求授权（要在点击事件里尽早调用）
  async function save() {
    const cfg = readForm();
    const origins = xlProxyOrigins(cfg);
    const notes = [];
    if (origins.length && !(await chrome.permissions.contains({ origins }))) {
      if (!(await chrome.permissions.request({ origins }))) notes.push(['未授予访问权限：规则库下载或代理认证可能失败', 'warn']);
    }
    await chrome.storage.local.set({ proxyCfg: cfg });
    return { cfg, notes };
  }

  function renderGeo(cfg) {
    const pr = xlParseRules(cfg.rules, xlParseServers(cfg.servers).list);
    const items = [];
    for (const n of pr.sites) {
      const g = geo.site[n];
      items.push([`geosite:${n}  ${g ? g.s.length + g.f.length + g.k.length + ' 条' : '未下载'}`, g ? '' : 'warn']);
    }
    for (const n of pr.ips) {
      const g = geo.ip[n];
      items.push([`geoip:${n}  ${g ? g.length / 2 + ' 段' : '未下载'}`, g ? '' : 'warn']);
    }
    if (items.length && geo.time) items.push(['规则库更新于 ' + new Date(geo.time).toLocaleString(), '']);
    if (items.length && cfg.mode === 'rules' && cfg.updateDays) {
      const next = Math.max(geo.time + cfg.updateDays * 864e5, Date.now());
      items.push(['下次自动更新：' + (geo.time ? new Date(next).toLocaleDateString() + ' 之后' : '即将开始'), '']);
    }
    show($('px-geo'), items);
  }

  async function loadGeo() {
    const r = (await chrome.storage.local.get('proxyGeo')).proxyGeo || {};
    geo = { site: r.site || {}, ip: r.ip || {}, time: r.time || 0 };
  }

  function renderApply(r, extra) {
    const items = [];
    if (r.ok) {
      const label = { off: '代理已关闭', rules: '已应用：规则分流', global: '已应用：全局代理' }[r.mode];
      items.push([label + (r.bytes ? `（PAC ${(r.bytes / 1024).toFixed(1)} KB）` : ''), 'ok']);
      if (r.control && r.control !== 'controlled_by_this_extension' && r.mode !== 'off') {
        items.push(['代理设置当前被其他扩展或策略控制，本扩展的设置不会生效：' + r.control, 'err']);
      }
    } else items.push(['未应用', 'err']);
    for (const e of r.errors || []) items.push(['✗ ' + e, 'err']);
    for (const w of r.warnings || []) items.push(['! ' + w, 'warn']);
    show($('px-status'), [...items, ...(extra || [])]);
  }

  function busy(on) {
    $('px-save').disabled = $('px-update').disabled = on;
  }

  $('px-save').onclick = async () => {
    busy(true);
    try {
      const { cfg, notes } = await save();
      const r = await chrome.runtime.sendMessage({ type: XL_MSG.PROXY_APPLY });
      renderApply(r, notes);
      renderGeo(cfg);
    } catch (e) {
      show($('px-status'), [['✗ ' + e.message, 'err']]);
    }
    busy(false);
  };

  $('px-update').onclick = async () => {
    busy(true);
    show($('px-status'), [['正在下载规则库…', '']]);
    try {
      const { cfg, notes } = await save();
      const r = await chrome.runtime.sendMessage({ type: XL_MSG.PROXY_UPDATE });
      await loadGeo();
      renderGeo(cfg);
      const lines = (r.lines || []).map((l) => [l, l[0] === '✓' ? 'ok' : l[0] === '✗' ? 'err' : '']);
      if (r.apply) renderApply(r.apply, [...notes, ...lines]);
      else show($('px-status'), [...notes, ...lines]);
    } catch (e) {
      show($('px-status'), [['✗ ' + e.message, 'err']]);
    }
    busy(false);
  };

  $('px-test').onclick = () => {
    const out = $('px-tout');
    const host = xlNormHost($('px-th').value);
    if (!host) return show(out, [['请输入域名或网址', 'warn']]);
    const cfg = readForm();
    const c = xlProxyCompile(cfg, geo);
    if (c.errors.length) return show(out, c.errors.map((e) => ['✗ ' + e, 'err']));
    const r = xlProxyLookup(cfg, c, host, $('px-ti').value.trim());
    const items = [[`${host} → ${r.label}`, r.tok === 'B' ? 'err' : 'ok'], [r.why, '']];
    if (cfg.mode === 'off') items.push(['当前模式是「关闭」，以上只是按规则的模拟结果', 'warn']);
    if (r.rough) items.push(['未填写 IP：GEOIP / IP-CIDR 规则无法判断，浏览器实际会在本地解析域名后再匹配', 'warn']);
    for (const w of c.warnings) items.push(['! ' + w, 'warn']);
    show(out, items);
  };

  (async () => {
    const r = await chrome.storage.local.get('proxyCfg');
    const cfg = xlProxyCfg(r.proxyCfg);
    fillForm(cfg);
    await loadGeo();
    renderGeo(cfg);
  })();
})();
