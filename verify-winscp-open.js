'use strict';
/**
 * verify-winscp-open.js — 「点 SFTP 就用 WinSCP 打开」整条链路(真启动 electron)
 *
 * 用桩程序替身验证:把 POLARIS_WINSCP_PATH 指到一个 shell 桩(参数写进文件),
 * 于是即便测试机是 macOS 也能验证"参数到底长什么样、有没有把密码漏进日志"。
 * 断言:
 *   ① 探测:装了 → installed/path;没装 → 入口不出现
 *   ② 打开:argv 第一条是 sftp://会话 URL,密码经过 percent-encode
 *      + `/rawsettings SFTPRealPath=off`(chroot 服务器不发 REALPATH("."),否则 WinSCP 报错误码 4)
 *      + 已知起始目录时附带 `RemoteDirectory=/x`
 *   ③ 日志/状态栏里不出现明文密码(只有 ***)
 *   ④ SFTP 入口只有「WinSCP」一个:内置面板/编辑器/权限弹窗/三档模式都已删除,
 *      没连接 / Telnet / 没装 WinSCP 三种情况在入口处统一提示(不出现假入口)
 *   ⑤ telnet 会话拒绝、缺主机报错
 *   ⑦ 标签右键菜单里有「🪟 用 WinSCP 打开 SFTP」
 * 运行: node verify-winscp-open.js(需 9403/2233/2333 空闲)
 */
const { spawn, execSync } = require('child_process');
const { freePort, killTree, guardTimeout, evaluate } = require('./test-helper');
const fs = require('fs'); const os = require('os'); const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-winscp-'));
const STUB = path.join(DIR, 'fake-winscp');
const ARGV_FILE = path.join(DIR, 'argv.txt');
// 桩:把收到的参数一行一个写进 $WINSCP_STUB_OUT(模仿真实 winscp.exe 收到的 argv)
fs.writeFileSync(STUB, '#!/bin/sh\n{ for a in "$@"; do printf \'%s\\n\' "$a"; done; printf \'%s\\n\' \'---\'; } >> "$WINSCP_STUB_OUT"\n');
fs.chmodSync(STUB, 0o755);
fs.writeFileSync(ARGV_FILE, '');

const PORT = 9403, SSH = 2233, HTTP = 2333;
try { execSync('pkill -f "remote-debugging-port" 2>/dev/null'); } catch { /* 无残留 */ }
freePort(PORT); freePort(SSH); freePort(HTTP);
process.env.MOCK_SSH_PORT = String(SSH);
process.env.MOCK_HTTP_PORT = String(HTTP);
require('./mock/mock-server').start();

const SECRET = 'p@ss:w/rd#1';

// Windows 上抓不到 argv(桩是 sh 脚本,Windows 无法 spawn):
// 改为断言 winScpOpen 返回的 command 文本(与 argv 等价的脱敏命令行)。
const WINSCP_CMD_SKIP = (label) => console.log('  ⤵ Windows 跳过 argv 断言:' + label + '(参数细节见 verify-winscp-args.js)');

// Windows 无法 spawn 这个 #!/bin/sh 桩(EINVAL)→ 在 Windows 上改用**真实 WinSCP** 验证
// 「进程真被拉起」,其余参数细节由 verify-winscp-args.js(纯函数,39 条)覆盖。
const IS_WIN = process.platform === 'win32';
const REAL_WINSCP = (() => {
  if (!IS_WIN) return null;
  const cands = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'WinSCP', 'WinSCP.exe'),
    path.join(process.env.ProgramFiles || 'C:\Program Files', 'WinSCP', 'WinSCP.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\Program Files (x86)', 'WinSCP', 'WinSCP.exe'),
  ];
  return cands.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
})();
function argvFrames() {
  const raw = fs.readFileSync(ARGV_FILE, 'utf8');
  return raw.split('---\n').filter((x) => x.trim()).map((x) => x.split('\n').filter(Boolean));
}
// 日志文本按行切:app-log 在 Windows 上写 CRLF、Linux 上写 LF —— 只按 \r\n 切会把整段
// 当成一行(取同一行又会被前一个 sftp 打开的 SFTPRealPath=off 误判,断言假红)。
const logLines = (t) => String(t == null ? '' : t).split(/\r?\n/);

const appProc = spawn(require('electron'), ['.', '--dev', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu'], {
  env: {
    ...process.env,
    POLARIS_LOCK_DIR: DIR,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    POLARIS_WINSCP_PATH: IS_WIN && REAL_WINSCP ? REAL_WINSCP : STUB, // Windows:用真实 WinSCP(桩脚本跑不了)
    WINSCP_STUB_OUT: ARGV_FILE,
  },
  stdio: ['ignore', 'ignore', 'ignore'], detached: true,
});
guardTimeout(180000, appProc);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function targets() {
  for (let i = 0; i < 80; i++) {
    try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(3000) }).then((r) => r)).json(); if (j.some((t) => t.type === 'page')) return j; } catch { /* not ready */ }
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
// 带超时的 evaluate:某个步骤若把渲染层卡住,不能让整个用例挂 3 分钟(直接报 TIMEOUT 继续跑)
const ev = (conn, expr, ms = 20000) => Promise.race([
  evaluate(conn, expr),
  new Promise((r) => setTimeout(() => r('TIMEOUT'), ms)),
]);
let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + (e.message || e) : '')); };

(async () => {
  console.log('\n=== 用 WinSCP 打开 SFTP(整链路) ===\n');
  try {
    const t0 = await targets();
    const lockT = t0.find((t) => /解锁/.test(t.title || '')) || t0.find((t) => t.type === 'page');
    const lock = await connect(lockT.webSocketDebuggerUrl);
    for (let i = 0; i < 30; i++) { if (await evaluate(lock, `!!document.getElementById('pw')`)) break; await sleep(300); }
    await evaluate(lock, `document.getElementById('pw').value='x1234567'; document.getElementById('pw2').value='x1234567'; document.getElementById('btn').click();`);
    let main = null;
    for (let i = 0; i < 70 && !main; i++) { await sleep(500); main = (await targets()).find((t) => t.type === 'page' && !/解锁/.test(t.title || '')); }
    if (!main) throw new Error('主窗口未就绪');
    const c = await connect(main.webSocketDebuggerUrl);
    await sleep(1200);
    // 新手引导弹窗会吞按键/挡操作,先关掉
    await evaluate(c, `state.settings.onboardingDone = true; saveSettings(); document.getElementById('onboarding-modal').classList.add('hidden'); true`);
    // 主机指纹弹窗会挂住 ssh2 握手(等用户点"信任"),测试里直接放行(真实用户仍走弹窗)
    await evaluate(c, `state.settings.verifyHostKey = false; state.settings.autoTrustHostKey = true; state.settings.onboardingDone = true; saveSettings(); true`);

    // ---------- ① 探测 ----------
    const EXPECT = IS_WIN && REAL_WINSCP ? REAL_WINSCP : STUB;
    const det = await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpDetect()))()`);
    const detJ = JSON.parse(det);
    if (detJ.ok && detJ.installed && detJ.path === EXPECT) ok(`探测到 WinSCP(installed + path 正确${IS_WIN ? ' · 真实安装' : ' · 桩'})`);
    else bad('探测到 WinSCP', det + (IS_WIN && !REAL_WINSCP ? '(本机未安装 WinSCP)' : ''));
    if (await evaluate(c, `state.winScp.installed === true && state.winScp.path === ${JSON.stringify(EXPECT)}`)) ok('渲染层 state.winScp 与探测结果一致');
    else bad('渲染层 state.winScp 与探测结果一致');

    // ---------- ② 打开 + ③ 脱敏 ----------
    const before = argvFrames().length;
    const r1 = JSON.parse(await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpOpen(${JSON.stringify({
      protocol: 'ssh', host: '10.0.0.9', port: 22, username: 'root', password: SECRET,
    })})))()`));
    if (r1.ok) ok('winScp:open 返回成功');
    else bad('winScp:open 返回成功', r1.error);
    await sleep(1200);
    const frames = argvFrames().slice(before);
    if (IS_WIN) {
      // Windows:真实 WinSCP 被拉起 → 进程表里应出现 WinSCP.exe(拉起后立刻收掉,别在测试机留窗口)
      let procCount = 0;
      try {
        const out = execSync('tasklist /FI "IMAGENAME eq WinSCP.exe" /FO CSV /NH', { encoding: 'utf8', windowsHide: true });
        procCount = (out.match(/WinSCP\.exe/gi) || []).length;
      } catch { /* 没查到就当 0 */ }
      if (procCount > 0) ok(`真的拉起了 WinSCP(进程表有 ${procCount} 个 WinSCP.exe)`);
      else bad('真的拉起了 WinSCP', '进程表里没有 WinSCP.exe(可能 WinSCP 未装/拒绝启动)');
      try { execSync('taskkill /F /IM WinSCP.exe', { stdio: 'ignore', windowsHide: true }); } catch { /* ignore */ }
    } else if (frames.length >= 1) ok('真的拉起了 WinSCP(桩收到了参数)');
    else bad('真的拉起了 WinSCP');
    const first = frames[0] && frames[0][0];
    if (IS_WIN) {
      // 参数内容由 verify-winscp-args.js(纯函数 39 条)在任意平台验证;这里只看真实拉起与日志脱敏
      console.log('  ⤵ Windows 跳过 argv 抓取(桩脚本无法 spawn,参数细节见 verify-winscp-args.js)');
    }
    // 期望:密码整段 percent-encode,一个原始 @ : / # 都不能漏出去
    const wantUrl = `sftp://root:p%40ss%3Aw%2Frd%231@10.0.0.9:22/`;
    if (IS_WIN) { /* 见上:argv 断言在 args 用例覆盖 */ }
    else if (first === wantUrl) ok('会话 URL 正确(密码已 percent-encode)');
    else bad('会话 URL 正确', `实际: ${first}`);
    const argv1 = frames[0] || [];
    // rawsettings 必须带上 SFTPRealPath=off(否则 chroot 服务器报「不能获得 '.' 的真实路径,错误码 4」)
    if (IS_WIN) { /* 同上 */ }
    else if (argv1.includes('/rawsettings') && argv1.includes('SFTPRealPath=off')) ok('参数带 /rawsettings SFTPRealPath=off(绕开 REALPATH(".") 探测)');
    else bad('参数带 SFTPRealPath=off', JSON.stringify(argv1));
    // 日志默认**关闭**(v1.0.24):/loglevel=1 的 `Parameter:` 行是明文口令 → 不再默认落盘。
    // 默认参数 = URL + /rawsettings + SFTPRealPath=off,没有任何 /log= / /loglevel=
    if (IS_WIN) { /* 同上 */ }
    else if (argv1.length === 3 && argv1[1] === '/rawsettings' && argv1[2] === 'SFTPRealPath=off' && !argv1.some((a) => a.startsWith('/log'))) ok('参数只有 URL + /rawsettings(默认不写日志)');
    else bad('参数只有 URL + /rawsettings(默认不写日志)', JSON.stringify(argv1));
    const anyWinScpLog = (() => {
      try { return fs.readdirSync(path.join(DIR, 'logs')).filter((f) => f.startsWith('winscp-')); } catch { return []; }
    })();
    if (anyWinScpLog.length === 0) ok('默认不生成 winscp-*.log(不把口令写进数据目录)');
    else bad('默认不生成 winscp-*.log', JSON.stringify(anyWinScpLog));
    // 日志里不能有明文密码
    const logs = await evaluate(c, `(function(){ var t = termDebug.lines.join('\\n'); try { t += '\\n' + (document.getElementById('debug-body') ? document.getElementById('debug-body').textContent : ''); } catch(e){} return t; })()`);
    const diskLog = (() => {
      try {
        const d = path.join(DIR, 'logs');
        return fs.readdirSync(d).filter((f) => f.startsWith('app-')).map((f) => fs.readFileSync(path.join(d, f), 'utf8')).join('\n');
      } catch { return ''; }
    })();
    if (!logs.includes(SECRET)) ok('渲染层调试日志里没有明文密码');
    else bad('渲染层调试日志里没有明文密码');
    // v1.0.17:拉起/失败日志改成 console.log → 调试面板也能看到(以前只落盘,面板里只有 window blur)
    if (/\[WINSCP\] 已拉起/.test(logs)) ok('拉起成功同时进调试面板(不再只落盘)');
    else bad('拉起成功同时进调试面板', logs.slice(-300));
    if (logs.includes('rawsettings=') && logs.includes('SFTPRealPath') && !logs.includes(SECRET)) ok('面板日志里能看到 rawsettings(SFTPRealPath=off) 且无密码');
    else bad('面板日志里能看到 rawsettings 且无密码', logs.slice(-300));
    if (diskLog.includes('[WINSCP] 已拉起')) ok('落盘日志里也有 [WINSCP] 已拉起');
    else bad('落盘日志里也有 [WINSCP] 已拉起');
    if (diskLog.includes('***@10.0.0.9')) ok('落盘日志里有脱敏后的命令行(说明确实记了日志)');
    else bad('落盘日志里有脱敏后的命令行', diskLog.slice(-200));
    if (!diskLog.includes(SECRET) && !diskLog.includes('p%40ss')) ok('落盘日志里没有明文/编码密码');
    else bad('落盘日志里没有明文/编码密码');
    const statusText = await evaluate(c, `(document.getElementById('toolbar-status')||{}).textContent || ''`);
    if (!String(statusText).includes(SECRET)) ok('状态栏不显示密码');
    else bad('状态栏不显示密码', statusText);

    // ---------- ⑥ telnet / 缺主机 ----------
    const rTel = JSON.parse(await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpOpen({protocol:'telnet', host:'h', username:'u', password:'p'})))()`));
    if (!rTel.ok && /Telnet/.test(rTel.error || '')) ok('telnet 会话被拒(没有 SFTP)');
    else bad('telnet 会话被拒', JSON.stringify(rTel));
    const rNo = JSON.parse(await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpOpen({protocol:'ssh', username:'u', password:'p'})))()`));
    if (!rNo.ok && /缺少主机地址/.test(rNo.error || '')) ok('缺主机地址 → 明确报错');
    else bad('缺主机地址 → 明确报错', JSON.stringify(rNo));

    // ---------- 建一个真实(连到 mock)会话,供模式/菜单用例用 ----------
    await ev(c, `(async()=>{ try { await window.api.createSession({name:'winscp', host:'127.0.0.1', port:${SSH}, username:'admin', password:'admin123', protocol:'ssh'}); return 'created'; } catch(e) { return 'ERR:' + e.message; } })()`);
    await ev(c, `(async()=>{ await loadSessions(); renderSessionList(''); return 'rendered'; })()`, 25000);
    const sJson = await ev(c, `(function(){ const s=state.sessions.find(x=>x.name==='winscp'); return s?JSON.stringify(s):'NOTFOUND'; })()`);
    if (sJson === 'NOTFOUND' || sJson === 'TIMEOUT') throw new Error('会话未创建');
    await ev(c, `(function(){ connectToServer(${sJson}); return 'started'; })()`);
    // 用「一次 evaluate 内自轮询」拿 sid:避免测试端反复 round-trip(偶发 CDP 卡顿会被误判成未连接)
    const pollSid = `(async()=>{ for (let i=0;i<60;i++){ const id=state.activeSessionId; const t=id&&state.tabs.get(id); if (t && t.status==='connected') return id; await new Promise(function(r){setTimeout(r,300);}); } return 'NOTCONNECTED'; })()`;
    let sid = await ev(c, pollSid, 40000);
    if (sid === 'NOTCONNECTED' || sid === 'TIMEOUT') {
      // mock/SSH 握手偶发慢(连跑多次时见过一次):再点一次连接再等一轮,
      // 不让一次抖动把后面 18 条断言全部带走
      await ev(c, `(function(){ connectToServer(${sJson}); return 'retry'; })()`);
      sid = await ev(c, pollSid, 40000);
    }
    if (!sid || sid === 'NOTCONNECTED' || sid === 'TIMEOUT') throw new Error('mock 会话连接失败');
    ok(`mock 会话已连接(sid=${sid})`);

    // ---------- ④ SFTP 入口 = WinSCP(内置面板已整套删除) ----------
    // 设置里不再有「打开 SFTP 时」三档模式/限速项,页面上也没有内置面板/编辑器/权限弹窗
    const gone = await evaluate(c, `(function(){ return JSON.stringify({
      mode: !!document.getElementById('set-winscp-mode'),
      limit: !!document.getElementById('set-sftp-limit'),
      panel: !!document.getElementById('sftp-panel'),
      list: !!document.getElementById('sftp-list'),
      editor: !!document.getElementById('edit-modal'),
      attrs: !!document.getElementById('attrs-modal'),
      fnMode: typeof winScpMode,
      fnRefresh: typeof refreshWinScpButton,
      btn: !!document.getElementById('btn-sftp-toggle'),
    }); })()`);
    const g = JSON.parse(gone === 'TIMEOUT' ? '{}' : gone);
    if (!g.mode && !g.limit && !g.panel && !g.list && !g.editor && !g.attrs) ok('内置面板整套删除(面板/列表/编辑器/权限弹窗/三档模式/限速 都没了)');
    else bad('内置面板已整套删除', gone);
    if (g.btn && g.fnMode === 'undefined' && g.fnRefresh === 'undefined') ok('工具栏只留一个 SFTP 入口按钮,旧的模式函数已删');
    else bad('只留一个 SFTP 入口按钮', gone);

    // 按钮状态:装了 → 可用;没装 → dim + 说明(不隐藏,不出现"点了必报错"的假入口)
    await evaluate(c, `state.winScp.installed = true; syncSftpEntryButton(); true`);
    const btnOn = JSON.parse(await evaluate(c, `(function(){ var b=document.getElementById('btn-sftp-toggle'); return JSON.stringify({ dim: b.classList.contains('dim'), title: b.title, text: b.textContent }); })()`));
    if (!btnOn.dim && /WinSCP/.test(btnOn.title)) ok('装了 WinSCP:工具栏按钮可用 + 提示「用 WinSCP 打开」');
    else bad('装了 WinSCP:按钮可用', JSON.stringify(btnOn));
    await evaluate(c, `state.winScp.installed = false; syncSftpEntryButton(); true`);
    const btnOff = JSON.parse(await evaluate(c, `(function(){ var b=document.getElementById('btn-sftp-toggle'); return JSON.stringify({ dim: b.classList.contains('dim'), title: b.title }); })()`));
    if (btnOff.dim && /未检测到 WinSCP/.test(btnOff.title)) ok('没装 WinSCP:按钮变暗并说明原因(仍然可见)');
    else bad('没装 WinSCP:按钮变暗并说明原因', JSON.stringify(btnOff));

    // openSftpEntry 的三条提示分支:没连接 / Telnet / 没装 WinSCP
    const savedActive = await evaluate(c, `state.activeSessionId`);
    const eNone = await evaluate(c, `(async()=>{ const keep = state.activeSessionId; state.activeSessionId = null; await openSftpEntry('no-such-session'); state.activeSessionId = keep; return (document.getElementById('toolbar-status')||{}).textContent || ''; })()`);
    if (/先连接一台主机/.test(String(eNone))) ok('没连接时:提示「先连接一台主机」(不静默失败)');
    else bad('没连接时的提示', String(eNone).slice(0, 120));
    const eTel = await evaluate(c, `(async()=>{ state.tabs.set('t-telnet', { sessionId:'t-telnet', session:{ protocol:'telnet' } }); await openSftpEntry('t-telnet'); state.tabs.delete('t-telnet'); return (document.getElementById('toolbar-status')||{}).textContent || ''; })()`);
    if (/仅支持 SSH/.test(String(eTel))) ok('Telnet 会话:状态栏提示只支持 SSH');
    else bad('Telnet 会话的提示', String(eTel).slice(0, 120));
    const eNoWin = await evaluate(c, `(async()=>{ state.winScp.installed = false; state.activeSessionId = ${JSON.stringify(savedActive)}; await openSftpEntry('${sid}'); return (document.getElementById('toolbar-status')||{}).textContent || ''; })()`);
    if (/没装 WinSCP/.test(String(eNoWin))) ok('没装 WinSCP 时点入口:状态栏给明确提示(不假装成功)');
    else bad('没装 WinSCP 时的提示', String(eNoWin).slice(0, 120));

    // 装了 WinSCP:入口成功 → argv 里是这条会话自己的账号密码 + 绝对起始目录
    // 终端 cd 到 SFTP 视角不存在的 /root/www(堡垒机 chroot 的真实形态):
    // 主进程探路会改用 mock 的 pwd '/',而不是把这个路径硬塞给 WinSCP
    await evaluate(c, `state.winScp.installed = true; state.settings.winscpProtocol='sftp'; state.tabs.get('${sid}').shellCwd = '/root/www'; true`);
    const nEntry = argvFrames().length;
    const eOk = await evaluate(c, `(async()=>{ await openSftpEntry('${sid}'); return (document.getElementById('toolbar-status')||{}).textContent || ''; })()`);
    await sleep(500);
    const entryArgs = argvFrames().slice(nEntry).pop() || [];
    if (/已用 WinSCP 打开/.test(String(eOk))) ok('入口成功:状态栏「已用 WinSCP 打开…」');
    else bad('入口成功的状态栏反馈', String(eOk).slice(0, 120));
    if (IS_WIN) {
      // 用面板日志里的脱敏命令行验证(与 argv 等价):账号对、起始目录对、密码被 *** 掉
      const logTxt = await evaluate(c, `window.api.appLogDump().then(r => (r && r.content) || '')`);
      const line = logLines(logTxt).filter((l) => l.includes('RemoteDirectory=/root/www')).slice(-1)[0] || '';
      if (/sftp:\/\/admin:\*\*\*@127\.0\.0\.1:/.test(line)) ok('入口拉起的是这条会话自己的账号(密码脱敏为 ***)+ 跟踪到的 cd 目录');
      else bad('入口使用的账号密码/起始目录', line.slice(0, 160));
    } else if (entryArgs[0] === 'sftp://admin:admin123@127.0.0.1:' + SSH + '/') ok('入口拉起的是这条会话自己的账号密码');
    else bad('入口使用的账号密码', JSON.stringify(entryArgs));
    // 终端目录在 SFTP 里列不出来(堡垒机 chroot 就是这种)→ 不硬塞,换成探路可用的目录
    if (entryArgs.some((a) => a === 'RemoteDirectory=/')) ok('终端目录在 SFTP 里不存在时不硬塞,改用探路可列的目录');
    else bad('末端目录探路替换', JSON.stringify(entryArgs));

    // 终端目录确实存在(/tmp 由 mock 磁盘种子保证存在)→ 原样交给 WinSCP(用户在哪就落哪)
    const nGood = argvFrames().length;
    await evaluate(c, `state.tabs.get('${sid}').shellCwd = '/tmp'; true`);
    await evaluate(c, `(async()=>{ await openSftpEntry('${sid}'); return true; })()`);
    await sleep(500);
    const goodArgs = argvFrames().slice(nGood).pop() || [];
    if (goodArgs.some((a) => a === 'RemoteDirectory=/tmp')) ok('终端目录确实可列时原样作为起始目录(用户在哪就落哪)');
    else bad('可列目录原样下发', JSON.stringify(goodArgs));

    // SFTP 探路失败(会话已断开)时:仍然拉起(新连接的限制未必一样),但绝不塞假目录,
    // 并且状态栏要说清"起始目录没能自动确定",不让用户以为一切正常
    const nDead = argvFrames().length;
    const eDead = await evaluate(c, `(async()=>{ const keep = state.tabs.get('${sid}'); state.tabs.set('dead-1', Object.assign({}, keep, { sessionId: 'dead-1' })); await openSftpEntry('dead-1'); state.tabs.delete('dead-1'); return (document.getElementById('toolbar-status')||{}).textContent || ''; })()`);
    await sleep(500);
    const deadArgs = argvFrames().slice(nDead).pop() || [];
    if (deadArgs.length && !deadArgs.some((a) => a === 'RemoteDirectory=' + '/root/www') && !deadArgs.some((a) => a.startsWith('RemoteDirectory='))) {
      ok('探路失败时不塞假起始目录(交给 WinSCP 自己探测)');
    } else bad('探路失败仍塞了 RemoteDirectory', JSON.stringify(deadArgs));
    if (/起始目录没能自动确定/.test(String(eDead))) ok('探路失败时状态栏说明原因(不假装成功)');
    else bad('探路失败的状态栏', String(eDead).slice(0, 160));
    // 恢复:后面的用例还要用这条正常会话
    await evaluate(c, `state.tabs.get('${sid}').shellCwd = '/tmp'; true`);

    // 协议=scp:URL 换成 scp://,且不再下发 SFTPRealPath(SCP 会话没有这个概念)
    const nScp = argvFrames().length;
    await evaluate(c, `state.settings.winscpProtocol = 'scp'; openSessionInWinScp('${sid}'); true`);
    await sleep(400);
    const scpArgs = argvFrames().slice(nScp).pop() || [];
    if (IS_WIN) {
      const logTxt = await evaluate(c, `window.api.appLogDump().then(r => (r && r.content) || '')`);
      if (/scp:\/\/admin:\*\*\*@127\.0\.0\.1:/.test(String(logTxt || ''))) ok('设置 SCP 协议后 WinSCP 收到 scp:// 会话 URL(日志脱敏可见)');
      else bad('SCP 协议 → scp:// URL', '日志里没有 scp:// 行');
    } else if (scpArgs[0] === 'scp://admin:admin123@127.0.0.1:' + SSH + '/') ok('设置 SCP 协议后 WinSCP 收到 scp:// 会话 URL');
    else bad('SCP 协议 → scp:// URL', JSON.stringify(scpArgs));
    if (IS_WIN) {
      const logTxt = String(await evaluate(c, `window.api.appLogDump().then(r => (r && r.content) || '')`) || '');
      const scpLine = logLines(logTxt).filter((l) => l.includes('scp://')).slice(-1)[0] || '';
      if (!/SFTPRealPath=off/.test(scpLine) && !/\/log=/.test(scpLine)) ok('SCP 会话不带 SFTPRealPath、不写日志(默认关)');
      else bad('SCP 会话参数不该有 realpath/log', scpLine.slice(0, 160));
    } else {
      if (!scpArgs.includes('SFTPRealPath=off')) ok('SCP 协议不下发 SFTPRealPath(避免误以为生效)');
      else bad('SCP 协议仍下发 SFTPRealPath', JSON.stringify(scpArgs));
      if (!scpArgs.some((a) => a.startsWith('/log='))) ok('SCP 会话同样不写日志(默认关)');
      else bad('SCP 会话不该有 /log=', JSON.stringify(scpArgs));
    }
    await evaluate(c, `state.settings.winscpProtocol = 'sftp'; true`);

    // ---------- ⑦ 标签右键菜单 ----------
    await evaluate(c, `state.winScp.installed = true; true`);
    await evaluate(c, `showTabMenu({ preventDefault: function(){}, clientX: 20, clientY: 20 }, '${sid}'); true`);
    await sleep(200);
    const menuTxt = await evaluate(c, `document.getElementById('ctx-menu').textContent`);
    console.log('DEBUG menu =', JSON.stringify(String(menuTxt).slice(0, 80)), 'hidden=', await evaluate(c, `document.getElementById('ctx-menu').classList.contains('hidden')`));
    if (/用 WinSCP 打开 SFTP/.test(menuTxt)) ok('标签右键菜单有「🪟 用 WinSCP 打开 SFTP」');
    else bad('标签右键菜单有 WinSCP 项', String(menuTxt).slice(0, 120));
    await evaluate(c, `closeCtxMenu('test'); true`);
    await evaluate(c, `state.winScp.installed = false; showTabMenu({ preventDefault: function(){}, clientX: 20, clientY: 20 }, '${sid}'); true`);
    await sleep(200);
    const menuTxt2 = await evaluate(c, `document.getElementById('ctx-menu').textContent`);
    if (!/用 WinSCP/.test(menuTxt2)) ok('没装 WinSCP 时右键菜单不出现该项');
    else bad('没装 WinSCP 时右键菜单不出现该项');
    await evaluate(c, `closeCtxMenu('test'); true`);

    // ---------- 口令/私钥参数直通 ----------
    const before2 = argvFrames().length;
    const r2 = JSON.parse(await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpOpen(${JSON.stringify({
      protocol: 'ssh', host: 'k.example.com', port: 22, username: 'k', password: '', privateKey: '/tmp/polaris-fake-key', passphrase: 'kpp',
    })})))()`));
    await sleep(400);
    const f2 = argvFrames().slice(before2)[0] || [];
    if (IS_WIN) {
      const cmd = String(r2.command || '');
      if (r2.ok && /sftp:\/\/k@k\.example\.com:22/.test(cmd) && !/@[^ ]*:\*\*\*@/.test(cmd)) ok('公钥会话:URL 不带密码');
      else bad('公钥会话:URL 不带密码', cmd.slice(0, 140));
      if (/-privatekey=/.test(cmd) && /-passphrase=\*\*\*/.test(cmd)) ok('私钥路径与口令作为参数传给 WinSCP(口令脱敏)');
      else bad('私钥路径与口令作为参数传给 WinSCP', cmd.slice(0, 160));
    } else {
      if (r2.ok && f2[0] === 'sftp://k@k.example.com:22/') ok('公钥会话:URL 不带密码');
      else bad('公钥会话:URL 不带密码', JSON.stringify(f2));
      if (f2.some((a) => a.startsWith('-privatekey=')) && f2.some((a) => a === '-passphrase=kpp')) ok('私钥路径与口令作为参数传给 WinSCP');
      else bad('私钥路径与口令作为参数传给 WinSCP', JSON.stringify(f2));
    }

    // ---------- 起始目录(RemoteDirectory)直通 ----------
    const beforePath = argvFrames().length;
    const rPath = JSON.parse(await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpOpen(${JSON.stringify({
      protocol: 'ssh', host: 'h.example.com', port: 22, username: 'u', password: 'pw', remotePath: '/srv/my dir',
    })})))()`));
    await sleep(400);
    const fPath = argvFrames().slice(beforePath)[0] || [];
    if (IS_WIN) {
      const cmd = String(rPath.command || '');
      if (rPath.ok && /RemoteDirectory=\/srv\/my dir/.test(cmd)) ok('起始目录原样交给 WinSCP(含空格,脱敏命令可见)');
      else bad('起始目录原样交给 WinSCP', cmd.slice(0, 160));
      if (/SFTPRealPath=off/.test(cmd)) ok('SFTPRealPath=off 仍在(同一 /rawsettings)');
      else bad('SFTPRealPath=off 仍在', cmd.slice(0, 160));
    } else {
      if (rPath.ok && fPath.some((a) => a === 'RemoteDirectory=/srv/my dir')) ok('起始目录原样交给 WinSCP(含空格不拆参)');
      else bad('起始目录原样交给 WinSCP', JSON.stringify(fPath));
      if (fPath.includes('SFTPRealPath=off')) ok('起始目录与 SFTPRealPath=off 同在一个 /rawsettings 里');
      else bad('SFTPRealPath=off 仍在', JSON.stringify(fPath));
    }
    // 渲染层组装 payload:面板/标签/跟踪的 cwd 都能被用作起始目录,相对路径丢弃
    const payload = JSON.parse(await ev(c, `(function(){ var t=state.tabs.get('${sid}'); if (!t) return '{}'; t.shellCwd='/root/www'; return JSON.stringify(winScpPayloadFor('${sid}')); })()`) || '{}');
    if (payload.remotePath === '/root/www') ok('winScpPayloadFor 用跟踪到的 cd 目录作起始目录');
    else bad('winScpPayloadFor 起始目录', JSON.stringify(payload));
    const payloadRel = JSON.parse(await ev(c, `(function(){ var t=state.tabs.get('${sid}'); t.shellCwd='.'; return JSON.stringify(winScpPayloadFor('${sid}')); })()`) || '{}');
    if (payloadRel.remotePath === '') ok('相对路径 / 未知目录不传给 WinSCP(避免它报目录不存在)');
    else bad('相对路径不传', JSON.stringify(payloadRel));
    // 起始目录未知时主进程用 sessionId 自己探路(exec pwd + readdir 校验),所以 payload 必须带 sessionId
    if (payload.sessionId === sid) ok('payload 带 sessionId(起始目录未知时主进程自己探家目录)');
    else bad('payload 带 sessionId', JSON.stringify(payload.sessionId));

    // ---------- ⑧ 跳板机会话 → WinSCP 自己的 SSH 隧道 ----------
    // 跳板机会话的 host 是内网目标,从本机直连必失败;主进程必须把跳板机变成
    // /rawsettings Tunnel=1 … 交出去。这里用 mock SSH 自己当跳板(隧道转发到自身,
    // 真机上是转发到内网目标),验证"跳板信息确实进了 WinSCP 参数且密码被脱敏"。
    const jumpPayload = JSON.parse(await ev(c, `(function(){ var t=state.tabs.get('${sid}'); if (!t) return '{}'; t.session.jump={host:'127.0.0.1',port:${SSH},username:'admin',password:'jump@secret:1'}; return JSON.stringify(winScpPayloadFor('${sid}')); })()`) || '{}');
    if (jumpPayload.jump && jumpPayload.jump.host === '127.0.0.1' && jumpPayload.jump.port === SSH) ok('winScpPayloadFor 把跳板机一起交给主进程');
    else bad('payload 带跳板机', JSON.stringify(jumpPayload.jump));
    const openT = JSON.parse(await ev(c, `(async()=>JSON.stringify(await window.api.winScpOpen(${JSON.stringify({
      sessionId: sid, protocol: 'ssh', host: '127.0.0.1', port: SSH, username: 'admin', password: 'admin123',
      jump: { host: '127.0.0.1', port: SSH, username: 'admin', password: 'jump@secret:1' },
    })})))()`));
    await sleep(400);
    if (openT.ok) ok('带跳板机的会话能拉起 WinSCP(隧道开关被接受)');
    else bad('带跳板机的会话能拉起 WinSCP', String(openT.error || '').slice(0, 140));
    if (IS_WIN) {
      const tlog = logLines(await ev(c, `window.api.appLogDump().then(r => (r && r.content) || '')`)).filter((l) => l.includes('[WINSCP] 已拉起') && l.includes('Tunnel')).slice(-1)[0] || '';
      if (/跳板=127\.0\.0\.1:\d+/.test(tlog)) ok('拉起日志写明经跳板(排障时一眼看出走没走隧道)');
      else bad('拉起日志写跳板', tlog.slice(0, 180));
      if (/Tunnel=1/.test(tlog) && /TunnelHostName=127\.0\.0\.1/.test(tlog)) ok('隧道开关进了 rawsettings');
      else bad('隧道开关进了 rawsettings', tlog.slice(0, 180));
      if (!tlog.includes('jump@secret') && /TunnelPasswordPlain=\*\*\*/.test(tlog)) ok('隧道密码在日志里被脱敏(不落盘/不进面板)');
      else bad('隧道密码被脱敏', tlog.slice(0, 180));
    } else {
      const nT = argvFrames().length;
      await ev(c, `(async()=>{ await window.api.winScpOpen(${JSON.stringify({ sessionId: sid, host: '127.0.0.1', port: SSH, username: 'admin', password: 'admin123', jump: { host: '127.0.0.1', port: SSH, username: 'admin', password: 'jump@secret:1' } })}); return true; })()`);
      await sleep(400);
      const fT = argvFrames().slice(nT).pop() || [];
      if (fT.includes('Tunnel=1') && fT.includes('TunnelHostName=127.0.0.1')) ok('隧道开关进了 argv');
      else bad('隧道开关进了 argv', JSON.stringify(fT));
      if (fT.includes('TunnelPasswordPlain=jump@secret:1')) ok('隧道密码按 WinSCP 明文键传过去(TunnelPasswordPlain)');
      else bad('隧道密码传参', JSON.stringify(fT));
    }
    // 跳板机配置不完整(没密码没私钥)→ 明确失败,绝不静默直连内网目标
    const noAuth = JSON.parse(await ev(c, `(async()=>JSON.stringify(await window.api.winScpOpen(${JSON.stringify({
      sessionId: sid, host: '127.0.0.1', port: SSH, username: 'admin', password: 'admin123',
      jump: { host: '127.0.0.1', port: SSH, username: 'admin' },
    })})))()`));
    if (!noAuth.ok && /隧道/.test(String(noAuth.error || ''))) ok('跳板机没密码/私钥 → 明确报错(不静默直连)');
    else bad('跳板机无认证方式应报错', JSON.stringify(noAuth).slice(0, 160));
    await ev(c, `(function(){ var t=state.tabs.get('${sid}'); if (t) t.session.jump=null; return true; })()`);
    // ---------- 堡垒机复合用户名:凭据不走 URL,改用 -username / -password ----------
    // URL 里的 @ 是 host 分隔符,复合用户名(`用户@协议@账号@资产IP`)要靠 percent-encode
    // 再解回来,现场表现就是"认证失败";显式开关原样进 argv,三层 @ 一个都不用解。
    const beforeWarp = argvFrames().length;
    const rWarp = JSON.parse(await evaluate(c, `(async()=>JSON.stringify(await window.api.winScpOpen(${JSON.stringify({
      protocol: 'ssh', host: 'gw.example.com', port: 2222,
      username: 'jms@ssh@acct@real-host.example', password: 'p@ss:word/1', winscpProtocol: 'sftp',
    })})))()`));
    await sleep(400);
    const fWarp = argvFrames().slice(beforeWarp)[0] || [];
    if (rWarp.ok && fWarp[0] === 'sftp://gw.example.com:2222/') ok('堡垒机:URL 只留网关地址(不把复合用户名塞进 userinfo)');
    else bad('堡垒机 URL 形态', JSON.stringify(fWarp));
    if (fWarp.some((a) => a === '-username=jms@ssh@acct@real-host.example')) ok('堡垒机:复合用户名用 -username 原样传(三个 @ 不编码)');
    else bad('堡垒机 -username', JSON.stringify(fWarp));
    if (fWarp.some((a) => a === '-password=p@ss:word/1')) ok('堡垒机:口令用 -password 原样传(含 : / 也不被 URL 破坏)');
    else bad('堡垒机 -password', JSON.stringify(fWarp));
    if (!fWarp.some((a) => a.startsWith('/log='))) ok('堡垒机同样默认不写 WinSCP 日志(口令不落盘)');
    else bad('堡垒机不该有 /log=', JSON.stringify(fWarp));

    // ---------- H3C 堡垒机:一次性口令不复用,拉起前现申请新的 ----------
    // 现场根因之三:终端连上时已经消费掉那枚 OTP,WinSCP 拿同一枚必然认证失败。
    // 这里用桩替换 mintBastionSftpCreds 验"新凭证被真的用上了"和"申请不到时如实提示"。
    await ev(c, `state.winScp.installed = true; true`);
    const beforeH3c = argvFrames().length;
    const h3cOpen = await evaluate(c, `(async()=>{
      const keep = state.tabs.get('${sid}');
      state.tabs.set('h3c-1', Object.assign({}, keep, { sessionId: 'h3c-1', shellCwd: '',
        session: Object.assign({}, keep.session, {
          host: 'gw.example.com', port: 2222, username: 'acct', password: 'OTP-SPENT',
          h3c: { baseUrl: 'https://bastion.example', dev: 'DEV-1', account: 'acct' }, name: 'edge' }) }));
      window.__realMint = window.mintBastionSftpCreds;
      window.mintBastionSftpCreds = async () => ({ ok: true, host: 'gw2.example.com', port: 2222, username: 'acct', password: 'FRESH-OTP' });
      const r = await window.openSftpEntry('h3c-1');
      return JSON.stringify({ ok: true, st: (document.getElementById('toolbar-status')||{}).textContent || '' });
    })()`);
    await sleep(500);
    const fH3c = argvFrames().slice(beforeH3c)[0] || [];
    if (String(fH3c[0] || '').includes('@gw2.example.com:2222/')) ok('H3C:用现申请的网关地址拉起(不是老会话里的)');
    else bad('H3C 新网关地址', JSON.stringify(fH3c));
    // 普通用户名(acct)走 URL userinfo 口径,口令在 URL 里;复合用户名才走 -password=
    if (fH3c.join(' ').includes('FRESH-OTP') && !fH3c.join(' ').includes('OTP-SPENT')) {
      ok('H3C:用现申请的一次性口令(不复用终端那枚已被消费的)');
    } else bad('H3C 口令复用', JSON.stringify(fH3c));

    // 申请失败:仍拉起(老凭证),但状态栏必须说清楚,不能假装成功
    const beforeH3cFail = argvFrames().length;
    const h3cFail = await evaluate(c, `(async()=>{
      window.mintBastionSftpCreds = async () => ({ ok: false, error: '堡垒机登录已失效,请先在控制台重新登录' });
      const r = await window.openSftpEntry('h3c-1');
      return JSON.stringify({ st: (document.getElementById('toolbar-status')||{}).textContent || '' });
    })()`);
    await sleep(500);
    const fH3cFail = argvFrames().slice(beforeH3cFail)[0] || [];
    if (fH3cFail.length) ok('H3C 申请不到新凭证时仍拉起(老凭证兜底)');
    else bad('H3C 申请失败仍该拉起', JSON.stringify(fH3cFail));
    if (/堡垒机登录已失效/.test(String(h3cFail))) ok('H3C 申请失败时状态栏说明原因');
    else bad('H3C 申请失败状态栏', String(h3cFail).slice(0, 160));
    await evaluate(c, `state.tabs.delete('h3c-1'); window.mintBastionSftpCreds = window.__realMint; true`);

    // 走渲染层自己的入口(标签右键菜单/按钮调的就是它),返回值 + 状态栏文案一起验
    await ev(c, `state.winScp.installed = true; true`);
    const open2 = await ev(c, `(async()=>{ const r = await openSessionInWinScp('${sid}'); return JSON.stringify({ ok: !!r, st: (document.getElementById('toolbar-status')||{}).textContent || '' }); })()`);
    const o2 = JSON.parse(open2 === 'TIMEOUT' ? '{"ok":false,"st":"TIMEOUT"}' : open2);
    if (o2.ok && /已用 WinSCP 打开/.test(o2.st)) ok('渲染层入口成功 + 状态栏「已用 WinSCP 打开…」');
    else bad('渲染层入口成功 + 状态栏反馈', open2);
  } catch (e) {
    failed++; console.error('  ✗ 异常: ' + (e && e.message));
    console.error(e);
  } finally {
    try { killTree(appProc); } catch { /* ignore */ }
    if (!process.env.KEEP) { try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* ignore */ } } else console.error('KEEP DIR: ' + DIR);
    console.log(`\n结果: ${passed} 通过, ${failed} 失败\n`);
    process.exit(failed ? 1 : 0);
  }
})();
