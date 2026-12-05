#!/usr/bin/env node
'use strict';
/**
 * scripts/dist.js — `npm run dist` 的唯一入口:clean → electron-builder → macOS ad-hoc 签名。
 *
 * 为什么要这个薄封装(2026-12 现场):
 *   以前 package.json 里写的是
 *     "dist": "npm run clean && electron-builder && node scripts/sign-mac.js"
 *   `npm run dist -- --win --publish never` 的参数会被 npm **追加到整条命令的最后一个程序**上,
 *   于是 `--win --publish never` 全落在了 sign-mac.js 上,electron-builder 一条参数都没收到。
 *   在 tag 构建时 electron-builder 26 会因此触发**隐式发布**并因缺 GH_TOKEN 直接退出
 *   (CI: "GitHub Personal Access Token is not set …")——Windows 包已经打出来却整轮判失败。
 *
 * 现在参数原样转发给 electron-builder,签名步骤固定在其后执行:
 *   npm run dist                      → 本平台包 + (macOS)ad-hoc 签名
 *   npm run dist -- --win --publish never → 转发给 electron-builder
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function run(args, label) {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.error) {
    console.error(`[dist] ${label} 启动失败: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`[dist] ${label} 失败(exit ${r.status})`);
    process.exit(r.status || 1);
  }
}

const forwarded = process.argv.slice(2);
if (forwarded.length) console.log(`[dist] electron-builder 参数: ${forwarded.join(' ')}`);

run(['clean-release.js'], 'clean');
run([require.resolve('electron-builder/out/cli/cli.js'), ...forwarded], 'electron-builder');
// 非 darwin 会自动跳过(Windows CI 上这一步是 no-op)
run(['scripts/sign-mac.js'], 'sign-mac');
