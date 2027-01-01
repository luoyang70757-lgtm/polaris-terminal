'use strict';
/**
 * data-retention.js — 生产环境本地数据治理（日志/录制自动清理 + 每日加密快照备份）
 *
 * 1) pruneDirByRetention(dir, opts):
 *    - 只清理目录顶层普通文件（跳过子目录）
 *    - 先删超过 maxAgeDays 的文件；若总容量仍超 maxTotalBytes，再按 mtime 从旧到新删至达标
 *
 * 2) backupCriticalFiles(lockDir, opts):
 *    - 每天最多在 <lockDir>/backups/YYYY-MM-DD/ 生成一份关键加密文件快照
 *    - 只备份密文/哈希文件（data.bin、app.lock、bastion-servers.json、jms-servers.json、su-passwords.json）
 *    - 只保留最近 maxBackups（默认 7）个日期目录
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_BACKUP_FILES = [
  'data.bin',
  'app.lock',
  'bastion-servers.json',
  'jms-servers.json',
  'su-passwords.json',
];

const DAY_MS = 24 * 60 * 60 * 1000;

function formatDateKey(nowMs) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function pruneDirByRetention(dir, opts) {
  const o = opts || {};
  const nowMs = Number.isFinite(o.nowMs) ? o.nowMs : Date.now();
  const maxAgeDays = (Number.isFinite(o.maxAgeDays) && o.maxAgeDays > 0) ? o.maxAgeDays : 30;
  const maxTotalBytes = (Number.isFinite(o.maxTotalBytes) && o.maxTotalBytes >= 0) ? o.maxTotalBytes : 500 * 1024 * 1024;
  const cutoffMs = nowMs - maxAgeDays * DAY_MS;

  const result = { deleted: 0, freedBytes: 0, remainingBytes: 0 };
  if (!dir || !fs.existsSync(dir)) return result;

  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return result; }

  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const full = path.join(dir, ent.name);
    try {
      const st = fs.statSync(full);
      files.push({ full, size: st.size, mtimeMs: st.mtimeMs });
    } catch { /* ignore */ }
  }

  // 按时间从旧到新排序
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);

  const kept = [];
  for (const f of files) {
    if (f.mtimeMs < cutoffMs) {
      try {
        fs.rmSync(f.full, { force: true });
        result.deleted += 1;
        result.freedBytes += f.size;
      } catch {
        kept.push(f);
      }
    } else {
      kept.push(f);
    }
  }

  let total = kept.reduce((acc, f) => acc + f.size, 0);
  let idx = 0;
  while (total > maxTotalBytes && idx < kept.length) {
    const f = kept[idx++];
    try {
      fs.rmSync(f.full, { force: true });
      result.deleted += 1;
      result.freedBytes += f.size;
      total -= f.size;
    } catch { /* 删不掉的跳过，避免死循环 */ }
  }

  result.remainingBytes = Math.max(0, total);
  return result;
}

function backupCriticalFiles(lockDir, opts) {
  const o = opts || {};
  const nowMs = Number.isFinite(o.nowMs) ? o.nowMs : Date.now();
  const maxBackups = (Number.isFinite(o.maxBackups) && o.maxBackups > 0) ? Math.floor(o.maxBackups) : 7;
  const targets = Array.isArray(o.files) ? o.files : DEFAULT_BACKUP_FILES;
  const dateKey = formatDateKey(nowMs);
  const backupsRoot = path.join(lockDir, 'backups');
  const destDir = path.join(backupsRoot, dateKey);

  const result = { backedUp: false, dateKey, files: [], removedDirs: [] };
  if (!lockDir || !fs.existsSync(lockDir)) return result;

  // 当天已备份过则跳过
  if (!fs.existsSync(destDir)) {
    const existing = targets.filter((name) => {
      const src = path.join(lockDir, name);
      try { return fs.statSync(src).isFile(); } catch { return false; }
    });
    if (existing.length > 0) {
      fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
      for (const name of existing) {
        const src = path.join(lockDir, name);
        const dst = path.join(destDir, name);
        try {
          fs.copyFileSync(src, dst);
          try { fs.chmodSync(dst, 0o600); } catch { /* Windows 忽略 */ }
          result.files.push(name);
        } catch { /* 单文件失败不影响其余备份 */ }
      }
      result.backedUp = result.files.length > 0;
    }
  }

  // 只保留最近 maxBackups 个 YYYY-MM-DD 备份目录
  if (fs.existsSync(backupsRoot)) {
    try {
      const dirs = fs.readdirSync(backupsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
        .map((d) => d.name)
        .sort();
      while (dirs.length > maxBackups) {
        const oldName = dirs.shift();
        const oldPath = path.join(backupsRoot, oldName);
        try {
          fs.rmSync(oldPath, { recursive: true, force: true });
          result.removedDirs.push(oldName);
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  return result;
}

module.exports = {
  DEFAULT_BACKUP_FILES,
  pruneDirByRetention,
  backupCriticalFiles,
};
