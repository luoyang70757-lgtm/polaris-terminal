#!/usr/bin/env node
/**
 * verify-autopw-guard.js — 自动填充密码的"该不该发"守卫（纯 Node，不启 Electron）
 *
 * 背景（现场日志 2026-11-21，long_text_2151C624 那份）：
 *   ① 同一台机（100.38.35.x）15:13:04~15:13:48 连续 5 次: 连上 → AUTOFILL 发 16 位密码 → 2 秒后 closed。
 *      服务端每次都说密码不对，而 Polaris 每次重连都**再发一遍**，没有任何熔断。
 *      在 RHEL/CentOS 上反复密码错会触发 pam_faillock，账号被锁 15 分钟（最坏的现场后果）。
 *   ② 15:17:26 与 15:18:10 用户**手打** `su - root`：远端回 `Password:`，AUTOFILL 把 manager 的
 *      **登录密码**发了出去 → `su: Authentication failure`（root 密码根本没被用上）。
 *      菜单「🔐 切换 root」有 suPending 保护，手打没有 → 这是同一功能的两条路不一致。
 *   ③ 两个自动填充分支（AUTOFILL / SUAUTO）共用 t.autoPwDec 做 stream 解码：
 *      先解码的消费掉流状态，后解码的拿到空串 → su 密码"有时发不出去"。
 *
 * 断言来源：从 src/renderer.js 切 `AUTO-PASSWORD-GUARD:BEGIN … END` 纯逻辑区块直接 eval
 * （**移动/改名这段会明确报错**），再加结构性断言（守卫真的接线在发送前、解码只做一次、
 * 命令行进 lastCmd、suPending 有超时、剪贴板走主进程）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;
function ok(msg) { passed++; console.log('  ✓ ' + msg); }
function bad(msg, detail) { failed++; console.log('  ✗ ' + msg + (detail !== undefined ? ' → ' + JSON.stringify(detail) : '')); }

const RENDERER = path.join(__dirname, 'src', 'renderer.js');
const src = fs.readFileSync(RENDERER, 'utf8');

console.log('\n=== 自动填充密码守卫（AUTO-PASSWORD-GUARD） ===\n');

// ① 区块可切出且是纯逻辑
const blockRe = /\/\/ ===== AUTO-PASSWORD-GUARD:BEGIN[\s\S]*?\n([\s\S]*?)\/\/ ===== AUTO-PASSWORD-GUARD:END =====/;
const m = blockRe.exec(src);
let api = null;
if (!m) {
  bad('renderer.js 里找不到 AUTO-PASSWORD-GUARD:BEGIN/END 区块标记（校验脚本依赖这段纯逻辑，请勿移动/改名）');
} else {
  const block = m[1];
  try {
    api = new Function(block + `
    return { AUTO_PW_MAX_SENDS, AUTO_PW_MAX_FAILS, SU_MAX_FAILS, promptOwnerIsSu, isPasswordPromptTail, authFailedText, authFailScope, autoFillVerdict, suAutoVerdict, autoFillSkipHint, suSkipHint };`)();
    ok('AUTO-PASSWORD-GUARD 区块可独立 eval（纯逻辑，不依赖 window/state/document）');
  } catch (e) {
    bad('AUTO-PASSWORD-GUARD 区块 eval 失败', e.message);
  }
  const code = block.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  if (/window\.|document\.|state\.|setStatus\(|sshWrite\(/.test(code)) bad('守卫区块里混进了 UI/发送依赖（必须保持纯函数）');
  else ok('守卫只在做判定（不直接发密码、不碰 UI）');
}

if (api) {
  // ② su 语境识别（现场两条真实命令 + 常见变体 + 反例）
  const suYes = ['su', 'su -', 'su - root', '  su - root ', '/bin/su - root', '/usr/bin/su', 'sudo su -', 'sudo -u root /bin/su -'];
  const suNo = ['', null, undefined, 'sudo -i', 'sudo apt update', 'sudoku', 'ls -l /root', 'echo su', 'passwd', 'ssh su@host', 'sudu su'];
  let allYes = true;
  for (const c of suYes) if (!api.promptOwnerIsSu(c)) { allYes = false; bad(`promptOwnerIsSu(${JSON.stringify(c)}) 应为 true`); }
  if (allYes) ok(`su 语境识别：${suYes.length} 种写法（su / su - root / sudo su - / /bin/su …）全部命中`);
  let allNo = true;
  for (const c of suNo) if (api.promptOwnerIsSu(c)) { allNo = false; bad(`promptOwnerIsSu(${JSON.stringify(c)}) 应为 false（不能把登录密码拦下来）`); }
  if (allNo) ok(`非 su 语境：${suNo.length} 种（sudo -i / sudoku / passwd / echo su …）都不误判`);

  // ③ 认证失败文案识别（现场真实输出 + 常见变体）
  const failYes = ['su: Authentication failure', 'Sorry, try again.', 'Permission denied, please try again.',
    'incorrect password', 'Authentication token manipulation error', 'Too many authentication failures',
    'su: 拒绝权限', 'su: 鉴定故障', '认证失败', '密码不正确'];
  const failNo = ['Last login: Fri Nov 21 13:48:47', 'password changed successfully', '', 'Password: ', 'root@host:~#'];
  let fy = true;
  for (const s of failYes) if (!api.authFailedText(s)) { fy = false; bad(`authFailedText(${JSON.stringify(s)}) 应为 true`); }
  if (fy) ok(`认证失败识别：${failYes.length} 种文案（含现场那条 "su: Authentication failure"）全部命中`);
  let fn = true;
  for (const s of failNo) if (api.authFailedText(s)) { fn = false; bad(`authFailedText(${JSON.stringify(s)}) 应为 false（提示本身不是失败）`); }
  if (fn) ok(`非失败文案：${failNo.length} 种（登录 banner / 成功提示 / 空串）都不误判`);

  // ③b 密码提示识别(中文 locale 的 su/sudo 输出「密码：」;现场 Windows 版连中文 Linux 目标机 su - root 就是它)
  const promptYes = ['Password: ', 'password:', 'Passwd:', 'Password for root:', '密码：', '密码:', '口令：',
    '[sudo] manager 的密码：', '请输入密码：', 'su - root\r\n密码：', 'su: 密码:'];
  const promptNo = ['Last login: Fri Nov 21 13:48:47', 'root@host:~# ', 'Password: wrong', '', '修改密码：成功'];
  let py = true;
  for (const s of promptYes) if (!api.isPasswordPromptTail(s)) { py = false; bad(`isPasswordPromptTail(${JSON.stringify(s)}) 应为 true`); }
  if (py) ok(`密码提示识别：${promptYes.length} 种（英文 Password: + 中文「密码：」「口令：」「sudo 的密码：」）全部命中`);
  let pn = true;
  for (const s of promptNo) if (api.isPasswordPromptTail(s)) { pn = false; bad(`isPasswordPromptTail(${JSON.stringify(s)}) 应为 false（不是提示结尾）`); }
  if (pn) ok(`非提示结尾：${promptNo.length} 种（banner/提示符/空串）都不误判`);

  // ④ 发送判定：su / 熔断 / 次数上限 / 正常
  const v1 = api.autoFillVerdict({ lastCmd: 'su - root' });
  if (v1.send === false && v1.reason === 'su') ok('手打 `su - root` → 不发登录密码（reason=su）');
  else bad('手打 su 时不该发登录密码', v1);
  const v2 = api.autoFillVerdict({ blocked: true });
  if (v2.send === false && v2.reason === 'blocked') ok('认证失败熔断后 → 一律不发（reason=blocked）');
  else bad('熔断后不该再发', v2);
  const v3 = api.autoFillVerdict({ sends: api.AUTO_PW_MAX_SENDS });
  if (v3.send === false && v3.reason === 'capped') ok(`本次连接已发 ${api.AUTO_PW_MAX_SENDS} 次 → 停手（reason=capped）`);
  else bad('发够次数后不该再发', v3);
  const v4 = api.autoFillVerdict({ lastCmd: 'docker ps', sends: 0 });
  if (v4.send === true && v4.reason === 'ok') ok('普通命令后的 Password: 提示 → 照常自动填充（不影响原来的二级认证场景）');
  else bad('正常场景应继续自动填充', v4);
  // su 侧熔断(现场:30 秒内点 6 次「切换 root」= 6 连发错 root 密码;多账号后按目标用户分别记账)
  const s1 = api.suAutoVerdict({ fails: 0 });
  const s2 = api.suAutoVerdict({ fails: api.SU_MAX_FAILS });
  const s3 = api.suAutoVerdict({ blocked: true });
  if (s1.send === true && s2.send === false && s3.send === false) ok(`su 密码被拒 ${api.SU_MAX_FAILS} 次后 / 已熔断 → 不再自动发送（只允许手动输入）`);
  else bad('su 侧熔断判定不对', { s1, s2, s3 });
  // 失败文案要分得清是谁的密码错了:su 的错不能把登录密码的自动填充也熔断
  const sc = [['su: Authentication failure', 'su'], ['# su: Authentication failure', 'su'],
    ['su: 拒绝权限', 'su'], ['su: 鉴定故障', 'su'],
    ['Authentication failure', 'other'], ['Sorry, try again.', 'other'], ['Last login: Fri', 'none'], ['', 'none']];
  let scOk = true;
  for (const [txt, want] of sc) if (api.authFailScope(txt) !== want) { scOk = false; bad(`authFailScope(${JSON.stringify(txt)}) 应为 ${want}`, api.authFailScope(txt)); }
  if (scOk) ok(`失败归属分流：${sc.length} 种（su 的错只扣该目标账号 / 其它扣登录密码 / 非失败不扣）`);
  if (api.suSkipHint('blocked') && api.suSkipHint('ok') === '') ok('su 密码熔断有人话提示（含 pam_faillock 风险说明）');
  else bad('su 熔断提示缺失');

  const v5 = api.autoFillVerdict();
  if (v5.send === true) ok('参数缺失时按"正常发送"处理（不因为状态不全就静默失灵）');
  else bad('缺参数时应回落为发送', v5);
  if (api.AUTO_PW_MAX_SENDS >= 1 && api.AUTO_PW_MAX_SENDS <= 3) ok(`单次连接发送上限 = ${api.AUTO_PW_MAX_SENDS}（>0 保住正常场景, ≤3 防锁号）`);
  else bad('发送上限取值不合理', api.AUTO_PW_MAX_SENDS);
  if (api.AUTO_PW_MAX_FAILS >= 2) ok(`认证失败熔断阈值 = ${api.AUTO_PW_MAX_FAILS} 次（≥2:第一次给重试机会,第二次必定停手）`);
  else bad('熔断阈值不合理（1 会让正常重试失效）', api.AUTO_PW_MAX_FAILS);
  if (api.autoFillSkipHint('su') && api.autoFillSkipHint('blocked') && api.autoFillSkipHint('capped') && api.autoFillSkipHint('ok') === '') {
    ok('跳过原因都有人话提示（su / blocked / capped），未知原因不弹提示');
  } else bad('跳过原因的提示文案不全');
}

// ⑤ 结构性断言：守卫真的接在发送之前
const filler = src.slice(src.indexOf('// ===== AUTO-PASSWORD-GUARD:END ====='));
const autoFillAt = filler.indexOf("dlog('AUTOFILL'");
const verdictAt = filler.indexOf('autoFillVerdict({');
if (verdictAt >= 0 && verdictAt < autoFillAt) ok('接线：AUTOFILL 发送前先过 autoFillVerdict()（不是先发后判断）');
else bad('AUTOFILL 没有在发送前调用 autoFillVerdict()');

if (/const verdict = autoFillVerdict\(\{ blocked: t\.autoPwBlocked, sends: t\.autoPwSends, lastCmd: t\.lastCmd \}\)/.test(filler)) {
  ok('接线：判定用的是本标签的熔断态 / 本次连接计数 / 上一条命令');
} else bad('AUTOFILL 判定没有带上 blocked/sends/lastCmd');

if (/const failScope = authFailScope\(plain\)/.test(filler) && /t\.autoPwFails >= AUTO_PW_MAX_FAILS/.test(filler) && /t\.suFails >= SU_MAX_FAILS/.test(filler)) {
  ok('接线：输出里出现认证失败文案 → 按 su/其它分流计数,到阈值各自熔断');
} else bad('认证失败没有接进熔断');

// ⑥ 解码只做一次（两个分支共用）:否则 SUAUTO 会拿到空串
const decodeUse = (filler.match(/decodePromptChunk\(\)/g) || []).length;
if (/const decodePromptChunk = \(\) => \{/.test(filler) && decodeUse >= 2) {
  ok(`解码只做一次：AUTOFILL 与 SUAUTO 都走 decodePromptChunk()（${decodeUse} 处调用）`);
} else bad('AUTOFILL/SUAUTO 仍在各自解码（后解码的会拿到空串）', decodeUse);
if (/const raw = typeof data === 'string' \? data : \(t\.autoPwDec/.test(filler)) {
  bad('还有分支直接用 t.autoPwDec 解码（绕过了 decodePromptChunk）');
} else ok('没有旁路解码（全部经过 decodePromptChunk）');

// ⑦ 手打 su：按目标用户选密码（root → su_password；其他账号 → 自己的 suPassword）
if (/if \(!t\.suAutoPw && !t\.suPending && !t\.suAutoPassSent && t\.session &&\s*\n?\s*promptOwnerIsSu\(t\.lastCmd\)\)/.test(filler) &&
    /const typedUser = parseSuTargetName\(t\.lastCmd\)/.test(filler) &&
    /suTargetPassword\(typedTarget\)/.test(filler)) {
  ok('手打 `su` 时：按目标用户选密码（root → su_password/root 账号；其他账号 → 自己的 suPassword），绝不发当前登录密码');
} else bad('手打 su 没有按目标用户接管密码');
if (/非 su 语境,丢弃已武装的 su 密码/.test(filler)) ok('su 密码只在 su 语境发送（避免误发给 sudo/passwd）');
else bad('没有"非 su 语境丢弃 su 密码"的保护');

// ⑧ 状态字段与生命周期
const full = src;
if (/lastCmd: '',/.test(full) && /tab\.lastCmd = String\(effectiveCmd \|\| ''\)/.test(full)) {
  ok('tab.lastCmd 在 tab 初始化 + 回车提交处都维护了（含 ↑ 历史还原的 effectiveCmd）');
} else bad('tab.lastCmd 没有接线（守卫永远看不到刚敲的命令）');
if (/tab\.autoPwSends = 0;/.test(full) && /tab\.suPendingTimer = null;/.test(full)) {
  ok('每次连接重置本次预算（autoPwSends / suPendingTimer），熔断态 autoPwBlocked 保留');
} else bad('每次连接没有重置自动填充预算');
if (/tab\.suPendingTimer = setTimeout\(\(\) => \{/.test(full) && /5s 内没等到 su 的密码提示/.test(full)) {
  ok('suPending 有兜超时：su 命令没执行/提示被吞时不会永久抑制自动填充');
} else bad('suPending 没有超时复位（提示不来会永久抑制 AUTOFILL）');

// ⑨ 剪贴板:渲染进程不再直接读(现场日志里的 Electron 弃用警告)
const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
if (/readClipboard: \(\) => clipboard\.readText\(\)/.test(preload)) bad('preload 里仍在直接 clipboard.readText()（Electron 43 弃用警告会复现）');
else if (/readClipboard: \(\) => ipcRenderer\.sendSync\('app:clipboard-read'\)/.test(preload)) ok('剪贴板读取改走主进程（app:clipboard-read，消除弃用警告）');
else bad('readClipboard 实现既不是旧的也不是新的（检查一下）');
if (/ipcMain\.on\('app:clipboard-read'/.test(mainSrc)) ok('主进程注册了 app:clipboard-read 同步通道');
else bad('主进程没有 app:clipboard-read 通道（preload 调用会拿不到值）');

// ⑩ 失败连接必须回收(现场 5 次 handshake 超时 = 5 个半开 Client)
const sshc = fs.readFileSync(path.join(__dirname, 'lib', 'ssh-client.js'), 'utf8');
const endOnErr = (sshc.match(/conn\.on\('error', \(err\) => \{ try \{ conn\.end\(\); \}/g) || []).length;
if (endOnErr >= 2) ok(`lib/ssh-client.js：connect/connectRaw 失败都 conn.end()（${endOnErr} 处，不再留半开连接）`);
else bad('lib/ssh-client.js 失败时没有关连接（僵尸 Client 会迟到 emit error 打到新会话）', endOnErr);
if (/if \(!sshSessions\.has\(sessionId\)\) return;\s*\n\s*broadcast\('ssh:status', sessionId, \{ status: 'error'/.test(mainSrc)) {
  ok('main.js：conn error 有 presence guard（旧连接的错误不会算到新会话头上）');
} else bad('main.js 的 conn.on(\'error\') 缺 presence guard');

console.log(`\n结果: ${passed} 通过, ${failed} 失败\n`);
process.exit(failed ? 1 : 0);
