'use strict';
/**
 * lib/xlsx-secure.js — 导出会话 Excel 的密码加密 / 解密(ECMA-376 Agile Encryption)
 *
 * 产品要求:导出会话时必须单独设置一个密码,导出的 .xlsx 用该密码加密;
 * 导入这个文件时再输入同一密码。密码与 App 解锁密码无关,也不落盘。
 *
 * 加密用 officecrypto-tool(标准 OOXML 加密容器,Excel/WPS 打开时会要求输入密码),
 * 惰性 require:只有导出/导入加密文件时才解析该依赖,不拖慢启动。
 * 注意:直接 require('officecrypto-tool') 的 encrypt 是同步的,decrypt 返回 Promise。
 */

const MIN_PASSWORD_LEN = 8; // 与渲染层弹窗口径一致(8 位)
const MAX_PASSWORD_LEN = 255; // officecrypto 的硬上限(防止把超长字符串塞进 KDF,实际没人这么用)

let oc = null;
function lib() {
  if (!oc) oc = require('officecrypto-tool');
  return oc;
}

// 统一密码口径:字符串、去首尾空白? 不 trim —— 用户输入的密码原样参与加密,
// 但禁止空密码/纯空白(纯空白在 Excel 里也几乎不可见)
function normalizePassword(password) {
  const p = String(password == null ? '' : password);
  return p;
}

function assertPassword(password) {
  const p = normalizePassword(password);
  if (!p || !p.trim()) throw new Error('导出密码不能为空');
  if (p.length < MIN_PASSWORD_LEN) throw new Error(`导出密码至少 ${MIN_PASSWORD_LEN} 位`);
  if (p.length > MAX_PASSWORD_LEN) throw new Error('导出密码过长');
  return p;
}

// 是否是加密后的 xlsx(OLE/CFB 容器里的 EncryptedPackage;明文 xlsx 是 zip)
function isEncrypted(buf) {
  try {
    if (!buf || !buf.length) return false;
    return lib().isEncrypted(Buffer.from(buf));
  } catch {
    return false;
  }
}

// 明文 xlsx 字节 → 密码加密后的 xlsx 字节(同步)
function encryptXlsx(plain, password) {
  const p = assertPassword(password);
  const input = Buffer.from(plain || []);
  if (!input.length) throw new Error('导出的 Excel 内容为空');
  return Buffer.from(lib().encrypt(input, { password: p }));
}

// 加密 xlsx 字节 → 明文 xlsx 字节(密码错会抛错;异步,库内部用 Promise)
async function decryptXlsx(blob, password) {
  const p = normalizePassword(password);
  if (!p) throw new Error('请输入导出密码');
  const input = Buffer.from(blob || []);
  if (!input.length) throw new Error('文件为空');
  const out = await lib().decrypt(input, { password: p });
  return Buffer.from(out);
}

// 给 IPC 层用的错误文案:密码错/文件损坏统一成一句人话(不把底层英文抛给用户)
async function decryptXlsxSafe(blob, password) {
  try {
    return { ok: true, data: await decryptXlsx(blob, password) };
  } catch (err) {
    const msg = String((err && err.message) || '');
    if (/password|incorrect|密码/i.test(msg)) return { ok: false, error: '密码错误,请重新输入' };
    if (/not encrypted|未加密/i.test(msg)) return { ok: false, error: '该文件没有加密,不需要输入密码' };
    return { ok: false, error: '文件已损坏或不是有效的 Excel 文件' };
  }
}

module.exports = {
  MIN_PASSWORD_LEN, MAX_PASSWORD_LEN,
  isEncrypted, encryptXlsx, decryptXlsx, decryptXlsxSafe,
};
