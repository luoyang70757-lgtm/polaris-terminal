'use strict';
/**
 * lib/sessions-xlsx.js — 会话导入/导出的 Excel(.xlsx) 读写
 *
 * 导入/导出只保留 xlsx 一种格式(加密 .polaris 备份 / CSV / Xshell / iTerm2 / 粘贴文本已删除)。
 * 纯函数:XLSX 由调用方惰性 require 后传入,便于纯 Node 测试直接断言工作簿内容。
 * 列顺序必须与「下载导入模板」(lib/session-groups.js template:save)一致:
 *   名称,主机,端口,用户名,密码,分组
 */
const HEADERS = ['名称', '主机', '端口', '用户名', '密码', '分组'];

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
  ];
}

function buildWorkbook(XLSX, rows) {
  const ws = XLSX.utils.aoa_to_sheet([HEADERS, ...(rows || []).map(sessionToRow)]);
  ws['!cols'] = [{ wch: 16 }, { wch: 20 }, { wch: 8 }, { wch: 14 }, { wch: 16 }, { wch: 12 }];
  const note = XLSX.utils.aoa_to_sheet([
    ['说明'],
    ['1. 第一张表「会话列表」就是导入格式:首行表头不要改,每行一台主机。'],
    ['2. 列顺序:名称,主机,端口,用户名,密码,分组;名称留空时用主机地址,端口默认 22,分组默认「默认分组」。'],
    ['3. 本文件由 Polaris「导出会话」生成,密码列是明文,请妥善保管,不要外发。'],
    ['4. 重新导入:文件 → 导入主机… → 从 Excel 文件导入(.xlsx)。'],
    ['5. 一个连接保存的「其他账号」与 root 密码不会导出;本表只导出默认账号,导入后可在会话设置里再补。'],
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

module.exports = { HEADERS, sessionToRow, buildWorkbook, writeSessionsXlsx };
