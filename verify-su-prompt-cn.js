'use strict';
/**
 * verify-su-prompt-cn.js — 中文 locale 的 su 密码提示「密码：」自动应答(回归)
 *
 * 现场(v1.0.10 Windows 版)日志:中文 Linux 目标机 su - root 输出的是「密码：」而不是
 * "Password:";旧正则只认英文 → 已保存的 root 密码不自动发送(5s 后 SUAUTO 解除抑制),
 * 用户只能手动往终端粘密码(也不会触发"确认后自动保存")。
 *
 * 本脚本用 MOCK_SU_PROMPT='密码：' 模拟中文提示,验证:
 *  ① 已保存 root 密码时,右键「切换 root」→ 不弹密码框,检测到「密码：」自动发送,su 成功;
 *  ② 未保存 root 密码时,仍弹密码框;确认后自动保存到 sessions.su_password 并同步 state.sessions;
 *  ③ 再次切换自动发送(中文提示下),不再弹框。
 *
 * 运行:node verify-su-prompt-cn.js(需 9362/2246 空闲)
 */
const { spawn } = require('child_process');
const { freePort, killTree, guardTimeout, evaluate } = require('./test-helper');
const fs = require('fs'); const os = require('os'); const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-sucn-'));
const PORT = 9362, SSH = 2246;
freePort(PORT); freePort(SSH);
process.env.MOCK_SSH_PORT = String(SSH);
process.env.MOCK_HTTP_PORT = String(SSH + 100);
process.env.MOCK_SU_PW = 'root123';
process.env.MOCK_SU_PROMPT = '密码：'; // 中文 locale su 提示
const mockLog = [];
const origLog = console.log.bind(console);
console.log = (...a) => { mockLog.push(a.join(' ')); origLog(...a); };
const { start } = require('./mock/mock-server');
start();

const appProc = spawn(require('electron'), ['.', '--dev', `--remote-debugging-port=${PORT}`], {
  env: { ...process.env, POLARIS_LOCK_DIR: DIR, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
  stdio: ['ignore', 'ignore', 'ignore'], detached: true,
});
guardTimeout(120000, appProc);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function targets() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`);
      const j = await r.json();
      const p = j.find((t) => t.type === 'page' && /解锁|Polaris/.test(t.title || ''));
      if (p) return j;
    } catch { /* not ready */ }
    await sleep(400);
  }
  throw new Error('targets 未就绪');
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url); let id = 0; const pending = new Map();
    ws.onopen = () => resolve({ call(m, p = {}) { return new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method: m, params: p })); }); }, close() { ws.close(); } });
    ws.onerror = (e) => reject(e);
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
  });
}
async function ev(c, expr) { return evaluate(c, expr); }
let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' -> ' + e : '')); };
const termText = async (c, sid) => {
  try {
    return await ev(c, `(function(){ const l=[]; const b=state.tabs.get('${sid}').term.buffer.active; for(let y=0;y<b.length;y++){ const t=b.getLine(y); if(t) l.push(t.translateToString(true)); } return l.join('\\n'); })()`);
  } catch { return ''; }
};
const grantCount = () => (mockLog.join('\n').match(/\[SU\] 密码正确/g) || []).length;

(async () => {
  console.log('\n=== 中文 su 提示「密码：」自动应答 ===\n');
  try {
    const ts = await targets();
    const lockT = ts.find((t) => /解锁/.test(t.title || ''));
    const lock = await connect(lockT.webSocketDebuggerUrl);
    for (let i = 0; i < 30; i++) { if (await ev(lock, `!!document.getElementById('pw')`)) break; await sleep(300); }
    await sleep(400);
    const isSetup = await ev(lock, `document.getElementById('btn').textContent.includes('设置')`);
    const lockPw = isSetup ? 'x12345678' : 'x1234';
    await ev(lock, `document.getElementById('pw').value='${lockPw}'; document.getElementById('pw2').value='${lockPw}'; document.getElementById('btn').click();`);
    let main = null, c = null;
    for (let i = 0; i < 30; i++) { await sleep(500); const t2 = await targets(); const m = t2.find((t) => t.type === 'page' && !/解锁/.test(t.title || '')); if (m) { main = m; break; } }
    c = await connect(main.webSocketDebuggerUrl);
    await sleep(1200);

    // ① 已保存 root 密码的会话:中文「密码：」提示下应自动发送
    await ev(c, `(async()=>{ await window.api.createSession({name:'cnA', host:'127.0.0.1', port:${SSH}, username:'admin', password:'admin123', suPassword:'root123', protocol:'ssh'}); await loadSessions(); state.settings.verifyHostKey=false; state.settings.autoTrustHostKey=true; return true; })()`);
    await sleep(400);
    const aJson = await ev(c, `JSON.stringify(state.sessions.find(x=>x.name==='cnA'))`);
    await ev(c, `connectToServer(${aJson}, { skipAccountPicker: true })`);
    let sid = null;
    for (let i = 0; i < 30; i++) { sid = await ev(c, `[...state.tabs.keys()][0] || null`); if (sid && await ev(c, `state.tabs.get('${sid}').status`) === 'connected') break; await sleep(300); }
    if (!sid) throw new Error('会话连接失败');
    await sleep(500);
    const before = grantCount();
    await ev(c, `switchToRoot('${sid}'); true`);
    await sleep(300);
    const modal1 = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    let got = before;
    for (let i = 0; i < 24; i++) { got = grantCount(); if (got > before) break; await sleep(250); }
    if (!modal1) ok('中文提示:有已保存 root 密码时不弹密码框'); else bad('中文提示:不该弹密码框');
    if (got > before) ok('中文「密码：」被识别,已保存的 root 密码自动发送并被接受'); else bad('中文提示未触发自动发送', `授权 ${before}→${got}`);
    let sawOk = false;
    for (let i = 0; i < 15; i++) { if ((await termText(c, sid)).includes('已切换到 root')) { sawOk = true; break; } await sleep(200); }
    if (sawOk) ok('终端显示「已切换到 root」'); else bad('终端未见切换成功文本');

    // ② 未保存 root 密码的会话:弹框 → 确认 → 自动保存并同步缓存
    await ev(c, `(async()=>{ await window.api.createSession({name:'cnB', host:'127.0.0.1', port:${SSH}, username:'admin', password:'admin123', protocol:'ssh'}); await loadSessions(); return true; })()`);
    await sleep(300);
    const bJson = await ev(c, `JSON.stringify(state.sessions.find(x=>x.name==='cnB'))`);
    await ev(c, `connectToServer(${bJson}, { skipAccountPicker: true })`);
    let sid2 = null;
    for (let i = 0; i < 30; i++) { sid2 = await ev(c, `[...state.tabs.keys()].find(k=>state.tabs.get(k).session.name==='cnB') || null`); if (sid2 && await ev(c, `state.tabs.get('${sid2}').status`) === 'connected') break; await sleep(300); }
    if (!sid2) throw new Error('cnB 连接失败');
    await sleep(400);
    await ev(c, `switchToRoot('${sid2}'); true`);
    await sleep(400);
    const modal2 = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    if (modal2) ok('未保存 root 密码时弹出密码框'); else bad('未保存 root 密码时未弹框');
    const before2 = grantCount();
    await ev(c, `document.getElementById('prompt-input').value='root123'; document.getElementById('prompt-ok').click(); true`);
    let grant2 = before2;
    for (let i = 0; i < 24; i++) { grant2 = grantCount(); if (grant2 > before2) break; await sleep(250); }
    if (grant2 > before2) ok('密码框确认后 su 校验通过'); else bad('密码框确认后未通过 su 校验');
    await sleep(500);
    const saved = await ev(c, `(async()=>{ const r=await window.api.listSessions(); const db=(r.sessions||[]).find(x=>x.name==='cnB')||{}; const cache=(state.sessions.find(x=>x.name==='cnB')||{}).su_password || ''; return JSON.stringify({db:db.su_password||'', cache}); })()`);
    let sv = {}; try { sv = JSON.parse(saved); } catch {}
    if (sv.db === 'root123' && sv.cache === 'root123') ok('确认后 root 密码已入库并同步 state.sessions'); else bad('root 密码未保存/未同步', saved);

    // ③ 返回普通用户后再切 root:中文提示下自动使用刚保存的密码（不弹框）
    await ev(c, `(function(){ const t=state.tabs.get('${sid2}'); t.suPwCache={}; t.suAutoPw=null; t.suAutoPassSent=false; return true; })()`);
    const before3 = grantCount();
    await ev(c, `switchToRoot('${sid2}'); true`);
    await sleep(300);
    const modal3 = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    let got3 = before3;
    for (let i = 0; i < 24; i++) { got3 = grantCount(); if (got3 > before3) break; await sleep(250); }
    if (!modal3 && got3 > before3) ok('再次切换自动使用已保存密码(中文提示下不弹框)'); else bad('再次切换未自动发送', `modal=${modal3}, 授权 ${before3}→${got3}`);
    c.close();
    console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  } catch (e) {
    console.error('测试异常:', e && e.message);
    failed++;
  }
  try { killTree(appProc); } catch { /* ignore */ }
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(failed ? 1 : 0);
})();
