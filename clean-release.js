'use strict';
// clean-release.js — 编译新版本前删除旧 release 目录(约定:只保留一个 release 目录)
// 同时清理历史遗留的 release-* 目录(如 release-win2 / release-125):这些通常是
// 早期用 --config.directories.output 手动指定输出目录留下的,不清理会一直占磁盘。
// rmSync(force) 删不掉的文件(被占用)静默保留,此时 electron-builder 会因文件被占用
// 而报错,提示先关掉正在运行的 Polaris/退出会话。
const fs = require('fs');

const targets = [];
try {
  for (const ent of fs.readdirSync('.', { withFileTypes: true })) {
    if (ent.isDirectory() && /^release(?:$|-)/.test(ent.name)) targets.push(ent.name);
  }
} catch (e) {
  console.log('[clean] 读取目录失败:', e.message);
}

if (!targets.length) {
  console.log('[clean] 没有需要清理的 release 目录');
} else {
  for (const name of targets.sort()) {
    try {
      fs.rmSync(name, { recursive: true, force: true });
      console.log(`[clean] 已清理 ${name}`);
    } catch (e) {
      console.log(`[clean] 清理 ${name} 失败:`, e.message);
    }
  }
}
