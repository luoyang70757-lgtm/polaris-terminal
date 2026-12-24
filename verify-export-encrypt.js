'use strict';
/**
 * verify-export-encrypt.js — 导出会话「密码加密」+ 导入加密文件「输密码」端到端回归
 *
 * 覆盖:
 *   ① 主进程 sessions:export:密码 <8 位拒绝;正确密码写出的是加密 xlsx(OLE 容器),
 *      文件里没有明文主机/密码;用 lib/xlsx-secure 解密后行内容原样;
 *   ② 渲染层导出 UI:必弹「设置导出密码」、默认聚焦密码框、只显示一个输入框、
 *      短密码/两次不一致在弹窗内报错;成功后弹窗关闭 + 状态栏标注密码加密;
 *   ③ 导入加密文件:选文件后弹「输入文件密码」(不显示确认框、聚焦密码框),
 *      错密码显示错误且弹窗不关,对密码后解密并预览;
 *   ④ 确认导入后会话落库;明文 xlsx(导入模板)不弹密码框。
 *
 * e2e 钩子:POLARIS_TEST_EXPORT_PATH 让 sessions:export 跳过原生保存框直接写该路径,
 *          否则无人值守测试无法点系统对话框。文件密码本身走真实 IPC/加密链路。
 *
 * 运行:node verify-export-encrypt.js
 */
const { spawn } = require('child_process');
const { freePort, killTree, guardTimeout, evaluate } = require('./test-helper');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { buildXlsxBuffer } = require('./lib/sessions-xlsx');
const secure = require('./lib/xlsx-secure');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-export-enc-'));
const PORT = 9469;
freePort(PORT);
const EXPORT_PATH = path.join(DIR, 'e2e-encrypted.xlsx');
const PASS = 'E2ePass#2026';

const appProc = spawn(require('electron'), ['.', '--dev', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu'], {
  env: {
    ...process.env,
    POLARIS_LOCK_DIR: DIR,
    POLARIS_TEST_EXPORT_PATH: EXPORT_PATH,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
  detached: true,
});
guardTimeout(180000, appProc);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  for (let i = 0; i < 60; i++) {
    try {
      const j = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(3000) })).json();
      if (j.find((t) => t.type === 'page' && /解锁|Polaris/.test(t.title || ''))) return j;
    } catch { /* not ready */ }
    await sleep(400);
  }
  throw new Error('targets 未就绪');
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); let id = 0; const pending = new Map();
    ws.onopen = () => resolve({ call(m, p = {}) { return new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method: m, params: p })); }); }, close() { ws.close(); } });
    ws.onerror = reject;
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  });
}
const ev = (c, expr) => evaluate(c, expr);

let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const eq = (a, b, n) => { if (a === b) ok(n); else bad(n, `期望 ${JSON.stringify(b)} 实得 ${JSON.stringify(a)}`); };

(async () => {
  console.log('\n=== 导出会话:单独密码加密 + 导入解密(E2E) ===');
  try {
    const lockT = (await targets()).find((t) => /解锁/.test(t.title || ''));
    const lock = await connect(lockT.webSocketDebuggerUrl);
    for (let i = 0; i < 40; i++) { if (await ev(lock, `!!document.getElementById('pw')`)) break; await sleep(300); }
    await sleep(300);
    await ev(lock, `document.getElementById('pw').value='x1234567'; document.getElementById('pw2').value='x1234567'; document.getElementById('btn').click();`);
    let c = null;
    for (let i = 0; i < 40; i++) {
      await sleep(400);
      const m = (await targets()).find((t) => t.type === 'page' && !/解锁/.test(t.title || ''));
      if (m) { c = await connect(m.webSocketDebuggerUrl); break; }
    }
    if (!c) throw new Error('解锁后主窗口未出现');
    for (let i = 0; i < 50; i++) { if (await ev(c, `typeof state === 'object' && !!state.settings`)) break; await sleep(200); }
    await ev(c, `state.settings.onboardingDone = true; saveSettings(); var _om = document.getElementById('onboarding-modal'); if (_om) _om.classList.add('hidden'); true;`);

    // ① 后端:密码校验 + 真加密(无明文)
    const rows = [
      { name: 'enc-web', host: '192.0.2.40', port: 22, username: 'root', password: 'CleartextPw#1', group: '生产', suPassword: 'RootPwExport#1' },
      { name: '加密主机', host: 'real-host.example', port: 2022, username: '部署', password: '中文密码', group: '测试', suPassword: '中文Root#2' },
    ];
    const short = await ev(c, `window.api.exportSessions(${JSON.stringify(rows)}, 'short')`);
    eq(short && short.ok, false, '① 密码 <8 位被主进程拒绝(不写文件)');
    eq(short && /至少 8 位/.test(short.error || ''), true, '① 拒绝原因是「至少 8 位」');
    eq(fs.existsSync(EXPORT_PATH), false, '① 短密码没有产生文件');

    const exp = await ev(c, `window.api.exportSessions(${JSON.stringify(rows)}, '${PASS}')`);
    eq(exp && exp.ok, true, '① 正确密码导出成功');
    eq(exp && exp.encrypted, true, '① 返回值标记 encrypted');
    eq(fs.existsSync(EXPORT_PATH), true, '① 加密文件已落盘');
    const blob = fs.readFileSync(EXPORT_PATH);
    eq(blob.slice(0, 4).toString('hex'), 'd0cf11e0', '① 文件是 OLE/CFB 加密容器(不是明文 zip)');
    eq(secure.isEncrypted(blob), true, '① 加密容器可识别');
    eq(blob.indexOf('192.0.2.40') === -1 && blob.indexOf('CleartextPw#1') === -1 && blob.indexOf('RootPwExport#1') === -1, true, '① 文件里搜不到明文主机/密码/root 密码');
    const dec = await secure.decryptXlsx(blob, PASS);
    const wb = XLSX.read(dec, { type: 'buffer' });
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets['会话列表'], { header: 1 });
    eq(aoa[1][0], 'enc-web', '① 解密后第一行名称原样');
    eq(aoa[1][1], '192.0.2.40', '① 解密后第一行主机原样');
    eq(aoa[2][2], 2022, '① 解密后第二行端口原样');
    eq(aoa[1][6], 'RootPwExport#1', '① 解密后第 7 列 root密码原样');

    // ② 导出 UI:必弹密码框/两次一致/错误不消失,成功关闭 + 状态栏提示
    await ev(c, `exportSessionsToXlsx(${JSON.stringify(rows)})`);
    await sleep(500);
    eq(await ev(c, `!document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '② 导出前弹出密码框');
    eq(await ev(c, `document.getElementById('file-pwd-title').textContent`), '设置导出密码', '② 标题=设置导出密码');
    eq(await ev(c, `!document.getElementById('file-pwd-confirm-wrap').classList.contains('hidden')`), true, '② 导出显示「确认密码」输入框');
    eq(await ev(c, `document.activeElement && document.activeElement.id`), 'file-pwd-input', '② 默认焦点在密码输入框');
    await ev(c, `document.getElementById('file-pwd-input').value='1234567'; document.getElementById('file-pwd-input2').value='1234567'; document.getElementById('file-pwd-ok').click();`);
    await sleep(200);
    eq(await ev(c, `document.getElementById('file-pwd-msg').textContent`), '导出密码至少 8 位', '② 短密码在弹窗内报错');
    eq(await ev(c, `!document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '② 短密码不关闭弹窗');
    await ev(c, `document.getElementById('file-pwd-input').value='${PASS}'; document.getElementById('file-pwd-input2').value='${PASS}x'; document.getElementById('file-pwd-ok').click();`);
    await sleep(200);
    eq(await ev(c, `document.getElementById('file-pwd-msg').textContent`), '两次密码不一致', '② 两次不一致报错');
    await ev(c, `document.getElementById('file-pwd-input2').value='${PASS}'; document.getElementById('file-pwd-ok').click();`);
    await sleep(800);
    eq(await ev(c, `document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '② 正确密码后弹窗关闭');
    eq(await ev(c, `document.getElementById('toolbar-status').textContent`), `已导出 2 个会话(密码加密) → ${EXPORT_PATH}`, '② 状态栏标注密码加密与路径');
    const blob2 = fs.readFileSync(EXPORT_PATH);
    eq(secure.isEncrypted(blob2), true, '② UI 流程写出的文件同样是加密的');

    // ③ 导入加密文件:探到加密 → 弹输密码 → 密码错保留 → 正确才预览
    const encBlob = secure.encryptXlsx(buildXlsxBuffer(XLSX, [
      { name: 'imp-web', host: '192.0.2.50', port: 22, username: 'root', password: 'x', group: '生产', suPassword: 'RootPwImport#1' },
      { name: 'imp-db', host: '192.0.2.51', port: 2222, username: 'dba', password: 'y', group: '' },
    ]), PASS);
    const b64 = encBlob.toString('base64');
    await ev(c, `openImportModal(); true;`);
    await sleep(300);
    await ev(c, `(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (ch) => ch.charCodeAt(0));
      const f = new File([bytes], 'enc-import.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const dt = new DataTransfer(); dt.items.add(f);
      const inp = document.getElementById('import-file');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    for (let i = 0; i < 20; i++) {
      if (await ev(c, `!document.getElementById('file-pwd-modal').classList.contains('hidden')`)) break;
      await sleep(200);
    }
    eq(await ev(c, `!document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '③ 选择加密 xlsx 后弹出输密码框');
    eq(await ev(c, `document.getElementById('file-pwd-title').textContent`), '输入文件密码', '③ 标题=输入文件密码');
    eq(await ev(c, `document.getElementById('file-pwd-confirm-wrap').classList.contains('hidden')`), true, '③ 导入只显示一个密码输入框');
    eq(await ev(c, `document.activeElement && document.activeElement.id`), 'file-pwd-input', '③ 导入默认焦点在密码框');

    await ev(c, `document.getElementById('file-pwd-input').value='WrongPass#2026'; document.getElementById('file-pwd-ok').click();`);
    await sleep(800);
    const errTxt = await ev(c, `document.getElementById('file-pwd-msg').textContent`);
    eq(/密码错误/.test(errTxt || ''), true, '③ 错密码显示「密码错误」');
    eq(await ev(c, `!document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '③ 错密码不关闭弹窗(可重输)');

    await ev(c, `document.getElementById('file-pwd-input').value='${PASS}'; document.getElementById('file-pwd-ok').click();`);
    await sleep(1200);
    eq(await ev(c, `document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '③ 正确密码后关闭密码框');
    const preview = await ev(c, `(document.getElementById('import-result')||{}).innerText || ''`);
    eq(/已解析/.test(preview) && /imp-web/.test(preview), true, '③ 解密后出现导入预览(imp-web)');
    eq(/imp-db/.test(preview), true, '③ 预览包含第二台(imp-db)');

    // ④ 点「导入」真正落库
    await ev(c, `document.getElementById('import-save').click();`);
    await sleep(1000);
    const cnt = await ev(c, `state.sessions.length`);
    eq(cnt, 2, '④ 导入后会话列表为 2 台');
    eq(await ev(c, `state.sessions.some(s => s.name === 'imp-web')`), true, '④ imp-web 已入库');
    eq(await ev(c, `(state.sessions.find(s => s.name === 'imp-web') || {}).su_password || ''`), 'RootPwImport#1', '④ 导入的第 7 列 root密码 已入库(加密后可解密读回)');
    eq(await ev(c, `(state.sessions.find(s => s.name === 'imp-db') || {}).su_password || ''`), '', '④ 未填 root密码 的会话 su_password 为空');
    eq(await ev(c, `document.getElementById('import-save').textContent`), '完成', '④ 导入完成后按钮变为「完成」');

    // ④b 明文 xlsx(导入模板)不需要密码
    await ev(c, `openImportModal(); true;`);
    const plainB64 = buildXlsxBuffer(XLSX, [{ name: 'plain-host', host: '192.0.2.60', port: 22, username: 'u', password: 'p', group: '', suPassword: 'PlainRootPw#3' }]).toString('base64');
    await ev(c, `(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(plainB64)}), (ch) => ch.charCodeAt(0));
      const f = new File([bytes], 'plain.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const dt = new DataTransfer(); dt.items.add(f);
      const inp = document.getElementById('import-file');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(900);
    eq(await ev(c, `document.getElementById('file-pwd-modal').classList.contains('hidden')`), true, '④b 明文模板不弹密码框');
    const preview2 = await ev(c, `(document.getElementById('import-result')||{}).innerText || ''`);
    eq(/plain-host/.test(preview2), true, '④b 明文模板直接进入预览');

    console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
    killTree(appProc);
    process.exit(failed ? 1 : 0);
  } catch (err) {
    console.error('\n✗ 测试异常:', err && err.stack || err);
    killTree(appProc);
    process.exit(1);
  }
})();
