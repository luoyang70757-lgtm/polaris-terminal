'use strict';
/**
 * crypto.js — 密码加密(safeStorage)
 * 用 Electron 的 safeStorage(内部走系统钥匙串/DPAPI)加密密码后存 SQLite。
 * 格式: enc:v1:<base64> —— 旧的明文密码(不带前缀)在启动时自动迁移成加密。
 */

const { safeStorage } = require('electron');
const MARKER = 'enc:v1:';

/** 加密:返回带前缀的密文;若系统加密不可用则退回明文(记录警告) */
function encrypt(text) {
  const value = String(text || '');
  if (!value) return value;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return MARKER + safeStorage.encryptString(value).toString('base64');
    }
  } catch (err) {
    console.warn('[crypto] 加密失败,退回明文:', err.message);
  }
  return value;
}

/** 解密并带上是否失败:返回 { ok, value }。
 *  ok=false 表示存的是 enc:v1: 密文但本机解不开(Windows 上常见于 safeStorage 主密钥
 *  Local State 丢失/被重建、DPAPI 绑定到别的 Windows 用户或从别的机器拷来的数据)。
 *  以前这里静默返回 '' → 界面上密码变空,编辑保存还会把原密文覆盖成空,彻底毁掉数据。 */
function decryptDetailed(stored) {
  if (typeof stored === 'string' && stored.startsWith(MARKER)) {
    try {
      return { ok: true, value: safeStorage.decryptString(Buffer.from(stored.slice(MARKER.length), 'base64')) };
    } catch (err) {
      try { console.warn('[crypto] 已保存密码解密失败(可能是本机 safeStorage 密钥变化/数据来自其他机器或用户):', (err && err.message) || err); } catch { /* ignore */ }
      return { ok: false, value: '' };
    }
  }
  return { ok: true, value: stored || '' };
}

/** 解密:只有带前缀的密文才解密,明文原样返回;解密失败返回 ''(详见 decryptDetailed) */
function decrypt(stored) {
  return decryptDetailed(stored).value;
}

/** 判断是否已加密(用于迁移) */
function isEncrypted(stored) {
  return typeof stored === 'string' && stored.startsWith(MARKER);
}

/** 当前环境能否解开这段密文(明文/空串视为可解;不解密时不打印日志) */
function isDecryptable(stored) {
  if (!isEncrypted(stored)) return true;
  try {
    safeStorage.decryptString(Buffer.from(stored.slice(MARKER.length), 'base64'));
    return true;
  } catch { return false; }
}

module.exports = { encrypt, decrypt, decryptDetailed, isEncrypted, isDecryptable };
