// 整页翻译的行内标签占位（纯函数，没有 DOM / chrome 依赖，内容脚本和单元测试共用）。
// 一个段落里的链接、加粗等行内元素，翻译前被序列化成 <b0>…</b0>；没有文字内容的元素（<code>、图标、<br>）是空标签 <b1></b1>；
// 文字部分做 XML 转义（& < >）。整段连同标签一起交给翻译服务，译文回来后按编号把译文放回原来的元素里，
// 链接、样式、事件都保留。服务商常会改动标签的格式（多空格、大小写），所以解析是宽松的；但标签的数量、配对、嵌套必须完全对得上，
// 否则判为无效（返回 ok: false），由调用方降级处理，绝不把残缺的译文写进页面。

const XL_MK_SRC = '<\\s*(\\/?)\\s*[bB](\\d{1,3})\\s*>';

function xlMkEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 还原常见的实体（服务商可能把 ' " 之类也转成实体）；数字实体按码点还原
function xlMkUnescape(s) {
  return String(s).replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/g, (m, dec, hex, name) => {
    if (name) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }[name];
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    try {
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    } catch (e) {
      return m;
    }
  });
}

// 去掉所有标签并还原实体：只要文字、不要结构时用（标签对不上的降级显示）
const xlMkStrip = (s) => xlMkUnescape(String(s).replace(new RegExp(XL_MK_SRC, 'g'), ''));

// 节点描述 → 标记字符串。节点：{ text } 文字；{ id, children } 标签（children 为空 = 空标签）
function xlMkBuild(nodes) {
  return nodes.map((n) => (n.text !== undefined ? xlMkEscape(n.text) : `<b${n.id}>${xlMkBuild(n.children || [])}</b${n.id}>`)).join('');
}

// 标记字符串 → 树（文字节点已还原实体）；标签必须正确配对、嵌套，否则 ok: false
function xlMkParse(str) {
  const re = new RegExp(XL_MK_SRC, 'g');
  const root = { children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const text = (s) => {
    if (s) top().children.push({ text: xlMkUnescape(s) });
  };
  let last = 0;
  let m;
  while ((m = re.exec(str))) {
    text(str.slice(last, m.index));
    last = m.index + m[0].length;
    const id = Number(m[2]);
    if (!m[1]) {
      const node = { id, children: [] };
      top().children.push(node);
      stack.push(node);
    } else {
      if (stack.length < 2 || top().id !== id) return { ok: false, error: '标签没有正确配对' };
      stack.pop();
    }
  }
  text(str.slice(last));
  if (stack.length !== 1) return { ok: false, error: '标签没有闭合' };
  return { ok: true, items: root.children };
}

// 解析并对照原来的标签表校验：spec = { 编号: { atom: 是否空标签 } }。
// 每个编号必须恰好出现一次，不能多出没见过的编号。译文里顺序可以和原文不同（语序变了，链接位置跟着变）。
// 空标签里如果被塞进了文字，文字挪到该标签之后。返回 { ok, items } 或 { ok: false, error }
function xlMkResolve(str, spec) {
  const p = xlMkParse(str);
  if (!p.ok) return p;
  const seen = new Set();
  let error = '';
  const fix = (items) => {
    const out = [];
    for (const it of items) {
      if (it.text !== undefined) {
        out.push(it);
        continue;
      }
      if (!Object.hasOwn(spec, it.id)) {
        error = error || `多出了原文里没有的标签 b${it.id}`;
        continue;
      }
      if (seen.has(it.id)) {
        error = error || `标签 b${it.id} 重复`;
        continue;
      }
      seen.add(it.id);
      const kids = fix(it.children);
      if (spec[it.id].atom) out.push({ id: it.id, children: [] }, ...kids);
      else out.push({ id: it.id, children: kids });
    }
    return out;
  };
  const items = fix(p.items);
  if (!error) {
    for (const id of Object.keys(spec)) {
      if (!seen.has(Number(id))) {
        error = `丢失了标签 b${id}`;
        break;
      }
    }
  }
  return error ? { ok: false, error } : { ok: true, items };
}
