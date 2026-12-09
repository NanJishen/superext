# vendor/

第三方文件，不要手改。

| 文件 | 来源 | 用途 |
| --- | --- | --- |
| `zxing-reader.iife.js` | [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) 3.1.8 的 `dist/iife/reader/index.js`（全局变量 `ZXingWASM`） | 扫码服务：识别二维码（只含读取，不含生成） |
| `zxing_reader.wasm` | 同一版本的 `dist/reader/zxing_reader.wasm` | 同上，由 `offscreen/qr.js` 按文件名加载 |
| `LICENSE-zxing-wasm` | zxing-wasm 的许可证（MIT；内含的 zxing-cpp 为 Apache-2.0） | |

升级：`npm pack zxing-wasm@<版本>`，解压后用上面两个文件覆盖，然后 `npm run verify`（`tests/qr.test.js` 会用真实的 WASM 识别测试图片）。
两个文件必须来自同一个版本。
