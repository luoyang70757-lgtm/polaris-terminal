'use strict';
/**
 * recorder.js — 会话录制与回放的数据层
 *
 * 负责两件事:
 *  1) 录制:把终端"屏幕输出"和"敲过的命令"按时间戳写成 JSONL 文件
 *  2) 回放:把 JSONL 文件读回来,还原成带时间的播放事件列表
 *
 * JSONL 格式(每行一个 JSON 对象,一个事件):
 *   {"t":0,   "k":"o", "d":"<base64 原始字节>"}   ← 输出(kind=output),d 是 base64
 *   {"t":120, "k":"i", "d":"ls -la"}             ← 输入(kind=input),d 是 utf8 文本
 *   t  = 相对录制开始(第 0 毫秒)的时间戳
 *   k  = 事件类型:"o" 输出 / "i" 输入
 *   d  = 数据:输出存 base64 原始字节(保证 GBK 等非 utf8 编码也能原样还原),
 *            输入存可读文本
 *
 * 为什么输出存 base64 而不是直接存文本?
 *   终端数据是"字节流",utf8/gbk/gb2312 编码都可能是字节序列里的一个片段。
 *   存原始字节,回放时再按会话的 encoding 解码,就能 100% 还原当时的画面。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const iconv = require('iconv-lite');
const appLock = require('./app-lock'); // 复用 ~/.jms-terminal 数据目录

/** 录制文件存放目录:~/.jms-terminal/recordings/ */
function recordingsDir() {
  return path.join(appLock.lockDir(), 'recordings');
}

/** 生成一个录制文件名(时间戳+随机数,避免重名) */
function newRecordingName() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-'); // 2026-08-05T15-30-00-000Z
  const rand = Math.random().toString(36).slice(2, 8);        // 6 位随机串
  return `rec-${ts}-${rand}.jsonl`;
}

/** 追加一行"输出"事件到录制文件 */
function writeOutput(filePath, t, chunk) {
  // Buffer.toString('base64') 把任意字节编码成 ASCII 字符串,安全写进 JSON
  const line = JSON.stringify({ t, k: 'o', d: chunk.toString('base64') });
  fs.appendFileSync(filePath, line + '\n');
}

/** 追加一行"输入"事件到录制文件 */
function writeInput(filePath, t, text) {
  // JSON.stringify 会自动转义引号/换行,输入里的特殊字符不会破坏格式
  const line = JSON.stringify({ t, k: 'i', d: String(text) });
  fs.appendFileSync(filePath, line + '\n');
}

/**
 * 批量缓冲写入器:与 app-log 同口径,200ms 合并落盘一次(默认),
 * 避免每 16ms / 每次按键都同步打开/关闭文件(高吞吐输出与 Windows 杀软场景显著降 I/O)。
 * 收尾/退出前调用 flush() 即可把剩余行一次性同步写盘,保证顺序严格一致且不丢数据。
 */
function createWriter(filePath, opts) {
  const flushMs = (opts && opts.flushMs > 0) ? opts.flushMs : 200;
  let pending = [];
  let timer = null;
  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!pending.length) return;
    const text = pending.join('');
    pending = [];
    fs.appendFileSync(filePath, text);
  }
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try { flush(); } catch { /* 写盘失败不抛未捕获异常 */ }
    }, flushMs);
    if (timer.unref) timer.unref();
  }
  return {
    writeOutput(t, chunk) {
      pending.push(JSON.stringify({ t, k: 'o', d: chunk.toString('base64') }) + '\n');
      schedule();
    },
    writeInput(t, text) {
      pending.push(JSON.stringify({ t, k: 'i', d: String(text) }) + '\n');
      schedule();
    },
    flush,
  };
}

/**
 * 录制结束:把 .jsonl 压缩成 .jsonl.gz,返回 { size, file }。
 * 录制过程仍按 JSONL 追加(写入热路径不变),停止这一刻才压缩收档 —— 磁盘上的录制即压缩态。
 * 压缩失败(罕见)保留原 .jsonl 返回,回放端对无 .gz 后缀的文件照常解析,不阻塞收尾。
 */
function finishRecording(filePath) {
  try {
    // 录制文件是首次 appendFileSync 时才惰性创建的。连上即断/没有任何收发就停止录制时,
    // 文件根本不存在 → 旧版 catch 里再 statSync 又抛 ENOENT,异常冒到 main 的收尾 catch,
    // 用户这次录制(元数据)被静默丢弃。这里先补一个空文件,照常压成 .gz。
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, '');
    const gz = zlib.gzipSync(fs.readFileSync(filePath));
    const gzPath = `${filePath}.gz`;
    fs.writeFileSync(gzPath, gz);
    fs.rmSync(filePath);
    return { size: gz.length, file: gzPath };
  } catch {
    // 压缩失败(罕见):保留原 .jsonl 返回;连原文件都读不到时给 size 0,不再让收尾抛错。
    try { return { size: fs.statSync(filePath).size, file: filePath }; }
    catch { return { size: 0, file: filePath }; }
  }
}

/**
 * 读取并解析一个录制文件 → 播放事件数组
 * .jsonl.gz(新)透明解压;.jsonl(旧版)照常解析,向后兼容
 * @returns {Array<{t:number, kind:'o'|'i', data:Buffer|string}>}
 *   kind='o' 时 data 是 Buffer(原始字节,回放时按 encoding 解码)
 *   kind='i' 时 data 是字符串(输入文本)
 */
function parseRecording(filePath) {
  let raw = fs.readFileSync(filePath); // Buffer
  if (/\.gz$/.test(filePath)) raw = zlib.gunzipSync(raw);
  const text = raw.toString('utf8');
  const events = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue; // 跳过空行
    let evt;
    try { evt = JSON.parse(s); } catch { continue; } // 坏行直接跳过,不拖垮整体
    if (evt.k === 'o') {
      events.push({ t: evt.t, kind: 'o', data: Buffer.from(evt.d, 'base64') });
    } else if (evt.k === 'i') {
      events.push({ t: evt.t, kind: 'i', data: evt.d });
    }
  }
  return events;
}

/**
 * 把输出字节按会话编码解码成文本(给回放/渲染用)
 * @param {Buffer} buffer — 原始字节
 * @param {string} encoding — 'utf8' / 'gbk' / 'gb2312'
 */
function decodeOutput(buffer, encoding) {
  const enc = String(encoding || 'utf8').toLowerCase();
  if (enc === 'utf8' || enc === 'utf-8') return buffer.toString('utf8');
  // GBK / GB2312 用 iconv-lite 转成 utf8(直播时主进程也是这么做的)
  try { return iconv.decode(buffer, enc); } catch { return buffer.toString('utf8'); }
}

module.exports = {
  recordingsDir,
  newRecordingName,
  writeOutput,
  writeInput,
  createWriter,
  finishRecording,
  parseRecording,
  decodeOutput,
};
