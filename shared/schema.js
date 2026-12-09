// 存储键一览（单一来源）：每个键属于哪个存储区、是否随「导出设置」备份。
// 新增设置项时在这里登记；tools/check.js 会检查代码里读写的键是否都已登记，避免漏掉备份或拼错键名。
//   sync     浏览器账号同步（设置类）
//   local    只存本机（令牌、大体积数据、运行状态）
//   session  浏览器关闭即清空（缓存、检测记录）
const XL_SCHEMA = {
  sync: {
    speedKeys: { backup: true, note: '倍速快捷键' },
    darkSites: { backup: true, note: '深色样式网站列表' },
    linkdingUrl: { backup: true, note: 'Linkding 服务器地址' },
    linkdingUnread: { backup: true, note: '保存时标为未读' },
    linkdingKey: { backup: true, note: '保存到 Linkding 的快捷键' },
    translateKey: { backup: true, note: '翻译段落快捷键' },
    translateMode: { backup: true, note: '翻译段落触发方式' },
    ytMode: { backup: true, note: 'YouTube 字幕翻译模式' },
    ytPolicy: { backup: true, note: 'YouTube 字幕的源语言来源（captions / audio）' },
    ytSrc: { backup: true, note: 'YouTube 字幕固定使用的源语言（空 = 按策略自动选）' },
    ytFollowCc: { backup: true, note: 'YouTube 字幕是否跟随播放器的 CC 开关' },
    ytPos: { backup: true, note: 'YouTube 字幕框位置（距播放器底部的百分比）' },
    ytSeg: { backup: true, note: 'YouTube 字幕分句方式（sentence 按句 / raw 保持原样）' },
    ytStyle: { backup: true, note: 'YouTube 字幕样式（原文 / 译文的颜色、大小、粗细，背景）' },
    selTrBtn: { backup: true, note: '划词翻译按钮开关' },
    hiddenExts: { backup: true, note: '弹出菜单里隐藏的扩展' },
    trAuto: { backup: true, note: '整页翻译的自动翻译：off 关闭 / auto 页面语言与目标语言不同时自动翻译' },
    trSiteAlways: { backup: true, note: '总是自动翻译的网站（域名列表）' },
    trSiteNever: { backup: true, note: '从不自动翻译的网站（域名列表）' },
    trSkipLangs: { backup: true, note: '整页翻译时不翻译的语言（语言代码列表）' },
    trCachePersist: { backup: true, note: '译文缓存是否跨会话保存（默认开启）' },
    trMode: { backup: true, note: '译文显示：方式' },
    trStyle: { backup: true, note: '译文显示：样式' },
    trAccent: { backup: true, note: '译文显示：强调色' },
    trColor: { backup: true, note: '译文显示：文字颜色' },
    trSize: { backup: true, note: '译文显示：字号' },
    qrMenu: { backup: true, note: '扫码：图片右键菜单「复制二维码内容」开关（默认开启，false 为关闭）' },
    qrSites: { backup: true, note: '扫码：「右键前预览」二维码内容的网站（域名列表）' },
    newtabUrl: { note: '新标签页网址（导出时从 localStorage 读取，单独处理）' },
  },
  local: {
    mtransCfg: { backup: true, note: '翻译接口设置（Mtrans 地址、源语言、目标语言）' },
    trServices: { backup: true, note: '翻译服务开关（微软 / 谷歌 / 浏览器内置 AI / DeepL / Mtrans / AI 大模型）' },
    ytServices: { backup: true, note: '视频字幕使用的翻译服务开关（不存在时沿用 trServices）' },
    aiCfg: { secret: true, note: 'AI 翻译服务设置（含 API 密钥），只存本机，不备份' },
    proxyCfg: { backup: true, note: '代理设置（服务器、规则）' },
    proxyGeo: { note: '代理规则库数据，体积大，不备份，导入后重新下载' },
    linkdingToken: { secret: true, note: 'Linkding API 令牌，只存本机，不备份' },
    probeOn: { note: '页面检测是否开启' },
    alarmList: { note: '闹钟列表（含到点时间，不备份）' },
    alarmOn: { note: '闹钟总开关（false 为全部暂停，默认开启）' },
  },
  session: {
    batchState: { note: '翻译接口是否支持批量（后台休眠后保留）' },
    trCache: { note: '译文缓存（后台休眠后保留）' },
    'pb:': { prefix: true, note: '页面检测记录，键为 pb:<标签页 id>' },
  },
};

// 某个存储区里满足条件的键名，如 xlStoreKeys('sync', 'backup')
const xlStoreKeys = (area, flag) => Object.keys(XL_SCHEMA[area]).filter((k) => !flag || XL_SCHEMA[area][k][flag]);
