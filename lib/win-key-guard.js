'use strict';
/**
 * lib/win-key-guard.js — Windows safeStorage(OSCrypt)主密钥文件 Local State 的修复与备份
 *
 * 背景(为什么 Windows 发布版会「读取不到原来保存的密码」):
 *   - macOS 的 safeStorage 用系统钥匙串;Windows 不用钥匙串,而是生成一把随机 AES-256-GCM
 *     主密钥,用当前 Windows 用户的 DPAPI 加密后写进 <userData>\Local State 的
 *     os_crypt.encrypted_key 里,再用这把 AES 密钥去加密每个密码(密文前缀 v10)。
 *   - Electron/Chromium 的 Local State 走 JsonPrefStore,落盘有 ~10s 延迟(只有干净退出才强制
 *     提交)。若用户启动后 10s 内保存了密码、随后崩溃/强杀/断电,Local State 里还没有这把密钥;
 *     下次启动 Chromium 的 OSCrypt::Init 发现没有键(或 DPAPI 解不开旧键)会直接生成一把新键并
 *     覆盖 → 之前所有 enc:v1: 密文(会话密码 / su 密码 / 堡垒机密码 / su-passwords.json)永久解不开。
 *   - 另外:把 .Polaris 数据目录拷到另一台 Windows 电脑/另一个 Windows 用户/从 macOS 拷来,
 *     DPAPI 也解不开(密钥绑定 Windows 用户 + 机器),表现为「会话还在、密码全是空的」。
 *
 * 本模块做两件事(纯 Node,可注入 platform / 目录便于单测):
 *   1. restoreKeyFromBackup:在 main.js 顶层、Chromium 读取 Local State 之前调用。
 *      若 Local State 缺少 os_crypt.encrypted_key 但同目录留有备份 → 把备份中的密钥写回。
 *   2. warmupAndBackupKey:app ready 后主动触发一次 safeStorage 初始化并轮询 Local State,
 *      等 encrypted_key 真正落盘后备份到 os-crypt-key.bak.json(只存 DPAPI 加密后的密文,
 *      不降低安全性;DPAPI 仍绑定当前 Windows 用户)。
 */
const fs = require('fs');
const path = require('path');
const { atomicWriteFileSync } = require('./fs-util');

const LOCAL_STATE_NAME = 'Local State';
const BACKUP_NAME = 'os-crypt-key.bak.json';
const KEY_PREF = 'os_crypt.encrypted_key';

function localStateFile(userDataDir) {
  return path.join(userDataDir, LOCAL_STATE_NAME);
}
function backupFile(userDataDir) {
  return path.join(userDataDir, BACKUP_NAME);
}

function readJson(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : null;
  } catch { return null; }
}

/** 从 Local State 结构里取 os_crypt.encrypted_key(空串=没有) */
function encryptedKeyFrom(obj) {
  const oc = obj && obj.os_crypt;
  return (oc && typeof oc === 'object' && typeof oc.encrypted_key === 'string') ? oc.encrypted_key : '';
}

/**
 * 启动最早时调用(Chromium 读 Local State 之前):
 * Local State 缺少 encrypted_key 时,用备份恢复。
 * @returns {{action:'skip'|'no-backup'|'ok'|'restored'|'conflict'|'error', error?:string}}
 */
function restoreKeyFromBackup(userDataDir, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') return { action: 'skip' };
  try {
    const bak = readJson(backupFile(userDataDir));
    const bk = encryptedKeyFrom(bak);
    if (!bk) return { action: 'no-backup' };
    const lsFile = localStateFile(userDataDir);
    const cur = readJson(lsFile) || {};
    const ck = encryptedKeyFrom(cur);
    if (ck === bk) return { action: 'ok' };
    // 已有一把不同的密钥:不自动覆盖(无法判断哪把能解开现有密文),留给用户/日志排查
    if (ck && ck !== bk) return { action: 'conflict' };
    const next = { ...cur, os_crypt: { ...(cur.os_crypt && typeof cur.os_crypt === 'object' ? cur.os_crypt : {}), encrypted_key: bk } };
    atomicWriteFileSync(lsFile, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    return { action: 'restored' };
  } catch (err) {
    return { action: 'error', error: (err && err.message) || String(err) };
  }
}

/**
 * 把当前 Local State 里的 encrypted_key 备份下来(已有不同备份则保留旧备份不覆盖)。
 * @returns {'skip'|'no-key'|'same'|'backed'|'keep-old'|'error'}
 */
function backupKeyFromLocalState(userDataDir, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') return 'skip';
  try {
    const ck = encryptedKeyFrom(readJson(localStateFile(userDataDir)));
    if (!ck) return 'no-key';
    const bk = encryptedKeyFrom(readJson(backupFile(userDataDir)));
    if (bk === ck) return 'same';
    if (bk && bk !== ck) return 'keep-old'; // 旧备份可能是原有数据的唯一密钥,别覆盖
    atomicWriteFileSync(backupFile(userDataDir), JSON.stringify({ os_crypt: { encrypted_key: ck }, savedAt: new Date().toISOString() }), { encoding: 'utf8', mode: 0o600 });
    return 'backed';
  } catch { return 'error'; }
}

/** 轮询等待 Local State 出现 encrypted_key 后备份(Chromium 的 Local State 落盘有 ~10s 延迟) */
async function waitAndBackupKey(userDataDir, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') return { action: 'skip' };
  const timeoutMs = opts.timeoutMs == null ? 15000 : opts.timeoutMs;
  const intervalMs = opts.intervalMs == null ? 400 : opts.intervalMs;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const t0 = Date.now();
  for (;;) {
    const r = backupKeyFromLocalState(userDataDir, { platform });
    if (r === 'backed' || r === 'same' || r === 'keep-old') return { action: r };
    if (Date.now() - t0 >= timeoutMs) return { action: 'timeout' };
    await sleep(intervalMs);
  }
}

/**
 * app ready 后调用:触发 safeStorage 密钥初始化(若尚未初始化),等密钥落盘并备份。
 * 触发方式:调用一次 safeStorage.encryptString(probe);若密钥已存在则无副作用。
 */
async function warmupAndBackupKey(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') return { action: 'skip' };
  const userDataDir = opts.userDataDir;
  if (!userDataDir) return { action: 'error', error: '缺少 userDataDir' };
  // 已经有备份且 Local State 里密钥也在 → 直接确认
  const curKey = encryptedKeyFrom(readJson(localStateFile(userDataDir)));
  const bakKey = encryptedKeyFrom(readJson(backupFile(userDataDir)));
  if (curKey && bakKey === curKey) return { action: 'same' };
  try {
    const ss = opts.safeStorage;
    if (ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable() && typeof ss.encryptString === 'function') {
      ss.encryptString('polaris-key-warmup');
    }
  } catch { /* 加密探针失败不影响后续轮询 */ }
  return waitAndBackupKey(userDataDir, { platform, timeoutMs: opts.timeoutMs, intervalMs: opts.intervalMs, sleep: opts.sleep });
}

module.exports = {
  LOCAL_STATE_NAME, BACKUP_NAME, KEY_PREF,
  localStateFile, backupFile, encryptedKeyFrom,
  restoreKeyFromBackup, backupKeyFromLocalState, waitAndBackupKey, warmupAndBackupKey,
};
