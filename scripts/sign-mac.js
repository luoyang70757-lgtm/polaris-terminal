'use strict';
/**
 * sign-mac.js — 给 release/mac/Polaris.app 做 ad-hoc 签名(没有开发者证书时的唯一可用方案)
 *
 * 为什么必须签(macOS 15「本地网络」隐私限制):
 *   macOS 15 起,app 访问局域网(内网 SSH/SFTP 主机)要过「本地网络」隐私授权。
 *   系统按**代码签名身份**记住这个授权,**完全没签名**的 app 会被静默拒绝:
 *   connect() 直接返回 `EHOSTUNREACH`(65,Node 报 "connect EHOSTUNREACH ××× - Local (…)"),
 *   而且系统设置里那个开关对它不起作用 —— 用户看到的就是「内网主机一律连不上」。
 *   实测(同一台机器、同一条 SSH 目标):
 *     · 未签名构建 → test:connect 报「端口未开放/拒绝连接」(EHOSTUNREACH)
 *     · `codesign --sign -`(ad-hoc)后 → 报「SSH 服务正常」
 *   同样地,Homebrew 装的未签名 `nc`(/usr/local/bin/nc)连内网报 "No route to host",
 *   而 Apple 自带的 /usr/bin/nc 正常 —— 说明拦的是**执行文件有没有签名**,不是启动方式。
 *   (历史误解:「双击启动才被拦、命令行跑二进制没事」是错的,旧提示见 main.js 的错误文案。)
 *
 * 做法:`electron-builder` 在找不到证书时只会跳过签名(产物是 "code object is not signed at all"),
 * 所以 `npm run dist` 在打包后调本脚本补一刀 ad-hoc。真正分发仍应换 Developer ID + notarize。
 *
 * 可用环境变量:
 *   POLARIS_MAC_APP        指定 .app 路径(默认 release/mac/Polaris.app)
 *   POLARIS_SKIP_ADHOC_SIGN=1  跳过(仅排障用;跳过后的包在 macOS 15 上连不了内网)
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

function main() {
  if (process.platform !== 'darwin') return; // Windows/Linux 打包没有这一步
  if (process.env.POLARIS_SKIP_ADHOC_SIGN === '1') {
    console.log('[sign-mac] 跳过 ad-hoc 签名(POLARIS_SKIP_ADHOC_SIGN=1)——该包在 macOS 15 上连不了局域网');
    return;
  }
  const app = process.env.POLARIS_MAC_APP || path.join(root, 'release', 'mac', 'Polaris.app');
  if (!fs.existsSync(app)) {
    console.log(`[sign-mac] 未找到 ${app},跳过`);
    return;
  }
  const run = (args) => execFileSync('codesign', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    // --deep:把 Frameworks 里的 Electron Framework / Helper.app 一起签(未签名的 helper 同样会被拦)
    run(['--force', '--deep', '--sign', '-', app]);
    run(['--verify', '--deep', '--strict', app]);
    const info = run(['-dv', app]);
    const signature = /Signature=(.+)/.exec(info);
    console.log(`[sign-mac] ad-hoc 签名完成: ${path.basename(app)}${signature ? ' Signature=' + signature[1].trim() : ''}`);
  } catch (e) {
    // 失败必须让 dist 失败:未签名的 macOS 包在 macOS 15 上是坏的(内网连接全被系统拒掉),
    // 悄悄产出等于把 bug 留给用户。
    console.error('[sign-mac] ad-hoc 签名失败:' + (e.stderr || e.message));
    process.exit(1);
  }
}

main();
