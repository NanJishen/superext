// 扩展脚本是浏览器里的全局脚本（没有 import / export）。这里把 shared.js、schema.js 和 proxy-core.js 拼起来，
// 用 new Function 在当前环境里执行，再把要测试的函数取出来。这些文件里的 chrome.* 只在函数体内，加载时不会被调用。
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = ['shared/shared.js', 'shared/schema.js', 'shared/proxy-core.js', 'shared/yt-subtitle.js', 'shared/tr-markup.js'].map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');

const names = [
  'xlOrigins', 'xlProxyCfg', 'xlIp4', 'xlSuffixHit', 'xlInRanges', 'xlRoute', 'xlAscii', 'xlCidr', 'xlMergeRanges',
  'xlParseServers', 'xlParseRules', 'xlParseGeoList', 'xlProxyFixed', 'xlProxyCompile', 'xlNormHost',
  'xlProxyLookup', 'xlProxyOrigins', 'xlGeoUrl', 'xlGeoSources', 'XL_PROXY_SOURCES', 'XL_PROXY_DEFAULT',
  'XL_MSG', 'XL_SCHEMA', 'xlStoreKeys', 'xlTrCfg', 'XL_TR_KEYS', 'XL_TR_STYLES', 'xlTrCss', 'xlTranslateCfg', 'XL_TR_SERVICES', 'xlTrServices', 'XL_TRANSLATE', 'xlAiCfg', 'xlYtStyle', 'xlYtBg', 'xlBiLang', 'xlIsTargetText', 'xlLangBase', 'xlRtcChoice', 'xlTrSites', 'xlHostIn', 'xlTrAutoDecide', 'xlMkEscape', 'xlMkUnescape', 'xlMkStrip', 'xlMkBuild', 'xlMkParse', 'xlMkResolve', 'xlDecode', 'xlClock',
  'xlYtParseJson3', 'xlYtSegment', 'xlYtHasPunct', 'xlYtJoin', 'xlYtLinger', 'xlYtPopPos', 'xlYtPickTrack', 'xlYtSourceOptions', 'xlYtTrackKey', 'XL_YTPOLICY', 'xlYtCueAt', 'xlYtFontScale', 'xlYtClampPct', 'xlYtPos', 'XL_YTPOS', 'xlYtSrtTime', 'xlYtBuildSrt', 'xlYtFileName', 'xlUtf8Len', 'xlQrCfg', 'xlQrWebUrl', 'xlHostList', 'xlHostPatterns', 'sortExts',
];

module.exports = new Function(`${src}\nreturn { ${names.join(', ')} };`)();
