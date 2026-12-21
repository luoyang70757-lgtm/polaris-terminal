'use strict';
/**
 * verify-session-accounts.js — 一个连接保存多个账号
 *
 * 纯 Node 跑(不起 Electron):
 *   ① 切 renderer.js 的 SESSION-ACCOUNTS 纯逻辑区块 eval(账号清洗/默认账号/选择/合并);
 *   ② 用 node:sqlite 造一个**没有 accounts 列**的老库,deserialize 进 session-store:
 *      自动补列、create/update/importMany 全链路、部分更新不覆盖其他字段;
 *   ③ 源码接线断言:session-ipc 加密/解密、renderer 连接前解析账号、弹窗/选择框 UI、
 *      xlsx 只导默认账号、改颜色/存 root 密码必须走部分更新(别拿当前账号覆盖默认账号)。
 *
 * 运行:node verify-session-accounts.js
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { createStore } = require('./lib/session-store');

let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const eq = (got, want, n) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) ok(n); else bad(n, `期望 ${b},实际 ${a}`);
};
const head = (t) => console.log(`\n— ${t} —`);

// ---- 切 renderer 的纯逻辑区块 ----
const rendererSrc = fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8');
const m = rendererSrc.match(/\/\/ ===== SESSION-ACCOUNTS:BEGIN =====([\s\S]*?)\/\/ ===== SESSION-ACCOUNTS:END =====/);
if (!m) {
  console.error('  ✗ 找不到 SESSION-ACCOUNTS 区块(marker 被改动?)');
  process.exit(1);
}
const acc = new Function(`${m[1]}
  return { normalizeAccounts, accountOptionsFor, pickAccountOption, applyAccountToSession, suTargetOptions, suTargetPassword, suCommandFor, parseSuTargetName };`)();

console.log('\n=== 一个连接多套登录账号 ===');

head('① 纯逻辑:账号清洗');
eq(acc.normalizeAccounts(null), [], '非数组 → 空清单');
eq(acc.normalizeAccounts([null, 'x', 123]), [], '非对象条目被丢弃');
eq(acc.normalizeAccounts([{ id: 'a', username: ' root ', label: ' 运维 ', password: ' p@ss ' }]),
  [{ id: 'a', label: '运维', username: 'root', password: ' p@ss ', suPassword: '', privateKey: '', passphrase: '' }],
  '用户名/备注 trim,密码原样(空格可能是密码的一部分)');
eq(acc.normalizeAccounts([{ username: 'root' }, { username: '  ' }, { password: 'x' }]).length, 1, '用户名为空的账号跳过');
eq(acc.normalizeAccounts([{ username: 'a' }, { username: 'b' }]).map((x) => x.id), ['acc1', 'acc2'], '缺 id 时按序号补(稳定)');
eq(acc.normalizeAccounts([{ id: 'dup', username: 'a' }, { id: 'dup', username: 'b' }]).map((x) => x.username), ['a'], '重复 id 只留第一条');
eq(acc.normalizeAccounts(Array.from({ length: 25 }, (_, i) => ({ id: 'i' + i, username: 'u' + i }))).length, 20, '上限 20 个(防弹窗刷爆)');
eq(acc.normalizeAccounts([{ id: 'k', username: 'u', private_key: '/tmp/id_rsa', passphrase: 'pp' }])[0].privateKey, '/tmp/id_rsa', '兼容 private_key(未来/导入数据)');

eq(acc.normalizeAccounts([{ id: 's1', username: 'ops', suPassword: ' sp@ce ' }, { id: 's2', username: 'root', su_password: 'legacy' }]),
  [{ id: 's1', label: '', username: 'ops', password: '', suPassword: ' sp@ce ', privateKey: '', passphrase: '' },
   { id: 's2', label: '', username: 'root', password: '', suPassword: 'legacy', privateKey: '', passphrase: '' }],
  'suPassword/su_password 归一(密码原样,不 trim)');

head('② 纯逻辑:su 目标/密码/安全构造');
const suSess = { username: 'manager', password: 'login-pw', su_password: 'root-saved', accounts: [
  { id: 'a1', username: 'root', password: 'root-login' },
  { id: 'a2', username: 'ops', password: 'ops-login', suPassword: 'ops-su' },
] };
const suOpts = acc.suTargetOptions(suSess, { username: 'manager', password: 'login-pw' }, '__default__');
eq(suOpts.length, 3, 'root 永远在 + 默认账号 + 其他账号(名为 root 的账号不重复出现)');
eq([suOpts[0].username, suOpts[0].suPassword, suOpts[0].isRoot, suOpts[0].sourceAccountId], ['root', 'root-saved', true, 'a1'], 'root 优先用会话 su_password');
eq([suOpts[1].username, suOpts[1].sourceAccountId, suOpts[1].isCurrent], ['manager', '__default__', true], '默认账号也可 su 切回,并标记当前');
eq([suOpts[2].username, suOpts[2].suPassword, suOpts[2].sourceAccountId, suOpts[2].isCurrent], ['ops', 'ops-su', 'a2', false], '其他账号优先自己的 suPassword');
eq(acc.suTargetOptions({ username: 'root', password: 'rp', accounts: [] }, { username: 'root', password: 'rp' }, '__default__')[0].isCurrent, true, '当前就是 root 时标记 isCurrent');
eq([acc.suTargetPassword({ suPassword: 's', password: 'p' }), acc.suTargetPassword({ suPassword: '', password: 'p' }), acc.suTargetPassword(null)],
  ['s', 'p', ''], 'suTargetPassword: suPassword > 登录密码(空则空)');
eq([acc.suCommandFor('root'), acc.suCommandFor('john.doe-1'), acc.suCommandFor('a b'), acc.suCommandFor("o'brien")],
  ['su - root', 'su - john.doe-1', "su - 'a b'", "su - 'o'" + String.fromCharCode(92) + "''brien'"], 'suCommandFor: 普通名原样/特殊名单引号转义');
eq([acc.suCommandFor(''), acc.suCommandFor('-root'), acc.suCommandFor('a' + String.fromCharCode(10) + 'b'), acc.suCommandFor('a' + String.fromCharCode(0) + 'b')],
  ['', '', '', ''], 'suCommandFor: 空/前导 -/控制字符一律拒绝(防注入)');
eq([acc.parseSuTargetName('su'), acc.parseSuTargetName('su - root'), acc.parseSuTargetName("su - 'john doe'"),
    acc.parseSuTargetName('sudo su - ops'), acc.parseSuTargetName('/usr/bin/su --shell /bin/sh ops'),
    acc.parseSuTargetName('sudo -u root /bin/su -')],
  ['root', 'root', 'john doe', 'ops', 'ops', 'root'], 'parseSuTargetName: 手敲 su 的目标识别(选项/引号/路径)');
eq([acc.parseSuTargetName('sudo -i'), acc.parseSuTargetName('echo su'), acc.parseSuTargetName('')], ['', '', ''], 'parseSuTargetName: 非 su 命令不误判');

head('③ 纯逻辑:默认账号 + 选择 + 合并');
const opts = acc.accountOptionsFor(
  { id: 7, username: 'active', password: 'activepw', accounts: [{ id: 'b', label: '备份', username: 'backup', password: 'bpw' }] },
  { username: 'default', password: 'dpw' }
);
eq(opts.length, 2, '默认账号 + 1 个其他账号');
eq([opts[0].id, opts[0].username, opts[0].password, opts[0].isDefault], ['__default__', 'default', 'dpw', true], '默认账号取 defaultCreds(不是 tab.session 的当前账号)');
eq([opts[1].id, opts[1].isDefault], ['b', false], '其他账号保留 id 且 isDefault=false');
eq(acc.pickAccountOption(opts, 'b', '__default__').id, 'b', '显式指定优先');
eq(acc.pickAccountOption(opts, '', 'b').id, 'b', '未指定 → 上次记住的');
eq(acc.pickAccountOption(opts, '', '').id, '__default__', '都没有 → 默认账号');
eq(acc.pickAccountOption(opts, 'gone', 'gone2').id, '__default__', '记住的账号已被删 → 回落默认(不报错)');
const base = { id: 7, username: 'default', password: 'dpw', private_key: '/k', passphrase: 'kp', accounts: opts.slice(1) };
const merged = acc.applyAccountToSession(base, opts[1]);
eq([merged.username, merged.password], ['backup', 'bpw'], '合并当前账号凭据');
eq([merged.private_key, merged.passphrase], ['/k', 'kp'], '账号没配私钥 → 沿用连接级私钥');
eq([base.username, base.password], ['default', 'dpw'], '不改原 session 对象(默认账号不被污染)');
eq(acc.applyAccountToSession(Object.assign({}, base, { accounts: [] }), null).username, 'default', '没有账号 → 原样返回');

// ---- 造老库:sessions 没有 accounts 列 ----
function legacyStore() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    parent_id INTEGER DEFAULT NULL,
    is_prod INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER DEFAULT 22,
    username TEXT NOT NULL,
    password TEXT DEFAULT '',
    private_key TEXT DEFAULT '',
    passphrase TEXT DEFAULT '',
    encoding TEXT DEFAULT 'utf8',
    protocol TEXT DEFAULT 'ssh',
    group_id INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.prepare('INSERT INTO groups (name, parent_id) VALUES (?, ?)').run('默认分组', null);
  db.prepare("INSERT INTO sessions (name, host, port, username, password) VALUES ('老会话', 'real-host.example', 22, 'root', 'old')").run();
  const bytes = db.serialize();
  db.close();
  return createStore(bytes);
}

head('④ 存储:老库迁移 + 多账号全链路');
try {
  const store = legacyStore();
  const legacy = store.list()[0];
  eq(legacy.accounts, '', '老库自动补 accounts 列(老会话空字符串)');
  eq(legacy.username, 'root', '老会话默认账号原样保留');

  const id = store.create({
    name: '多账号机', host: 'multi.example', port: 22, username: 'default',
    password: 'dpw', privateKey: '/k', passphrase: 'kp',
    accounts: 'ENC_ACCOUNTS', suPassword: 'ENC_SU', groupId: legacy.group_id,
    tagColor: 'red', protocol: 'ssh', onConnect: 'echo hi', jump: '{"host":"j"}',
  });
  let row = store.get(id);
  eq([row.username, row.accounts, row.su_password], ['default', 'ENC_ACCOUNTS', 'ENC_SU'], 'create: 默认账号与其他账号/root 密码同列保存');

  // 部分更新:改颜色不能碰别的字段
  store.update(id, { tagColor: 'green' });
  row = store.get(id);
  eq([row.tag_color, row.username, row.accounts, row.su_password], ['green', 'default', 'ENC_ACCOUNTS', 'ENC_SU'],
    '只改 tagColor → 账号/root 密码不丢(旧版整行覆盖会把它们清空)');
  // 只存 root 密码:不能把当前账号写进默认账号
  store.update(id, { suPassword: 'ENC_SU2' });
  row = store.get(id);
  eq([row.username, row.password, row.su_password, row.private_key], ['default', 'dpw', 'ENC_SU2', '/k'],
    '只改 suPassword → 默认账号/私钥保持');
  // 只改名字:分组与其他配置都不动
  store.update(id, { name: '多账号机(改名)' });
  row = store.get(id);
  eq([row.group_id, row.accounts, row.protocol, row.on_connect], [legacy.group_id, 'ENC_ACCOUNTS', 'ssh', 'echo hi'],
    '只改 name → 分组/账号/协议/登录宏全保留');
  // 明确传 groupId:null = 移回「默认分组」(产品既有语义,不是被清空)
  store.update(id, { groupId: null });
  eq(store.get(id).group_id, legacy.group_id, 'groupId:null → 移回默认分组(保留语义)');
  eq(store.get(id).accounts, 'ENC_ACCOUNTS', '移分组不影响账号');
  // 显式传 accounts(空数组也要能清空)
  store.update(id, { accounts: 'ENC_EMPTY' });
  eq(store.get(id).accounts, 'ENC_EMPTY', '显式传 accounts → 覆盖');
  // 显式空密码仍能清空(前端表单保存走全量字段)
  store.update(id, { password: '' });
  eq(store.get(id).password, '', '显式传空密码 → 清空(表单保存语义不变)');
  // 名字/主机不传时保持
  store.update(id, { tagColor: '' });
  eq([store.get(id).name, store.get(id).host], ['多账号机(改名)', 'multi.example'], '未传 name/host 时保持原值');

  // importMany 带 accounts(批量导入/未来扩展)
  const imported = store.importMany([{
    name: '导入机', host: 'imp.example', port: 22, username: 'u',
    password: 'p', accounts: 'ENC_IMPORT', groupId: null,
  }]);
  eq(imported.length, 1, 'importMany 成功');
  eq(store.list().find((x) => x.name === '导入机').accounts, 'ENC_IMPORT', 'importMany 保存 accounts');

  // 老会话单账号:update 不传 accounts 时保持空字符串(不是 undefined)
  store.update(legacy.id, { tagColor: 'blue' });
  eq(store.get(legacy.id).accounts, '', '老单账号会话:部分更新后仍是空字符串');

  // 更新不存在的会话 → 明确报错(不静默成功)
  let threw = false;
  try { store.update(999999, { tagColor: 'red' }); } catch { threw = true; }
  eq(threw, true, 'update 不存在的 id → 抛错');
} catch (err) {
  bad('存储链路异常', err.message);
}

head('⑤ 源码接线');
const ipc = fs.readFileSync(path.join(__dirname, 'lib/session-ipc.js'), 'utf8');
const storeSrc = fs.readFileSync(path.join(__dirname, 'lib/session-store.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'src/index.html'), 'utf8');
const xlsx = fs.readFileSync(path.join(__dirname, 'lib/sessions-xlsx.js'), 'utf8');
const has = (src, re, n) => { if (re.test(src)) ok(n); else bad(n); };

has(ipc, /unpackAccountsDetailed\(x\.accounts\)[\s\S]*?accounts:\s*accounts\.list/, 'sessions:list 解密并解析 accounts');
has(ipc, /function packAccounts\(list\)[\s\S]*?crypto\.encrypt\(JSON\.stringify/, 'accounts 整段 encrypt(JSON) 入库');
has(ipc, /accounts = s\.accounts === undefined \? cur\.accounts : packAccounts\(s\.accounts\)/, 'sessions:update:未传 accounts 保留原值');
has(ipc, /password = s\.password === undefined \? cur\.password/, 'sessions:update:未传密码保留密文');
has(storeSrc, /ensureCol\('sessions', 'accounts'/, 'session-store:ensureCol 幂等补 accounts 列');
has(storeSrc, /s\.accounts !== undefined \? \(s\.accounts \|\| ''\) : \(cur\.accounts/, 'session-store.update 也按「给了才改」');
has(rendererSrc, /const account = await resolveConnectAccount\(session, opts, defaultCreds, background\)/, '连接前解析账号(多账号才弹选择框)');
has(rendererSrc, /session = applyAccountToSession\(session, account\)/, '连接用选中账号(不改会话默认账号)');
has(rendererSrc, /defaultCreds,            \/\/ 会话默认账号/, 'tab 保存 defaultCreds(回写默认账号用)');
has(rendererSrc, /activeAccountId: account\.id/, 'tab 记住当前账号(重连/复制沿用)');
has(rendererSrc, /accountId: t\.activeAccountId, defaultCreds: t\.defaultCreds, skipAccountPicker: true/, '重连/复制不重新弹选择框');
has(rendererSrc, /function switchAccountReconnect/, '标签右键可换账号重连');
has(rendererSrc, /updateSession\(s\.id, \{ tagColor: color \}\)/, '改标签颜色只写 tagColor(不覆盖默认账号)');
has(rendererSrc, /updateSession\(session\.id, \{ suPassword: pw \}\)/, '保存 root 密码只写 suPassword');
has(rendererSrc, /accounts: collectAccountRows\(\)/, '会话表单保存账号列表');
has(rendererSrc, /renderAccountRows\(session \? session\.accounts : \[\]\)/, '编辑会话时回填账号列表');
has(rendererSrc, /accounts: s\.accounts \|\| \[\],\s+\/\/ 其他登录账号/, '克隆会话复制其他账号');
has(html, /id="f-accounts-list"/, '会话弹窗有账号列表容器');
has(html, /id="f-account-add"/, '会话弹窗有「＋ 添加」按钮');
has(html, /id="account-picker-modal"/, '连接账号选择框存在');
has(html, /id="acct-pick-remember"/, '选择框有「记住这台主机的选择」');
has(xlsx, /其他账号.*不会导出/, 'xlsx 说明表写明其他账号不导出');
if (!/accounts/.test(xlsx)) ok('xlsx 导出结构不包含其他账号(只导默认账号)');
else bad('xlsx 导出不应读取 accounts');

has(html, /id="su-pick-modal"/, '`#su-pick-modal` 切换账号弹窗存在');
has(html, /id="su-pick-list"/, '切换账号弹窗有目标列表');
has(rendererSrc, /function pickSuTarget/, 'su 目标选择器已接线');
has(rendererSrc, /switchAccountViaSu\(state\.activeSessionId\)/, '命令面板含「切换账号(su)」');
has(rendererSrc, /切换账号（su）…/, '标签右键菜单含 su 切换账号');
has(rendererSrc, /function saveAccountSuPassword/, '账号自己的 su 密码保存到 accounts(加密列)');
has(rendererSrc, /function switchToUser\(sessionId, target\)[\s\S]*?suCommandFor\(username\)/, '切换账号统一走 switchToUser + suCommandFor(安全构造命令)');
has(rendererSrc, /suFailsByUser/, 'su 失败计数按用户归属(不是全局扣分)');
has(rendererSrc, /\(suUser === 'root' && t\.suFails >= SU_MAX_FAILS\)/, '旧 root 计数只熔断 root，不连坐其他账号');
has(rendererSrc, /const typedUser = parseSuTargetName\(t\.lastCmd\)/, '手敲 su 按目标用户名选密码(不会回退到当前登录密码)');

console.log(`\n=== 结果:通过 ${passed} 项断言,失败 ${failed} 项 ===`);
process.exit(failed ? 1 : 0);
