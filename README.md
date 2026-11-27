# 极限扩展 2.7

Chrome（Manifest V3）扩展：新标签页跳转、视频倍速、网站深色样式、书签栏与扩展启停、划词搜索与翻译、Linkding 稍后阅读、网页 / YouTube 字幕翻译、代理分流（GeoIP / Geosite）、页面检测（RSS、加载失败域名、解右键）、闹钟提醒、侧边栏。

## 安装

1. 解压后，在 `chrome://extensions` 打开「开发者模式」，点「加载已解压的扩展程序」，选择本目录。
2. `icons/` 里是占位图标，用你自己的 16 / 32 / 48 / 128 像素 PNG 覆盖同名文件即可。

## 目录

```
manifest.json
icons/          图标（占位，可替换）
shared/         各处共用：shared.js（常量、消息类型 XL_MSG、小工具）、schema.js（存储键一览）、
                linkding.js（API 客户端）、proxy-core.js（分流规则引擎）、dom.js（页面用的 $）
background/     Service Worker：background.js（菜单、消息路由表 ROUTES）、translate-service.js、
                dark-registry.js、proxy.js、probe.js、alarm.js
content/        内容脚本：content.js（倍速、快捷键，每个页面都加载）、dark.js、translate.js（按需注入）、youtube.js
popup/          弹出菜单：popup.html / popup.css，popup-core → bookmarks → ext → linkding → dark → keys →
                proxy → alarm → popup（启动流程，最后加载）；panel.html 是侧边栏入口
options/        设置页：options.html / options.css / options.js / proxy-page.js
pages/          新标签页、闹钟提示窗口
tests/ tools/   单元测试和静态检查（开发用，不影响扩展）
```

## 开发

需要 Node 18+（无其它依赖）：

```
npm run check    # 静态检查：语法、文件引用、消息类型、存储键、页面元素 id
npm test         # 单元测试：分流引擎、消息路由、闹钟、翻译服务、页面脚本加载顺序
npm run verify   # 两者都跑
```

约定：

- 消息类型统一用 `XL_MSG.*`（shared/shared.js）；后台在 `ROUTES` 表里按类型分发，`own: true` 表示只接受扩展自己的页面。
- 新增存储键先登记到 `shared/schema.js`（区域、是否备份），`npm run check` 会检查漏登记。
- 弹出菜单的脚本是普通脚本，共用全局作用域：`popup-*.js` 里只定义函数，启动代码（会触发异步回调的）放在最后加载的 `popup.js`。
- 内容脚本不能用 ES 模块，所以共用代码保持为带 `xl` 前缀的全局函数。
