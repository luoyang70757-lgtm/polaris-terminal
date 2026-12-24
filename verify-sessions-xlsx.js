'use strict';
/**
 * verify-sessions-xlsx.js — 会话导入/导出「Excel(.xlsx) + 导出密码加密」回归(纯 Node)
 *
 * 背景:导入/导出只保留 xlsx;用户要求导出时单独设置密码,导出的文档必须用该密码加密,
 *      导入这个文件时再输入同一密码。加密用 lib/xlsx-secure.js(officecrypto-tool,
 *      ECMA-376 Agile Encryption),加密后仍是标准 .xlsx,Excel/WPS 打开会要密码。
 *
 * 覆盖:
 *   ① lib/sessions-xlsx.js 生成的工作簿:表头/列顺序/数字端口/默认分组/说明表;
 *   ② 往返可用:写成 .xlsx → 用 xlsx 读回 → 值原样(含逗号/引号/换行/中文/emoji);
 *   ③ lib/xlsx-secure.js:密码校验、加密容器魔数、正确密码往返、错误密码拒绝、
 *      加密文件里不含明文主机/密码、明文 xlsx 判定为「未加密」;
 *   ④ 渲染层:导出前弹密码框(至少 8 位/两次一致)、导入加密文件弹输密码框、
 *      密码错不关弹窗、非 .xlsx 拒绝(源码守卫);
 *   ⑤ 主进程:export/openXlsx 两个 handler 都走 xlsx-secure、惰性 require、不写明文;
 *   ⑥ preload/HTML:通道签名带 password、密码弹窗控件齐全。
 *
 * 运行:node verify-sessions-xlsx.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { HEADERS, sessionToRow, buildWorkbook, buildXlsxBuffer, writeSessionsXlsx, safeFileBaseName, exportFileName } = require('./lib/sessions-xlsx');
const secure = require('./lib/xlsx-secure');

let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const eq = (a, b, n) => { if (JSON.stringify(a) === JSON.stringify(b)) ok(n); else bad(n, `期望 ${JSON.stringify(b)} 实得 ${JSON.stringify(a)}`); };

console.log('\n=== 会话导入/导出 = Excel(.xlsx) + 导出密码加密 ===\n');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-xlsx-export-'));

async function main() {
const PASS = 'ExportPass#2026';

// ① 工作簿结构
try {
  const rows = [
    { name: 'web01', host: '192.0.2.10', port: 22, username: 'root', password: 'p@ss', group: '生产', suPassword: 'rootpw' },
    { name: 'db, "主"', host: '2001:db8::1', port: '2222', username: 'dba', password: 'line1\nline2', group: '', su_password: 'su pw' },
  ];
  const wb = buildWorkbook(XLSX, rows);
  eq(wb.SheetNames, ['会话列表', '说明'], '① 两张表:会话列表(第一张)+ 说明');
  const ws = wb.Sheets['会话列表'];
  eq(ws['!ref'].startsWith('A1:G'), true, '① 数据区 7 列(A:G,第7列 root密码)');
  eq(XLSX.utils.sheet_to_json(ws, { header: 1, raw: true })[0], HEADERS, '① 首行表头 = 名称,主机,端口,用户名,密码,分组,root密码');
  eq(sessionToRow(rows[0]), ['web01', '192.0.2.10', 22, 'root', 'p@ss', '生产', 'rootpw'], '① 行映射(端口为数字,含 root 密码)');
  eq(sessionToRow(rows[1])[2], 2222, '① 端口字符串 → 数字');
  eq(sessionToRow(rows[1])[6], 'su pw', '① su_password 别名也可映射到第7列');
  eq(sessionToRow({ host: 'h' })[5], '默认分组', '① 分组缺省 = 默认分组');
  eq(sessionToRow({ host: 'h' })[6], '', '① root 密码缺省为空串');
  eq(sessionToRow({ host: 'h' })[0], '', '① 名称留空保持空(导入端回落主机地址)');
} catch (e) { bad('① 工作簿结构', e.message); }

// ② 明文 xlsx 写盘 → 读回(导入模板/手工整理的文件仍按明文处理)
try {
  const rows = [
    { name: '带,逗号', host: '192.0.2.20', port: 22, username: 'u1', password: 'a"b,c\nd', group: '测试', suPassword: 'root"pw,c' },
    { name: 'emoji 🚀', host: 'real-host.example', port: 2022, username: '部署', password: '中文密码', group: '生产', suPassword: '中文root密码' },
  ];
  const file = path.join(DIR, 'export.xlsx');
  writeSessionsXlsx(XLSX, rows, file);
  eq(fs.existsSync(file), true, '② 生成 .xlsx 文件');
  eq(fs.statSync(file).size > 1000, true, '② 文件非空(真 zip 容器)');
  const back = XLSX.readFile(file);
  eq(back.SheetNames[0], '会话列表', '② 第一张表仍是导入格式');
  const aoa = XLSX.utils.sheet_to_json(back.Sheets['会话列表'], { header: 1, raw: true, defval: '' });
  eq(aoa[0], HEADERS, '② 读回表头一致');
  eq(aoa[1], ['带,逗号', '192.0.2.20', 22, 'u1', 'a"b,c\nd', '测试', 'root"pw,c'], '② 逗号/引号/换行原样往返(含 root 密码)');
  eq(aoa[2], ['emoji 🚀', 'real-host.example', 2022, '部署', '中文密码', '生产', '中文root密码'], '② 中文/emoji/端口/中文 root 密码往返');
  const note = XLSX.utils.sheet_to_json(back.Sheets['说明'], { header: 1, raw: true }).flat().join('\n');
  eq(/已用导出密码加密/.test(note), true, '② 说明表写明导出文件已用密码加密');
  eq(/在 Excel\/WPS 打开、或重新导入 Polaris 时/.test(note), true, '② 说明表写清打开/导入都要密码');
  eq(/第 7 列 root密码/.test(note), true, '② 说明表说明第 7 列 root密码的用途');
  const objs = XLSX.utils.sheet_to_json(back.Sheets[back.SheetNames[0]]);
  eq(Object.keys(objs[0]), HEADERS, '② 导入端(按表头)拿到的字段名与模板一致');
  eq(secure.isEncrypted(fs.readFileSync(file)), false, '② 明文 xlsx 被判定为「未加密」(导入时不弹密码框)');
} catch (e) { bad('② 明文往返', e.message); }

// ②b 单个分组导出:默认文件名 = 分组名(非法字符清洗,空名回落带时间戳的通用名)
try {
  eq(exportFileName('生产组'), '生产组.xlsx', '②b 分组名 → 文件名(自动补 .xlsx)');
  eq(exportFileName('开发/测试:组*1'), '开发_测试_组_1.xlsx', '②b Windows 非法字符替换为 _');
  eq(exportFileName(' 报表.xlsx '), '报表.xlsx', '②b 分组名自带 .xlsx 不重复拼接');
  eq(exportFileName('con'), '_con.xlsx', '②b Windows 设备名加前缀,避免保存失败');
  eq(exportFileName('...'), exportFileName(''), '②b 分组名清洗后为空 → 回落通用名');
  eq(exportFileName('', new Date(Date.UTC(2026, 11, 8, 11, 22, 33))), 'Polaris加密会话_2026-12-08_11_22_33.xlsx', '②b 无分组名保留时间戳默认名');
  eq(safeFileBaseName('  '), '', '②b 空白分组名 → 空');
  eq(Array.from(safeFileBaseName('组'.repeat(200))).length, 120, '②b 文件名限长 120 字符');
} catch (e) { bad('②b 导出文件名', e.message); }

// ③ 密码加密 / 解密(ECMA-376 Agile)
try {
  const rows = [
    { name: 'secret-host', host: '192.0.2.30', port: 22, username: 'root', password: 'PlainSecret123', group: '生产', suPassword: 'RootSecret456' },
  ];
  const plain = buildXlsxBuffer(XLSX, rows);
  eq(plain.slice(0, 2).toString(), 'PK', '③ 加密前是标准 xlsx(zip 容器)');
  eq(secure.isEncrypted(plain), false, '③ 加密前 isEncrypted=false');

  const enc = secure.encryptXlsx(plain, PASS);
  eq(Buffer.isBuffer(enc), true, '③ encryptXlsx 返回 Buffer');
  eq(enc.slice(0, 4).toString('hex'), 'd0cf11e0', '③ 加密后是 OLE/CFB 容器(Office 加密文件魔数)');
  eq(secure.isEncrypted(enc), true, '③ 加密后 isEncrypted=true');
  eq(enc.indexOf('192.0.2.30') === -1, true, '③ 加密后文件里搜不到明文主机');
  eq(enc.indexOf('PlainSecret123') === -1, true, '③ 加密后文件里搜不到明文密码');
  eq(enc.indexOf('RootSecret456') === -1, true, '③ 加密后文件里搜不到明文 root 密码');
  eq(enc.indexOf('secret-host') === -1, true, '③ 加密后文件里搜不到明文会话名');

  const back = await secure.decryptXlsx(enc, PASS);
  eq(Buffer.compare(back, plain), 0, '③ 正确密码解密后字节与原文完全一致');
  const wb = XLSX.read(back, { type: 'buffer' });
  eq(wb.SheetNames, ['会话列表', '说明'], '③ 解密后的字节仍是可解析的完整工作簿');
  eq(XLSX.utils.sheet_to_json(wb.Sheets['会话列表'], { header: 1 })[1][1], '192.0.2.30', '③ 解密后主机列原样');

  const wrong = await secure.decryptXlsxSafe(enc, 'WrongPass#2026');
  eq(wrong.ok, false, '③ 错误密码被拒绝');
  eq(wrong.error, '密码错误,请重新输入', '③ 错误密码给人话提示');
  const empty = await secure.decryptXlsxSafe(enc, '');
  eq(empty.ok, false, '③ 空密码被拒绝');
} catch (e) { bad('③ 加密/解密', e.message); }

// ③b 密码口径(前端/后端 8 位一致,且允许空格/中文)
try {
  const plain = buildXlsxBuffer(XLSX, [{ name: 'x', host: 'h' }]);
  eq(secure.MIN_PASSWORD_LEN, 8, '③b MIN_PASSWORD_LEN=8');
  let threw = '';
  try { secure.encryptXlsx(plain, '1234567'); } catch (e) { threw = e.message; }
  eq(threw, '导出密码至少 8 位', '③b 短于 8 位拒绝加密');
  try { secure.encryptXlsx(plain, '        '); threw = 'NOT'; } catch (e) { threw = e.message; }
  eq(threw, '导出密码不能为空', '③b 纯空白密码拒绝');
  const enc = secure.encryptXlsx(plain, ' 中文 密码 2026 ');
  const back = await secure.decryptXlsx(enc, ' 中文 密码 2026 ');
  eq(Buffer.compare(back, plain), 0, '③b 密码原样参与(空格/中文)且能往返');
} catch (e) { bad('③b 密码口径', e.message); }

// ④ 渲染层源码守卫(导出设密码 / 导入输密码 / 密码错不关弹窗)
try {
  const r = fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8');
  eq(/if \(!\/\\\.xlsx\$\/i\.test\(file\.name\)\)/.test(r), true, '④ importFromExcel 拒绝非 .xlsx 文件');
  eq(/els\.importFile\.addEventListener\('change', importFromExcel\)/.test(r), true, '④ 文件选择仍接线');
  eq(/function promptFilePwd\(mode, action, detail\)/.test(r), true, '④ 有文件密码弹窗函数(导出 set / 导入 enter)');
  eq(/promptFilePwd\('set', \{ type: 'export', data, defaultName \}/.test(r), true, '④ 导出前必弹「设置导出密码」并带默认文件名');
  eq(/promptFilePwd\('enter', \{ type: 'import', buf \}\)/.test(r), true, '④ 加密文件导入弹「输入文件密码」');
  eq(/window\.api\.exportSessions\(action\.data, p1, action\.defaultName\)/.test(r), true, '④ 导出把密码与默认文件名一起交给主进程');
  eq(/exportGroup[\s\S]*?exportSessionsToXlsx\([\s\S]*?\), groupName\);/.test(r), true, '④ 右键「导出此分组」用分组名作文件名');
  eq(/state\.activeGroupId != null[\s\S]*?defaultName = g \? g\.name : ''/.test(r), true, '④ 分组选中时导出也带分组名');
  eq(/suPassword: s\.su_password \|\| ''/.test(r), true, '④ 导出映射带上会话 root 密码(su_password → suPassword)');
  eq(/const \[name, host, port, username, password, group, suPassword\] = parts/.test(r), true, '④ rowsToSessions 解析第 7 列 root密码');
  eq(/suPassword: suPassword \|\| ''/.test(r), true, '④ 导入行映射 suPassword(旧 6 列文件为空串兼容)');
  eq(/\.\.\.\(s\.suPassword \? \{ suPassword: s\.suPassword \} : \{\}\)/.test(r), true, '④ 覆盖更新:Excel 留空 root密码时保留库中原值,非空才覆盖');
  eq(/window\.api\.openXlsx\(action\.buf, p1\)/.test(r), true, '④ 导入解密把密码交给主进程');
  eq(/openXlsx\(buf, ''\)/.test(r), true, '④ 先探测是否加密(无密码探测)');
  eq(/needPassword/.test(r), true, '④ 按 needPassword 决定是否弹密码框');
  eq(/if \(p1\.length < 8\) \{ showErr\('导出密码至少 8 位'\); return; \}/.test(r), true, '④ 导出密码前端校验 8 位');
  eq(/if \(p1 !== els\.filePwdInput2\.value\) \{ showErr\('两次密码不一致'\); return; \}/.test(r), true, '④ 导出密码两次一致校验');
  eq(/showErr\(\(res && res\.error\) \|\| '密码错误,请重新输入'\)/.test(r), true, '④ 密码错误显示在弹窗里(不关闭)');
  eq(/已导出 \$\{res\.count\} 个会话\(密码加密\)/.test(r), true, '④ 导出成功状态栏标注「密码加密」');
  eq(/含明文密码/.test(r), false, '④ 不再提示「含明文密码」(文件已加密)');
  eq(/parseHostLines|importBackupSelected|importExternalSelected/.test(r), false, '④ 粘贴解析/备份/外部导入函数已删');
  eq(/mk\('🔑 导入 ~\/\.ssh\/config'/.test(r), true, '④ 空态卡片保留 ~/.ssh/config 独立入口');
  eq(/name: '导入 SSH 配置'/.test(r), true, '④ 命令面板保留 ~/.ssh/config 独立入口');
} catch (e) { bad('④ 渲染层守卫', e.message); }

// ⑤ 主进程 handler:导出加密、导入解密
try {
  const ipc = fs.readFileSync(path.join(__dirname, 'lib/session-ipc.js'), 'utf8');
  eq(/require\('\.\/sessions-xlsx'\)/.test(ipc), true, '⑤ 导出走 lib/sessions-xlsx');
  eq(/require\('\.\/xlsx-secure'\)/.test(ipc), true, '⑤ 导出/导入走 lib/xlsx-secure');
  eq(/const XLSX = require\('xlsx'\);/.test(ipc), true, '⑤ xlsx 惰性加载(handler 内 require)');
  eq(/buildXlsxBuffer\(XLSX, list\)/.test(ipc), true, '⑤ 导出先在内存生成明文工作簿');
  eq(/xlsxSecure\.encryptXlsx\(plain, password\)/.test(ipc), true, '⑤ 用导出密码加密后再写盘');
  eq(/fs\.writeFileSync\(outPath, encrypted\)/.test(ipc), true, '⑤ 只把加密后的字节写盘(不落明文临时文件)');
  eq(/writeSessionsXlsx\(XLSX, list, outPath\)/.test(ipc), false, '⑤ 导出不再直接写明文 xlsx');
  eq(/if \(!String\(password \|\| ''\)\.trim\(\) \|\| String\(password \|\| ''\)\.length < xlsxSecure\.MIN_PASSWORD_LEN\)/.test(ipc), true, '⑤ 后端复核密码非空且 ≥8 位');
  eq(/H\.handle\('sessions:openXlsx'/.test(ipc), true, '⑤ 有 openXlsx(导入前探测/解密)通道');
  eq(/if \(!xlsxSecure\.isEncrypted\(raw\)\) return \{ ok: true, encrypted: false, data: raw \}/.test(ipc), true, '⑤ 明文文件直接回传(不要求密码)');
  eq(/needPassword: true, error: '该 Excel 文件已加密/.test(ipc), true, '⑤ 加密文件首次探测回 needPassword');
  eq(/await xlsxSecure\.decryptXlsxSafe\(raw, password\)/.test(ipc), true, '⑤ 带密码时解密并校验');
  eq(/filters: \[\{ name: 'Excel 文件\(密码加密\)', extensions: \['xlsx'\] \}\]/.test(ipc), true, '⑤ 保存对话框只允许 .xlsx(文案标注密码加密)');
  eq(/defaultPath: sessionsXlsx\.exportFileName\(defaultName\)/.test(ipc), true, '⑤ 默认文件名由分组名生成');
  eq(/H\.handle\('sessions:export', async \(_e, \{ rows, password, defaultName \}\)/.test(ipc), true, '⑤ 导出 IPC 接收 defaultName');
  eq(/sessions:importBackup|sessions:importExternal|parseCsv|parseIniText|encryptBytes|decryptBytes/.test(ipc), false, '⑤ 备份/外部导入/CSV 相关实现已删');
  eq(/sessions:importSshConfig/.test(ipc), true, '⑤ ~/.ssh/config 一键导入保留');
  eq(/suPassword: crypto\.encrypt\(x\.suPassword\)/.test(ipc), true, '⑤ sessions:import 入库前加密 suPassword(不能明文写 su_password 列)');
} catch (e) { bad('⑤ 主进程 handler', e.message); }

// ⑥ preload / HTML / 菜单
try {
  const pre = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  eq(/importBackup|importExternal|getPathForFile/.test(pre), false, '⑥ preload 不再暴露已删通道');
  eq(/exportSessions: \(rows, password, defaultName\) => ipcRenderer\.invoke\('sessions:export', \{ rows, password, defaultName \}\)/.test(pre), true, '⑥ exportSessions 签名带 password 与 defaultName');
  eq(/openXlsx: \(buf, password\) => ipcRenderer\.invoke\('sessions:openXlsx', \{ buf, password \}\)/.test(pre), true, '⑥ openXlsx 桥接存在');
  const html = fs.readFileSync(path.join(__dirname, 'src/index.html'), 'utf8');
  eq(/importBackup|importExternal|import-sshconfig|import-text/.test(html), false, '⑥ HTML 无已删控件');
  eq(/id="file-pwd-modal"/.test(html), true, '⑥ 文件密码弹窗存在');
  eq(/id="file-pwd-input2"/.test(html), true, '⑥ 导出密码「确认」输入框存在');
  eq(/id="file-pwd-msg"/.test(html), true, '⑥ 弹窗内错误提示位存在');
  eq(/id="import-file" accept="\.xlsx"/.test(html), true, '⑥ 导入文件选择框只接受 .xlsx');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  eq(/导入主机\(Excel\)…/.test(main), true, '⑥ 原生菜单标注 Excel 导入');
  eq(/导出会话\(加密 Excel\)…/.test(main), true, '⑥ 原生菜单标注「加密 Excel」导出');
  const grp = fs.readFileSync(path.join(__dirname, 'lib/session-groups.js'), 'utf8');
  eq(/\['名称', '主机', '端口', '用户名', '密码', '分组', 'root密码'\]/.test(grp), true, '⑥ 下载的导入模板表头含第 7 列 root密码');
  eq(/root密码是切换 root\(su - root\) 时自动使用的密码/.test(grp), true, '⑥ 模板填写说明解释 root密码 列');
} catch (e) { bad('⑥ preload/HTML/菜单', e.message); }

// ⑦ 依赖声明(打包时必须带上加密库)
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  eq(/^0\.0\.19$/.test(pkg.dependencies['officecrypto-tool'].replace(/^\^/, '')) || !!pkg.dependencies['officecrypto-tool'], true, '⑦ officecrypto-tool 声明为运行时依赖');
  eq(!!require('officecrypto-tool').isEncrypted, true, '⑦ officecrypto-tool 可加载');
} catch (e) { bad('⑦ 依赖声明', e.message); }

try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响断言 */ }

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('✗ 测试异常:', e); process.exit(1); });
