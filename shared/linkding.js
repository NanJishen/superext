// Linkding REST API 客户端（弹出菜单、设置页、后台脚本共用）
// 文档：https://linkding.link/api/   认证：Authorization: Token <令牌>
// 依赖 shared.js 里的 XL_LINKDING、xlOrigins

const LD_TIMEOUT = 15000;

class LdError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 0;
  }
}

// 读取配置：服务器地址和偏好存同步存储；API 令牌只存本机，不随浏览器账号同步
async function ldConfig() {
  const s = await chrome.storage.sync.get(['linkdingUrl', 'linkdingUnread']);
  const { linkdingToken } = await chrome.storage.local.get('linkdingToken');
  const base = (typeof s.linkdingUrl === 'string' ? s.linkdingUrl : XL_LINKDING).replace(/\/+$/, '');
  const token = typeof linkdingToken === 'string' ? linkdingToken.trim() : '';
  return {
    base,
    token,
    unread: s.linkdingUnread !== false, // 保存时默认标为未读（稍后阅读）
    ready: !!(base && token),
  };
}

// 统一的请求函数；失败时抛出带中文原因的 LdError
async function ldCall(cfg, path, { method = 'GET', params, body } = {}) {
  if (!cfg || !cfg.ready) throw new LdError('尚未设置 Linkding 服务器地址或 API 令牌');

  let u;
  try {
    u = new URL(cfg.base + '/api' + path);
  } catch (e) {
    throw new LdError('服务器地址无效');
  }
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }

  // 未授权该域名时 fetch 只会报 Failed to fetch，先检查才能给出准确提示
  const origins = xlOrigins({ url: cfg.base });
  if (!(await chrome.permissions.contains({ origins }).catch(() => true))) {
    throw new LdError('未授权访问该服务器，请到设置页「稍后阅读」点一次保存并允许授权');
  }

  let res;
  try {
    res = await fetch(u, {
      method,
      headers: {
        Authorization: 'Token ' + cfg.token,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(LD_TIMEOUT),
    });
  } catch (e) {
    throw new LdError(e && e.name === 'TimeoutError' ? '请求超时' : '无法连接 Linkding（请检查地址、网络和证书）');
  }

  if (res.status === 204) return null;
  const raw = await res.text().catch(() => '');
  if (!res.ok) {
    let detail = '';
    try {
      const j = JSON.parse(raw);
      detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j);
    } catch (e) {}
    if (res.status === 401 || res.status === 403) throw new LdError('API 令牌无效或没有权限', res.status);
    if (res.status === 404) throw new LdError('接口不存在（地址是否正确？Linkding 版本是否过旧？）', res.status);
    throw new LdError(`HTTP ${res.status}${detail ? '：' + detail.slice(0, 120) : ''}`, res.status);
  }
  try {
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    throw new LdError('接口返回的不是 JSON（地址是否指向 Linkding？）');
  }
}

/* ---------- 书签 ---------- */
// q 使用 Linkding 的搜索语法，如：关键词、"短语"、#标签、#a or #b、not #c
const ldList = (cfg, { q = '', offset = 0, limit = 30, archived = false } = {}) =>
  ldCall(cfg, archived ? '/bookmarks/archived/' : '/bookmarks/', { params: { q, offset, limit } });

// 检查网址是否已收藏；同时返回服务器抓取的页面信息（metadata）和会自动添加的标签（auto_tags）
const ldCheck = (cfg, url) => ldCall(cfg, '/bookmarks/check/', { params: { url } });

// 注意：网址已存在时，服务器会静默更新而不是报错
const ldSave = (cfg, bookmark) => ldCall(cfg, '/bookmarks/', { method: 'POST', body: bookmark });

const ldUpdate = (cfg, id, patch) => ldCall(cfg, `/bookmarks/${id}/`, { method: 'PATCH', body: patch });

const ldArchive = (cfg, id, archive = true) => ldCall(cfg, `/bookmarks/${id}/${archive ? 'archive' : 'unarchive'}/`, { method: 'POST' });

const ldDelete = (cfg, id) => ldCall(cfg, `/bookmarks/${id}/`, { method: 'DELETE' });

/* ---------- 标签 ---------- */
async function ldTags(cfg) {
  const names = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const r = await ldCall(cfg, '/tags/', { params: { limit: 1000, offset } });
    names.push(...r.results.map((t) => t.name));
    if (!r.next) break;
  }
  return names.sort((a, b) => a.localeCompare(b, 'zh', { sensitivity: 'base' }));
}

// 把输入框里的「标签1 标签2」整理成标签数组：空格/逗号分隔，去掉 # 前缀，去重
function ldParseTags(text) {
  const out = [];
  for (const t of String(text || '').split(/[\s,，、]+/)) {
    const name = t.replace(/^#+/, '').trim();
    if (name && !out.some((x) => x.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}
