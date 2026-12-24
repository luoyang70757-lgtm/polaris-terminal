'use strict';
/**
 * lib/sessions-xlsx.js — 会话导入/导出的 Excel(.xlsx) 读写
 *
 * 导入/导出只保留 xlsx 一种格式(根据用户要求,导出的 xlsx 会用单独设置的密码加密,
 * 加密/解密见 lib/xlsx-secure.js;明文 xlsx 仍可作为导入模板/手工整理的文件导入)。
 * 纯函数:XLSX 由调用方惰性 require 后传入,便于纯 Node 测试直接断言工作簿内容。
 * 列顺序必须与「下载导入模板」(lib/session-groups.js template:save)一致:
 *   名称,主机,端口,用户名,密码,分组,root密码
 *   (第 7 列 root密码 = 会话级 su_password,切换 root/su - root 时自动使用;旧 6 列文件仍兼容)
 */
const HEADERS = ['名称', '主机', '端口', '用户名', '密码', '分组', 'root密码'];
const MAX_BASE_NAME_CHARS = 120;

// 分组名 → 文件名(去掉 Windows 不允许的字符/结尾点空格,避开设备名,限长,保留中文/emoji)
function safeFileBaseName(name) {
  let s = String(name == null ? '' : name).trim().replace(/\.xlsx$/i, '').trim();
  if (!s) return '';
  s = s.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/_{2,}/g, '_');
  s = s.replace(/^[. ]+|[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = '_' + s;
  s = Array.from(s).slice(0, MAX_BASE_NAME_CHARS).join('').replace(/[. ]+$/g, '');
  return s;
}

// 保存对话框默认文件名:有分组名就用分组名,否则回落带时间戳的通用名
function exportFileName(defaultName, now) {
  const base = safeFileBaseName(defaultName);
  if (base) return base + '.xlsx';
  const stamp = (now instanceof Date ? now : new Date()).toISOString().slice(0, 19).replace(/[:T]/g, '_');
  return `Polaris加密会话_${stamp}.xlsx`;
}

// 会话对象 → 一行单元格;端口写数字(Excel 里可排序/求和),其余保持字符串
function sessionToRow(s) {
  const o = s || {};
  return [
    String(o.name ?? ''),
    String(o.host ?? ''),
    Number.parseInt(o.port, 10) || 22,
    String(o.username ?? ''),
    String(o.password ?? ''),
    String(o.group || '默认分组'),
    String(o.suPassword ?? o.su_password ?? ''),
  ];
}

function buildWorkbook(XLSX, rows) {
  const ws = XLSX.utils.aoa_to_sheet([HEADERS, ...(rows || []).map(sessionToRow)]);
  ws['!cols'] = [{ wch: 16 }, { wch: 20 }, { wch: 8 }, { wch: 14 }, { wch: 16 }, { wch: 12 }, { wch: 16 }];
  const note = XLSX.utils.aoa_to_sheet([
    ['说明'],
    ['1. 第一张表「会话列表」就是导入格式:首行表头不要改,每行一台主机。'],
    ['2. 列顺序:名称,主机,端口,用户名,密码,分组,root密码;名称留空时用主机地址,端口默认 22,分组默认「默认分组」,root密码可留空。'],
    ['3. 本文件已用导出密码加密:在 Excel/WPS 打开、或重新导入 Polaris 时,都需要输入这个密码。'],
    ['4. 重新导入:文件 → 导入主机… → 从 Excel 文件导入(.xlsx),按提示输入导出密码。'],
    ['5. 第 7 列 root密码 = 切换 root(su - root) 时自动使用的密码;本表只导出默认账号,一个连接保存的「其他账号」不会导出。'],
  ]);
  note['!cols'] = [{ wch: 96 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '会话列表'); // 必须第一张(导入端只读第一个 sheet)
  XLSX.utils.book_append_sheet(wb, note, '说明');
  return wb;
}

function writeSessionsXlsx(XLSX, rows, filePath) {
  XLSX.writeFile(buildWorkbook(XLSX, rows), filePath);
}

// 生成明文 xlsx 字节:导出时先写内存,再交给 lib/xlsx-secure 用导出密码加密(不落明文临时文件)
function buildXlsxBuffer(XLSX, rows) {
  return Buffer.from(XLSX.write(buildWorkbook(XLSX, rows), { type: 'buffer', bookType: 'xlsx' }));
}

module.exports = { HEADERS, sessionToRow, buildWorkbook, buildXlsxBuffer, writeSessionsXlsx, safeFileBaseName, exportFileName };
