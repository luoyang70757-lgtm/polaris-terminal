'use strict';
/**
 * verify-su-root.js — 验证「切换 root(su - root)+ 密码粘贴」:
 *  ① 命令面板含「切换 root」命令;
 *  ② 会话连接后调用 switchToRoot → 终端收到 "Password: "(mock 打印),弹出密码框(password 类型 + 📋 粘贴按钮);
 *  ③ suPending 抑制 autoFillPassword(登录密码 admin123 ≠ root 密码 root123,不应误发);
 *  ④ 填 root123 确认 → mock 校验通过,终端显示「(su) 已切换到 root」,suPending 复位,且密码自动保存;
 *  ⑤ 再次切换自动使用已保存密码(不弹框);清空已保存密码后再切换并点「取消」→ 发送 Ctrl+C 中止 su(mock 显示 ^C),无新增授权;
 *  ⑥ 多账号:切换账号选择已保存的 ops → 自动用其 suPassword(不弹框)并切到 ops。
 * 运行: node verify-su-root.js(需 9360/2244 空闲;mock su 密码默认 root123)
 */
const { spawn } = require('child_process');
const { freePort, killTree, guardTimeout, evaluate } = require('./test-helper');
const fs = require('fs'); const os = require('os'); const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-su-'));
const PORT = 9360, SSH = 2244;
freePort(PORT); freePort(SSH);
process.env.MOCK_SSH_PORT = String(SSH);
process.env.MOCK_HTTP_PORT = String(SSH + 100);
process.env.MOCK_SUDO_PW = 'admin123'; // 登录密码 = sudo 密码(与 root 密码不同,验证不会误发)
process.env.MOCK_SU_PW = 'root123';     // su(root) 密码
process.env.MOCK_SU_PW_USERS = JSON.stringify({ ops: 'ops123' }); // su(ops) 密码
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
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json`); const j = await r.json(); const p = j.find((t) => t.type === 'page' && /解锁|Polaris/.test(t.title || '')); if (p) return j; } catch {}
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

(async () => {
  console.log('\n=== 切换 root(su - root)+ 密码粘贴 ===\n');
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

    // ① 命令面板含「切换 root」命令
    const inPalette = await ev(c, `COMMANDS.some(x => (x.name||'').includes('切换 root'))`);
    if (inPalette) ok('命令面板含「切换 root(su - root)」'); else bad('命令面板缺「切换 root」');

    // 建会话并连接(mock 用户 admin/admin123)。这个连接还保存了 ops 账号,
    // 连接时用 skipAccountPicker 明确走默认账号(否则多账号选择框会等用户点击)。
    await ev(c, `(async()=>{ await window.api.createSession({name:'srvA', host:'127.0.0.1', port:${SSH}, username:'admin', password:'admin123', protocol:'ssh', accounts:[{id:'acc-ops', username:'ops', password:'ops-login', suPassword:'ops123'}]}); await loadSessions(); state.collapsedGroups.clear(); state.settings.sessionView='list'; state.settings.verifyHostKey = false; state.settings.autoTrustHostKey = true; renderSessionList(''); return true; })()`);
    await sleep(400);
    const aJson = await ev(c, `(function(){ const s=state.sessions.find(x=>x.name==='srvA'); return s?JSON.stringify(s):'NOTFOUND'; })()`);
    if (aJson === 'NOTFOUND') throw new Error('srvA 未创建');
    await ev(c, `connectToServer(${aJson}, { skipAccountPicker: true })`);
    let sid = null;
    for (let i = 0; i < 30; i++) { sid = await ev(c, `(state.tabs.size ? [...state.tabs.keys()][0] : null)`); if (sid && await ev(c, `state.tabs.get('${sid}').status`) === 'connected') break; await sleep(300); }
    if (!sid) throw new Error('会话连接失败');
    await sleep(500);

    // ② 调 switchToRoot → 发送 su - root,弹出密码框
    await ev(c, `switchToRoot('${sid}'); true`);
    await sleep(300);
    const modalOpen = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    if (modalOpen) ok('switchToRoot 弹出密码输入框'); else bad('switchToRoot 未弹出密码框');
    const inputType = await ev(c, `document.getElementById('prompt-input').type`);
    if (inputType === 'password') ok('密码框为 password 类型(隐藏明文)'); else bad(`密码框 type=${inputType}`, null);
    const pasteBtn = await ev(c, `(function(){ const b=document.getElementById('prompt-paste'); return b?b.textContent:'NONE'; })()`);
    if (pasteBtn && pasteBtn.includes('粘贴')) ok('密码框带「📋 粘贴」按钮'); else bad('缺「📋 粘贴」按钮', pasteBtn);
    const suPending1 = await ev(c, `state.tabs.get('${sid}').suPending`);
    if (suPending1 === true) ok('切换期间 suPending=true(抑制 autoFillPassword)'); else bad('suPending 未置位', suPending1);

    // 等待 mock 打印 Password:(轮询最多 ~3s,避免冷启动/高负载时序抖动)
    let sawPw = false;
    for (let i = 0; i < 15; i++) {
      const t = await termText(c, sid);
      if (t.includes('Password:')) { sawPw = true; break; }
      await sleep(200);
    }
    const bufPw = await termText(c, sid);
    if (sawPw) ok('终端收到 su 的 Password: 提示'); else bad('终端未见 Password: 提示', (bufPw.slice(-80) || ''));
    // 关键:登录密码 admin123 不应被误发(否则 mock 会记 [SU] 密码不匹配 admin123)
    const leak = mockLog.join('\n').match(/\[SU\] 密码不匹配\(收到="admin123"\)/);
    if (!leak) ok('未把登录密码误发给 su(autoFill 被正确抑制)'); else bad('登录密码被误发给了 su');

    // ④ 填 root123 → 确认 → mock 校验通过
    await ev(c, `document.getElementById('prompt-input').value='root123'; document.getElementById('prompt-ok').click(); true`);
    let granted = null;
    for (let i = 0; i < 24; i++) { granted = mockLog.join('\n').match(/\[SU\] 密码正确/); if (granted) break; await sleep(250); }
    if (granted) ok('填入 root 密码确认 → mock 校验通过'); else bad('未检测到 [SU] 密码正确', mockLog.slice(-3).join(' | '));
    // 终端切换成功文本也是异步回显,轮询最多 ~3s
    let sawOk = false;
    let bufSu = '';
    for (let i = 0; i < 15; i++) { bufSu = await termText(c, sid); if (bufSu.includes('(su) 已切换到 root')) { sawOk = true; break; } await sleep(200); }
    if (sawOk) ok('终端显示「已切换到 root」'); else bad('终端未见切换成功文本', (bufSu.match(/.{0,40}su.{0,60}/s) || [bufSu.slice(-80)])[0]);
    const suPending2 = await ev(c, `state.tabs.get('${sid}').suPending`);
    if (suPending2 !== true) ok('确认后 suPending 已复位'); else bad('suPending 未复位', suPending2);
    const modalClosed = await ev(c, `document.getElementById('prompt-modal').classList.contains('hidden')`);
    if (modalClosed) ok('确认后密码框已关闭'); else bad('密码框未关闭');

    // ④b 已自动保存 root 密码 → 再次切换直接自动发送,不弹框
    const grantCntBefore = (mockLog.join('\n').match(/\[SU\] 密码正确/g) || []).length;
    await ev(c, `switchToRoot('${sid}'); true`);
    await sleep(300);
    const modalOpenAuto = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    let grantAuto = grantCntBefore;
    for (let i = 0; i < 20; i++) {
      grantAuto = (mockLog.join('\n').match(/\[SU\] 密码正确/g) || []).length;
      if (grantAuto > grantCntBefore) break;
      await sleep(200);
    }
    if (grantAuto > grantCntBefore && !modalOpenAuto) ok('再次切换 root:自动使用已保存密码,未弹框'); else bad(`未自动切换(授权 ${grantCntBefore}→${grantAuto},modal=${modalOpenAuto})`);

    // ④c 回归:保存 root 密码后必须同步回 state.sessions —— 否则关闭标签后从列表重连/打开
    // 「编辑会话」看到的 root 密码是空的,点保存(哪怕只改名字)就会把刚保存的 root 密码覆盖丢失。
    const cacheSu = await ev(c, `(state.sessions.find(x=>x.name==='srvA') || {}).su_password || ''`);
    if (cacheSu === 'root123') ok('保存后 state.sessions 缓存已同步 root 密码'); else bad('state.sessions 缓存未同步 root 密码', JSON.stringify(cacheSu));
    await ev(c, `(function(){ openSessionModal(state.sessions.find(x=>x.name==='srvA')); return true; })()`);
    await sleep(200);
    const modalSuVal = await ev(c, `document.getElementById('f-su-password').value`);
    if (modalSuVal === 'root123') ok('编辑会话弹窗回显已保存的 root 密码'); else bad('编辑弹窗 root 密码为空/不符', JSON.stringify(modalSuVal));
    await ev(c, `(async()=>{ await doSaveSession(state.sessions.find(x=>x.name==='srvA').group_id); return true; })()`);
    await sleep(500);
    const afterEdit = await ev(c, `(async()=>{ const r=await window.api.listSessions(); const s=(r.sessions||[]).find(x=>x.name==='srvA')||{}; return JSON.stringify({su:s.su_password,pw:s.password,ops:(s.accounts||[]).find(a=>a.username==='ops')||null}); })()`);
    let ae = {}; try { ae = JSON.parse(afterEdit); } catch {}
    if (ae.su === 'root123' && ae.pw === 'admin123' && ae.ops && ae.ops.suPassword === 'ops123') ok('编辑保存会话后 root 密码/登录密码/账号 su 密码均保留');
    else bad('编辑保存会话后密码丢失', afterEdit);

    // ⑤ 清掉已保存密码后再次切换弹框,点「取消」→ Ctrl+C 中止,无新增授权
    const suId = await ev(c, `state.sessions.find(x=>x.name==='srvA').id`);
    await ev(c, `window.api.updateSession(${suId}, { suPassword: '' })`);
    await ev(c, `(function(){ const t=state.tabs.get('${sid}'); t.session.su_password=''; t.suPwCache={}; t.suAutoPw=null; t.suAutoPassSent=false; t.suArmedByMenu=false; t.suPending=false; return true; })()`);
    const grantCntBefore2 = (mockLog.join('\n').match(/\[SU\] 密码正确/g) || []).length;
    await ev(c, `switchToRoot('${sid}'); true`);
    await sleep(300);
    const modalOpenCancel = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    await ev(c, `document.getElementById('prompt-cancel').click(); true`);
    await sleep(400);
    const grantCntAfter2 = (mockLog.join('\n').match(/\[SU\] 密码正确/g) || []).length;
    const bufAbort = await termText(c, sid);
    if (modalOpenCancel && grantCntAfter2 === grantCntBefore2 && /\^C/.test(bufAbort)) ok('取消后发送 Ctrl+C 中止 su,无新增授权'); else bad(`取消未中止(modal=${modalOpenCancel}):授权 ${grantCntBefore2}→${grantCntAfter2}`, (bufAbort.slice(-60) || ''));
    const suPending3 = await ev(c, `state.tabs.get('${sid}').suPending`);
    if (suPending3 === false) ok('取消后 suPending 已复位'); else bad('取消后 suPending 未复位', suPending3);


    // ⑥ 多账号:从「切换账号(su)」选择已保存的 ops → 用账号自己的 suPassword 自动切换
    await ev(c, `switchAccountViaSu('${sid}'); true`);
    await sleep(250);
    const pickerOpen = await ev(c, `!document.getElementById('su-pick-modal').classList.contains('hidden')`);
    if (pickerOpen) ok('「切换账号(su)」弹出目标选择框'); else bad('su 目标选择框没有弹出');
    const pickInfo = await ev(c, `(function(){ const r=document.querySelector('#su-pick-list input[type=radio]:checked'); const row=r?r.closest('.acct-pick-item'):null; return JSON.stringify({value:r?r.value:null,text:row?row.querySelector('.acct-pick-user').textContent:''}); })()`);
    let pi = {};
    try { pi = JSON.parse(pickInfo); } catch {}
    if (pi.value === 'acc-ops' && /ops/.test(pi.text || '')) ok('默认选中已保存的非 root 账号(ops)'); else bad('默认选中的 su 目标不对', pickInfo);
    const hasRootOpt = await ev(c, `!!document.querySelector('#su-pick-list input[value="__root__"]')`);
    if (hasRootOpt) ok('su 选择框仍保留 root 目标'); else bad('su 选择框缺 root 目标');
    await ev(c, `document.getElementById('su-pick-ok').click(); true`);
    let opsGranted = null;
    for (let i = 0; i < 24; i++) { opsGranted = mockLog.join('\n').match(/\[SU\] 密码正确\(目标=ops/); if (opsGranted) break; await sleep(250); }
    if (opsGranted) ok('ops 的 suPassword 自动通过 mock 校验'); else bad('未检测到 ops su 授权', mockLog.slice(-3).join(' | '));
    const opsPromptOpen = await ev(c, `!document.getElementById('prompt-modal').classList.contains('hidden')`);
    if (!opsPromptOpen) ok('已保存 su 密码时不弹密码框(直接自动发送)'); else bad('有保存密码却仍弹密码框');
    let bufOps = '';
    let sawOps = false;
    for (let i = 0; i < 15; i++) { bufOps = await termText(c, sid); if (bufOps.includes('(su) 已切换到 ops')) { sawOps = true; break; } await sleep(200); }
    if (sawOps) ok('终端显示「已切换到 ops」'); else bad('终端未见切换到 ops 文本', (bufOps.match(/.{0,40}ops.{0,60}/s) || [bufOps.slice(-80)])[0]);
    const opsPending = await ev(c, `state.tabs.get('${sid}').suPending`);
    if (opsPending !== true) ok('自动发送后 suPending 已复位'); else bad('ops 自动切换后 suPending 未复位');

    console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  } catch (e) { console.error('\n测试异常:', e && e.message); failed++; console.log(`\n结果: ${passed} 通过, ${failed} 失败`); }
  try { killTree(appProc); } catch {}
  process.exit(failed ? 1 : 0);
})();