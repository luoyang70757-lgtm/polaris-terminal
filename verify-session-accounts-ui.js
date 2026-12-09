'use strict';
/**
 * verify-session-accounts-ui.js — 多账号 UI 端到端(真启动 Electron + mock SSH)
 *
 * 覆盖:
 *  ① 会话弹窗「其他账号」增删/回填/保存(密码留空也行);
 *  ② 多账号连接前弹「选择登录账号」,默认预选默认账号;
 *  ③ 选其他账号 → 实际连接用该账号,tag.tab.session 带当前账号、tab.defaultCreds 仍是默认账号;
 *  ④ 「记住这台主机的选择」→ 再次连接预选上次账号;
 *  ⑤ 单账号连接不弹选择框(直接连);
 *  ⑥ 保存 root 密码/改标签颜色只写局部字段,不覆盖默认账号、不丢其他账号。
 *
 * 运行:node verify-session-accounts-ui.js(需图形环境)
 */
const { spawn } = require('child_process');
const { freePort, guardTimeout, evaluate } = require('./test-helper');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-acct-'));
const PORT = 9471;
freePort(PORT);
const MOCK_SSH = 2222;

const appProc = spawn(require('electron'), ['.', '--dev', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu'], {
  env: { ...process.env, POLARIS_LOCK_DIR: DIR, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
  stdio: ['ignore', 'ignore', 'ignore'],
  detached: true,
});
guardTimeout(90000, appProc);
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
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Page.javascriptDialogOpening') {
        console.log('  [诊断] JS 对话框:', m.params && m.params.type, m.params && m.params.message);
        ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true } }));
        return;
      }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params && m.params.exceptionDetails;
        console.log('  [诊断] 未捕获异常:', d && (d.exception && d.exception.description || d.text));
        return;
      }
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    };
  });
}
const ev = (c, expr) => evaluate(c, expr);

let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const eq = (a, b, n) => { if (JSON.stringify(a) === JSON.stringify(b)) ok(n); else bad(n, `期望 ${JSON.stringify(b)} 实得 ${JSON.stringify(a)}`); };

async function waitFor(c, expr, n, timeout = 12000) {
  for (let i = 0; i < timeout / 250; i++) {
    if (await ev(c, expr)) { ok(n); return true; }
    await sleep(250);
  }
  bad(n, '等待超时'); return false;
}

(async () => {
  console.log('\n=== 多账号 UI(连接选择/记住/回写保护) ===');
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
    await c.call('Runtime.enable');
    await c.call('Page.enable');
    for (let i = 0; i < 50; i++) { if (await ev(c, `typeof state === 'object' && typeof loadSessions === 'function'`)) break; await sleep(200); }
    await sleep(400);
    await ev(c, `closeOnboarding(); state.settings.onboardingDone=true; state.settings.verifyHostKey=false; state.settings.autoTrustHostKey=true; saveSettings(); true`);
    await ev(c, `(async()=>{ await loadSessions(); return true; })()`);

    // ① 新建会话 + 添加一个"其他账号"(ops/ops123)
    await ev(c, `openSessionModal(null); true`);
    await sleep(300);
    eq(await ev(c, `document.querySelectorAll('#f-accounts-list .acct-row').length`), 0, '新建弹窗默认没有账号行');
    eq(await ev(c, `!document.getElementById('f-accounts-empty').classList.contains('hidden')`), true, '空态提示可见');
    await ev(c, `els.fName.value='多账号机'; els.fHost.value='127.0.0.1'; els.fPort.value='${MOCK_SSH}'; els.fUsername.value='admin'; els.fPassword.value='admin123'; els.fAccountAdd.click(); true`);
    await sleep(200);
    eq(await ev(c, `document.querySelectorAll('#f-accounts-list .acct-row').length`), 1, '点「＋ 添加」出现一行账号');
    eq(await ev(c, `document.getElementById('f-accounts-empty').classList.contains('hidden')`), true, '有账号后空态提示隐藏');
    await ev(c, `(() => { const r=document.querySelector('#f-accounts-list .acct-row');
      r.querySelector('.acct-label').value='运维'; r.querySelector('.acct-username').value='ops';
      r.querySelector('.acct-password').value='ops123'; r.querySelector('.acct-su-password').value='su-ops'; return true; })()`);
    // 眼睛按钮(验证存在且可点)
    eq(await ev(c, `!!document.querySelector('#f-accounts-list .pwd-eye')`), true, '账号行有显示/隐藏密码按钮');
    eq(await ev(c, `!!document.querySelector('#f-accounts-list .acct-su-password')`), true, '账号行有独立的 su 密码输入框');
    eq(await ev(c, `(() => { const r=document.querySelector('#f-accounts-list .acct-row'); const eye=r.querySelector('.pwd-eye'); eye.click(); const t=r.querySelector('.acct-password').type; eye.click(); return t; })()`), 'text', '眼睛按钮切换 password→text');
    await ev(c, `document.querySelector('#f-accounts-list .pwd-eye').click(); true`); // 恢复密码框
    await ev(c, `(async()=>{ await doSaveSession(null); return true; })()`);
    await waitFor(c, `!!state.sessions.find(s=>s.name==='多账号机')`, '保存后会话进入列表');
    const saved = await ev(c, `(() => { const s=state.sessions.find(x=>x.name==='多账号机');
      state.collapsedTopHost=false; state.collapsedGroups.clear(); state.collapsedOrphans=false; renderSessionList();
      const row=document.querySelector('.asset-item[data-session-id="'+s.id+'"]');
      return { id:s.id, user:s.username, pass:s.password, acc:s.accounts, tip:row ? row.title : '' }; })()`);
    eq([saved.user, saved.pass], ['admin', 'admin123'], '默认账号存 username/password 列');
    eq(saved.acc, [{ id: saved.acc[0].id, label: '运维', username: 'ops', password: 'ops123', suPassword: 'su-ops', privateKey: '', passphrase: '' }], '其他账号加密入库后解密返回(备注/用户名/密码/su 密码)');
    if (/另有 1 个账号/.test(saved.tip)) ok('会话列表悬停提示「另有 1 个账号」'); else bad('会话列表悬停提示「另有 1 个账号」', saved.tip);
    eq(await ev(c, `!document.getElementById('session-modal').classList.contains('hidden')`), false, '保存后会话弹窗关闭');

    // ② 编辑回填
    await ev(c, `openSessionModal(state.sessions.find(x=>x.name==='多账号机')); true`);
    eq(await ev(c, `document.querySelectorAll('#f-accounts-list .acct-row').length`), 1, '编辑时回填账号行');
    eq(await ev(c, `(() => { const r=document.querySelector('#f-accounts-list .acct-row'); return [r.querySelector('.acct-label').value,r.querySelector('.acct-username').value,r.querySelector('.acct-password').value,r.querySelector('.acct-su-password').value]; })()`), ['运维', 'ops', 'ops123', 'su-ops'], '回填备注/用户名/密码/su 密码');
    eq(await ev(c, `document.getElementById('session-advanced').open`), true, '有其他账号时自动展开高级选项');
    await ev(c, `closeSessionModal(); true`);

    // ③ 多账号连接 → 弹选择框,默认账号预选
    await ev(c, `window.__acctErr=''; window.__acctDone=false;
      connectToServer(state.sessions.find(x=>x.name==='多账号机'))
        .then(()=>{window.__acctDone=true})
        .catch(e=>{window.__acctErr=String((e&&e.message)||e)}); true`);
    await waitFor(c, `!document.getElementById('account-picker-modal').classList.contains('hidden')`, '多账号连接弹出选择框');
    eq(await ev(c, `document.querySelectorAll('#acct-pick-list .acct-pick-item').length`), 2, '选择框列出默认账号 + 1 个其他账号');
    eq(await ev(c, `document.querySelector('#acct-pick-list input[type=radio]:checked').value`), '__default__', '首次连接预选默认账号');
    eq(await ev(c, `document.getElementById('acct-pick-remember').checked`), true, '「记住这台主机的选择」默认勾选');
    eq(await ev(c, `document.querySelectorAll('#acct-pick-list .acct-pick-item')[1].classList.contains('selected')`), false, '未选中的账号没有高亮');

    // 点第二个账号 → 勾选/高亮 → 连接
    await ev(c, `document.querySelectorAll('#acct-pick-list .acct-pick-item')[1].click(); true`);
    eq(await ev(c, `document.querySelectorAll('#acct-pick-list .acct-pick-item')[1].classList.contains('selected')`), true, '点击行高亮选中账号');
    eq(await ev(c, `document.querySelector('#acct-pick-list input[type=radio]:checked').value === normalizeAccounts(state.sessions.find(x=>x.name==='多账号机').accounts)[0].id`), true, '行点击同步选中 radio');
    await ev(c, `document.getElementById('acct-pick-ok').click(); true`);
    await sleep(1200);
    const afterPick = await ev(c, `({ tabs: state.tabs.size, hidden: document.getElementById('account-picker-modal').classList.contains('hidden'),
      err: window.__acctErr, done: window.__acctDone, statuses: [...state.tabs.values()].map(t=>t.session.name+':'+t.status) })`);
    if (!afterPick.tabs) { bad('选账号后创建标签', JSON.stringify(afterPick)); throw new Error('连接未创建标签: ' + JSON.stringify(afterPick)); }
    await waitFor(c, `[...state.tabs.values()].some(t=>t.status==='connected' && t.session.name==='多账号机')`, '选账号后连接成功');
    const tabInfo = await ev(c, `(() => { const t=[...state.tabs.values()].find(x=>x.session.name==='多账号机');
      return { user:t.session.username, pass:t.session.password, def:t.defaultCreds, active:t.activeAccountId,
        tip:t.el.title, status:t.status, modalHidden:document.getElementById('account-picker-modal').classList.contains('hidden') }; })()`);
    eq([tabInfo.user, tabInfo.pass], ['ops', 'ops123'], '实际连接使用选中的其他账号');
    eq([tabInfo.def.username, tabInfo.def.password], ['admin', 'admin123'], 'tab.defaultCreds 仍是默认账号(不被当前账号污染)');
    eq(tabInfo.modalHidden, true, '连接后选择框关闭');
    if (/ops@127\.0\.0\.1:2222/.test(tabInfo.tip)) ok('标签悬停显示当前账号'); else bad('标签悬停显示当前账号', tabInfo.tip);
    eq(await ev(c, `[...state.tabs.values()].find(x=>x.session.name==='多账号机').session.accounts.length`), 1, '连接副本仍带其他账号列表');

    // ④ 记住选择:关掉标签换账号重连 → 预选上次的 ops
    await ev(c, `switchAccountReconnect([...state.tabs.values()].find(x=>x.session.name==='多账号机').sessionId); true`);
    await waitFor(c, `!document.getElementById('account-picker-modal').classList.contains('hidden')`, '「以其他账号重连」再次弹选择框');
    eq(await ev(c, `document.querySelector('#acct-pick-list input[type=radio]:checked').value === normalizeAccounts(state.sessions.find(x=>x.name==='多账号机').accounts)[0].id`), true, '预选上次记住的账号(ops)');
    await ev(c, `document.getElementById('acct-pick-cancel').click(); true`);
    await sleep(300);
    eq(await ev(c, `document.getElementById('account-picker-modal').classList.contains('hidden')`), true, '取消选择关闭弹窗');
    eq(await ev(c, `[...state.tabs.values()].some(t=>t.session.name==='多账号机')`), false, '取消后没有新建标签(旧标签已关)');

    // 取消后按上次账号直接重连(不弹框),给 ⑥ 留一个多账号标签
    await ev(c, `connectToServer(state.sessions.find(x=>x.name==='多账号机'), {
      accountId: normalizeAccounts(state.sessions.find(x=>x.name==='多账号机').accounts)[0].id,
      defaultCreds: { username: 'admin', password: 'admin123' }, skipAccountPicker: true }); true`);
    await waitFor(c, `[...state.tabs.values()].some(t=>t.status==='connected' && t.session.name==='多账号机')`, '指定 accountId 重连不弹框');

    // ⑤ 单账号连接不弹选择框(直接连)
    await ev(c, `(async()=>{ await window.api.createSession({name:'单账号机',host:'127.0.0.1',port:${MOCK_SSH},username:'admin',password:'admin123',accounts:[]}); await loadSessions(); return true; })()`);
    await ev(c, `connectToServer(state.sessions.find(x=>x.name==='单账号机')); true`);
    await sleep(400);
    eq(await ev(c, `document.getElementById('account-picker-modal').classList.contains('hidden')`), true, '单账号不弹选择框');
    await waitFor(c, `[...state.tabs.values()].some(t=>t.status==='connected' && t.session.name==='单账号机')`, '单账号直接连接成功');
    eq(await ev(c, `[...state.tabs.values()].find(x=>x.session.name==='单账号机').session.username`), 'admin', '单账号用默认账号连接');

    // ⑥ 保存 root 密码 / 改标签颜色:只写局部字段,不覆盖默认账号、不丢账号
    const multiSid = await ev(c, `[...state.tabs.values()].find(x=>x.session.name==='多账号机')?.sessionId || ''`);
    if (multiSid) {
      await ev(c, `(async()=>{ const t=[...state.tabs.values()].find(x=>x.session.name==='多账号机'); await saveSuPassword(t.session,'rootpw',t); return true; })()`);
      const row = await ev(c, `(async () => { const s=(await window.api.listSessions()).sessions.find(x=>x.name==='多账号机'); return {user:s.username,pass:s.password,su:s.su_password,acc:s.accounts.length}; })()`);
      eq([row.user, row.pass, row.su, row.acc], ['admin', 'admin123', 'rootpw', 1], '保存 root 密码后默认账号/其他账号原样保留');
      await ev(c, `(async()=>{ const t=[...state.tabs.values()].find(x=>x.session.name==='多账号机'); await setTabColor(t.sessionId,'red'); return true; })()`);
      const row2 = await ev(c, `(async () => { const s=(await window.api.listSessions()).sessions.find(x=>x.name==='多账号机'); return {user:s.username,pass:s.password,su:s.su_password,acc:s.accounts.length,color:s.tag_color}; })()`);
      eq([row2.user, row2.pass, row2.su, row2.acc, row2.color], ['admin', 'admin123', 'rootpw', 1, 'red'], '改标签颜色只改 tag_color(不覆盖账号/root 密码)');
    } else {
      bad('保存 root 密码测试:多账号标签不存在');
    }
  } catch (err) {
    bad('脚本异常', err && err.message);
    console.error(err);
  } finally {
    try { process.kill(-appProc.pid, 'SIGKILL'); } catch { /* ignore */ }
  }
  console.log(`\n=== 结果:通过 ${passed} 项断言,失败 ${failed} 项 ===`);
  process.exit(failed ? 1 : 0);
})();
