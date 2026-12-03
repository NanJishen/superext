# 极限扩展

一个 Chrome（Manifest V3）扩展，把日常浏览里常用的小功能装在一起，全部在本地运行，没有自己的服务器。

需要 Chrome 114 或更高版本（Edge 等 Chromium 内核浏览器同理）。

## 功能

- **新标签页**：打开时直接跳转到你在设置页填写的网址（换设备后自动从同步恢复）；没填时显示设置提示。
- **视频 / 音频倍速**：快捷键调速（默认 S 减速、D 加速、R 重置，可在设置页自定义），也能控制 Shadow DOM 里的播放器。
- **网站深色样式**：只对指定网站生效。
- **弹出菜单**：仪表盘（上面是代理，下面是闹钟，每次打开弹窗默认显示）、书签栏、扩展启停、Linkding 稍后阅读；也可作为侧边栏使用。
- **划词搜索与翻译**：右键快捷搜索；框选文字后出现翻译按钮（可开关）。
- **网页翻译**：整页翻译（保留原文或替换原文）、鼠标所在段落快捷键翻译、可自定义译文样式。弹出菜单仪表盘的按钮栏里有「翻译」按钮，也可以用右键菜单「翻译此页」。
- **YouTube 字幕翻译**：整条字幕轨提前翻译，按播放进度显示，倍速和拖动进度条都不受影响；字幕颜色、大小、背景可调。
- **代理分流**：按规则（域名、GeoIP / Geosite）选择直连或代理，含 WebRTC 防泄露。
- **仪表盘按钮栏**（弹出菜单第一页）：检测（发现 RSS、记录加载失败的域名；高亮表示正在记录，再点一次停止）、翻译当前页、保存到 Linkding、当前网站深色开关、解除右键 / 选择限制。
- **闹钟提醒**：一次性或循环。

## 安装

1. 下载或克隆本仓库。
2. 在 `chrome://extensions` 打开「开发者模式」，点「加载已解压的扩展程序」，选择仓库目录。
3. `icons/` 里是占位图标，用自己的 16 / 32 / 48 / 128 像素 PNG 覆盖同名文件即可。

## 翻译服务

在设置页的「翻译服务」里开关。网页翻译和视频字幕可以各自选择服务（字幕没单独设置时沿用网页的设置）。

| 服务 | 需要 | 说明 |
| --- | --- | --- |
| 浏览器内置 AI | Chrome 138+ / Edge 148+ | 本地运行，免费；首次使用要在设置页下载语言模型 |
| OpenAI 兼容 / Claude / Gemini | API Key | 大模型翻译，质量最好；OpenAI 兼容接口覆盖 OpenAI、DeepSeek、OpenRouter、Ollama 等 |
| DeepL | API Key | 有免费额度 |
| 微软、谷歌 | 无 | 使用浏览器内置翻译所用的免费接口，属于非官方接口，可能随时变化；谷歌在部分地区需要代理 |
| Mtrans | 接口地址 | 自建的翻译接口，需要自己填写地址 |

使用顺序：浏览器内置 AI → AI 大模型 → DeepL → 微软 → 谷歌 → Mtrans，前一个翻不了的才交给下一个。失败的请求会按指数退避重试；某个服务连续失败会暂停一分钟再试；译文有缓存。

> Ollama 需要允许扩展访问：启动时设置环境变量 `OLLAMA_ORIGINS=chrome-extension://*`。

## 隐私与网络请求

- 所有设置只存在浏览器里：普通设置存 `storage.sync`（随浏览器账号同步），**API Key 和 Linkding 令牌只存 `storage.local`，不同步、不会出现在导出的设置里**。
- 扩展没有统计和遥测。只有你使用到的功能才会联网，且只发给对应的服务：
  - **翻译**：待翻译的文字发给你开启的翻译服务（微软、谷歌、DeepL、Anthropic、Google Gemini，或你填写的 OpenAI 兼容 / Mtrans 地址）。只想本地翻译就只开「浏览器内置 AI」。
  - **Linkding**：发给你填写的服务器。
  - **代理规则**：Geosite / GeoIP 数据默认从 GitHub（MetaCubeX/meta-rules-dat 等）或 jsDelivr 下载。
  - **RSS 检测**：向当前网站的常见订阅地址发请求。
- 因为翻译、字幕、划词等功能要在任意网页上运行，扩展声明了对所有网站的访问权限（`host_permissions`）。

## 目录

```
manifest.json
icons/          图标（占位，可替换）
shared/         各处共用：shared.js（常量、消息类型 XL_MSG、小工具）、schema.js（存储键一览）、
                linkding.js（API 客户端）、proxy-core.js（分流规则引擎）、dom.js（页面用的 $）
background/     Service Worker：background.js（菜单、消息路由表 ROUTES）、translate-service.js、
                dark-registry.js、proxy.js、probe.js、alarm.js
content/        内容脚本：content.js（倍速、快捷键，每个页面都加载）、dark.js、translate.js（按需注入）、
                youtube.js（字幕翻译）、youtube-main.js（页面环境里捕获播放器的字幕轨）、
                selbtn.js（划词翻译按钮，开关打开才挂事件）
popup/          弹出菜单：popup.html / popup.css，popup-core → bookmarks → ext → linkding → dark → keys →
                proxy → alarm → popup（启动流程，最后加载）；panel.html 是侧边栏入口
options/        设置页：options.html / options.css / options.js / proxy-page.js
pages/          新标签页、闹钟提示窗口
tests/ tools/   单元测试和静态检查（开发用，不影响扩展）
```

## 开发

需要 Node 18+（没有其它依赖）：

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
- `shared/proxy-core.js` 里嵌入 PAC 脚本的几个函数特意写成 ES5（用 `var`），不要改成新语法。

## 许可证

MIT，见 [LICENSE](LICENSE)。
