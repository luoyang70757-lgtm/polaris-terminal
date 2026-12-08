'use strict';
/**
 * verify-sessions-xlsx.js — 会话导入/导出「只保留 Excel(.xlsx)」回归(纯 Node)
 *
 * 背景:加密备份(.polaris)、CSV、Xshell/iTerm2、手动粘贴 的导入/导出全部删除,
 *      唯一格式 = xlsx;导出从「设密码加密」改为「写 Excel」。
 *
 * 覆盖:
 *   ① lib/sessions-xlsx.js 生成的工作簿:表头/列顺序/数字端口/默认分组/第二张说明表;
 *   ② 往返可用:写成 .xlsx → 用 xlsx 读回 → 值原样(含逗号/引号/换行/中文/emoji);
 *   ③ 渲染层:导入窗只剩 xlsx 入口,选非 .xlsx 文件会拒绝(源码守卫);
 *   ④ 主进程:导出 handler 走 sessions-xlsx + 惰性 require xlsx,不再有密码/CSV/backup 导入;
 *   ⑤ preload/HTML:已删除的通道与控件一个不剩。
 *
 * 运行:node verify-sessions-xlsx.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { HEADERS, sessionToRow, buildWorkbook, writeSessionsXlsx } = require('./lib/sessions-xlsx');

let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const eq = (a, b, n) => { if (JSON.stringify(a) === JSON.stringify(b)) ok(n); else bad(n, `期望 ${JSON.stringify(b)} 实得 ${JSON.stringify(a)}`); };

console.log('\n=== 会话导入/导出 = Excel(.xlsx) 唯一格式 ===\n');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-xlsx-export-'));

// ① 工作簿结构
try {
  const rows = [
    { name: 'web01', host: '192.0.2.10', port: 22, username: 'root', password: 'p@ss', group: '生产' },
    { name: 'db, "主"', host: '2001:db8::1', port: '2222', username: 'dba', password: 'line1\nline2', group: '' },
  ];
  const wb = buildWorkbook(XLSX, rows);
  eq(wb.SheetNames, ['会话列表', '说明'], '① 两张表:会话列表(第一张)+ 说明');
  const ws = wb.Sheets['会话列表'];
  eq(ws['!ref'].startsWith('A1:F'), true, '① 数据区 6 列(A:F)');
  eq(XLSX.utils.sheet_to_json(ws, { header: 1, raw: true })[0], HEADERS, '① 首行表头 = 名称,主机,端口,用户名,密码,分组');
  eq(sessionToRow(rows[0]), ['web01', '192.0.2.10', 22, 'root', 'p@ss', '生产'], '① 行映射(端口为数字)');
  eq(sessionToRow(rows[1])[2], 2222, '① 端口字符串 → 数字');
  eq(sessionToRow({ host: 'h' })[5], '默认分组', '① 分组缺省 = 默认分组');
  eq(sessionToRow({ host: 'h' })[0], '', '① 名称留空保持空(导入端回落主机地址)');
} catch (e) { bad('① 工作簿结构', e.message); }

// ② 写盘 → 读回(往返)
try {
  const rows = [
    { name: '带,逗号', host: '192.0.2.20', port: 22, username: 'u1', password: 'a"b,c\nd', group: '测试' },
    { name: 'emoji 🚀', host: 'real-host.example', port: 2022, username: '部署', password: '中文密码', group: '生产' },
  ];
  const file = path.join(DIR, 'export.xlsx');
  writeSessionsXlsx(XLSX, rows, file);
  eq(fs.existsSync(file), true, '② 生成 .xlsx 文件');
  eq(fs.statSync(file).size > 1000, true, '② 文件非空(真 zip 容器)');
  const back = XLSX.readFile(file);
  eq(back.SheetNames[0], '会话列表', '② 第一张表仍是导入格式');
  const aoa = XLSX.utils.sheet_to_json(back.Sheets['会话列表'], { header: 1, raw: true, defval: '' });
  eq(aoa[0], HEADERS, '② 读回表头一致');
  eq(aoa[1], ['带,逗号', '192.0.2.20', 22, 'u1', 'a"b,c\nd', '测试'], '② 逗号/引号/换行原样往返');
  eq(aoa[2], ['emoji 🚀', 'real-host.example', 2022, '部署', '中文密码', '生产'], '② 中文/emoji/端口往返');
  const note = XLSX.utils.sheet_to_json(back.Sheets['说明'], { header: 1, raw: true }).flat().join('\n');
  eq(/明文/.test(note), true, '② 说明表提示密码为明文');
  // 导入端逻辑:sheet_to_json 默认按表头取第一张表 → 列名对得上
  const objs = XLSX.utils.sheet_to_json(back.Sheets[back.SheetNames[0]]);
  eq(Object.keys(objs[0]), HEADERS, '② 导入端(按表头)拿到的字段名与模板一致');
} catch (e) { bad('② 往返', e.message); }

// ③ 渲染层源码守卫(导入窗只留 xlsx)
try {
  const r = fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8');
  eq(/if \(!\/\\\.xlsx\$\/i\.test\(file\.name\)\)/.test(r), true, '③ importFromExcel 拒绝非 .xlsx 文件');
  eq(/els\.importFile\.addEventListener\('change', importFromExcel\)/.test(r), true, '③ 文件选择仍接线');
  eq(/parseHostLines|promptFilePwd|confirmFilePwd|importBackupSelected|importExternalSelected/.test(r), false, '③ 粘贴解析/密码弹窗/备份/外部导入函数已删');
  eq(/typeof window\.api\.exportSessions|window\.api\.exportSessions\(data\)/.test(r), true, '③ 导出仍调 exportSessions(只传 data)');
  eq(/window\.api\.exportSessions\(data\)/.test(r), true, '③ 导出调用不带密码参数');
  // 空态卡片 / 命令面板仍给 ~/.ssh/config 独立入口(不属于导入窗)
  eq(/mk\('🔑 导入 ~\/\.ssh\/config'/.test(r), true, '③ 空态卡片保留 ~/.ssh/config 独立入口');
  eq(/name: '导入 SSH 配置'/.test(r), true, '③ 命令面板保留 ~/.ssh/config 独立入口');
} catch (e) { bad('③ 渲染层守卫', e.message); }

// ④ 主进程导出 handler
try {
  const ipc = fs.readFileSync(path.join(__dirname, 'lib/session-ipc.js'), 'utf8');
  eq(/require\('\.\/sessions-xlsx'\)/.test(ipc), true, '④ 导出走 lib/sessions-xlsx');
  eq(/const XLSX = require\('xlsx'\);/.test(ipc), true, '④ xlsx 惰性加载(handler 内 require)');
  eq(/filters: \[\{ name: 'Excel 文件', extensions: \['xlsx'\] \}\]/.test(ipc), true, '④ 保存对话框只允许 .xlsx');
  eq(/sessions:importBackup|sessions:importExternal|parseCsv|parseIniText|encryptBytes|decryptBytes/.test(ipc), false, '④ 备份/外部导入/CSV 相关实现已删');
  eq(/sessions:importSshConfig/.test(ipc), true, '④ ~/.ssh/config 一键导入保留');
} catch (e) { bad('④ 主进程导出', e.message); }

// ⑤ preload / HTML / 菜单
try {
  const pre = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  eq(/importBackup|importExternal|getPathForFile/.test(pre), false, '⑤ preload 不再暴露已删通道');
  eq(/exportSessions: \(rows\)/.test(pre), true, '⑤ exportSessions 签名只剩 rows');
  const html = fs.readFileSync(path.join(__dirname, 'src/index.html'), 'utf8');
  eq(/import-backup|import-external|import-sshconfig|import-text|file-pwd-modal/.test(html), false, '⑤ HTML 无已删控件/密码弹窗');
  eq(/id="import-file" accept="\.xlsx"/.test(html), true, '⑤ 导入文件选择框只接受 .xlsx');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  eq(/导入主机\(Excel\)…/.test(main), true, '⑤ 原生菜单标注 Excel 导入');
  eq(/导出会话\(Excel\)…/.test(main), true, '⑤ 原生菜单标注 Excel 导出');
} catch (e) { bad('⑤ preload/HTML/菜单', e.message); }

try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响断言 */ }

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
