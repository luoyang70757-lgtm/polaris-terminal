'use strict';
/**
 * verify-win-key-guard.js — Windows safeStorage 主密钥(Local State)备份/恢复 + 损坏密文防覆盖
 *
 * 纯 Node(不起 Electron),覆盖:
 *  ① lib/win-key-guard:Local State 缺 os_crypt.encrypted_key 时从备份恢复;
 *     已有不同密钥不覆盖(conflict);备份只写一次不覆盖旧备份;
 *     warmupAndBackupKey 触发 encryptString 并轮询等密钥落盘后备份;
 *  ② lib/crypto.js:decryptDetailed 区分「明文/空」与「enc:v1: 解不开」,isDecryptable 判断;
 *  ③ lib/session-ipc.js 源码接线:sessions:list 标记 decrypt_failed;update 时空值不覆盖
 *     解不开的旧密文(password/passphrase/suPassword/accounts/jump);
 *  ④ src/renderer.js 源码接线:保存 root/su 密码后 syncSessionCache 同步 state.sessions
 *     (否则重新连接/编辑保存会把刚保存的 su 密码覆盖丢失)。
 *
 * 运行:node verify-win-key-guard.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const guard = require('./lib/win-key-guard');

let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const eq = (a, b, n) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x === y) ok(n); else bad(n, `期望 ${y},实际 ${x}`);
};
const head = (t) => console.log('\n' + t);

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'polaris-keyguard-'));

(async () => {
  try {
    head('① win-key-guard:恢复与备份');
    {
      const dir = tmp();
      eq(guard.restoreKeyFromBackup(dir, { platform: 'darwin' }).action, 'skip', '非 Windows 直接跳过(不碰 macOS 钥匙串)');
      eq(guard.restoreKeyFromBackup(dir, { platform: 'win32' }).action, 'no-backup', '没有备份 → no-backup');
    }
    {
      const dir = tmp();
      const ls = guard.localStateFile(dir);
      fs.writeFileSync(ls, JSON.stringify({ os_crypt: { encrypted_key: 'DPAPI_KEY_A' }, uninstall_metrics: { x: 1 } }));
      eq(guard.backupKeyFromLocalState(dir, { platform: 'win32' }), 'backed', '有密钥时首次备份成功');
      const bak = JSON.parse(fs.readFileSync(guard.backupFile(dir), 'utf8'));
      eq(bak.os_crypt && bak.os_crypt.encrypted_key, 'DPAPI_KEY_A', '备份文件保存了 encrypted_key');
      eq(guard.backupKeyFromLocalState(dir, { platform: 'win32' }), 'same', '同密钥再次备份 → same');
      eq(guard.restoreKeyFromBackup(dir, { platform: 'win32' }).action, 'ok', 'Local State 与备份一致 → ok');

      // 模拟 Local State 丢失(或启动 10s 内强杀没落盘):密钥缺失 → 从备份恢复,其他设置保留
      fs.writeFileSync(ls, JSON.stringify({ uninstall_metrics: { x: 1 } }));
      eq(guard.restoreKeyFromBackup(dir, { platform: 'win32' }).action, 'restored', '密钥缺失 → 从备份 restored');
      const restored = JSON.parse(fs.readFileSync(ls, 'utf8'));
      eq(restored.os_crypt && restored.os_crypt.encrypted_key, 'DPAPI_KEY_A', '恢复后的 Local State 带回了 os_crypt.encrypted_key');
      eq(restored.uninstall_metrics, { x: 1 }, '恢复时保留 Local State 里的其他设置');

      // Local State 整个文件不在了(被清空/删除)也能恢复
      fs.rmSync(ls, { force: true });
      eq(guard.restoreKeyFromBackup(dir, { platform: 'win32' }).action, 'restored', 'Local State 文件缺失 → 重建并恢复');
      eq(JSON.parse(fs.readFileSync(ls, 'utf8')).os_crypt.encrypted_key, 'DPAPI_KEY_A', '重建的 Local State 写入了备份密钥');

      // 出现一把不同的新密钥 → 不自动覆盖,留给日志/人工判断
      fs.writeFileSync(ls, JSON.stringify({ os_crypt: { encrypted_key: 'DPAPI_KEY_B' } }));
      eq(guard.restoreKeyFromBackup(dir, { platform: 'win32' }).action, 'conflict', '新旧密钥不一致 → conflict 不覆盖');
      eq(JSON.parse(fs.readFileSync(ls, 'utf8')).os_crypt.encrypted_key, 'DPAPI_KEY_B', 'conflict 时保留当前 Local State 不变');
      eq(guard.backupKeyFromLocalState(dir, { platform: 'win32' }), 'keep-old', '存在不同旧备份时不覆盖旧备份(可能是旧数据的唯一密钥)');
      eq((JSON.parse(fs.readFileSync(guard.backupFile(dir), 'utf8')).os_crypt || {}).encrypted_key, 'DPAPI_KEY_A', '旧备份仍是原密钥');
      fs.rmSync(dir, { recursive: true, force: true });
    }
    {
      // waitAndBackupKey:Local State 延迟出现(模拟 Chromium 的落盘延迟)也能等到并备份
      const dir = tmp();
      const ls = guard.localStateFile(dir);
      let polls = 0;
      const sleep = () => {
        polls++;
        if (polls === 3) fs.writeFileSync(ls, JSON.stringify({ os_crypt: { encrypted_key: 'DPAPI_LATE' } }));
        return Promise.resolve();
      };
      const r = await guard.waitAndBackupKey(dir, { platform: 'win32', timeoutMs: 5000, intervalMs: 1, sleep });
      eq(r.action, 'backed', '轮询等到密钥落盘后备份成功');
      eq(polls, 3, '在第 3 次轮询看到密钥即停止');
      eq((JSON.parse(fs.readFileSync(guard.backupFile(dir), 'utf8')).os_crypt || {}).encrypted_key, 'DPAPI_LATE', '备份内容是延迟落盘的密钥');
      const r2 = await guard.waitAndBackupKey(tmp(), { platform: 'win32', timeoutMs: 3, intervalMs: 1, sleep: () => Promise.resolve() });
      eq(r2.action, 'timeout', '始终没有密钥 → timeout');
      fs.rmSync(dir, { recursive: true, force: true });
    }
    {
      // warmupAndBackupKey:无密钥/备份时调用 encryptString 触发主密钥生成
      const dir = tmp();
      let called = 0;
      const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (s) => { called++; ok(true, 'warmup 调用了 safeStorage.encryptString(' + JSON.stringify(s) + ')'); fs.writeFileSync(guard.localStateFile(dir), JSON.stringify({ os_crypt: { encrypted_key: 'DPAPI_WARM' } })); return Buffer.from('x'); },
      };
      const r = await guard.warmupAndBackupKey({ userDataDir: dir, platform: 'win32', safeStorage, timeoutMs: 2000, intervalMs: 1, sleep: () => Promise.resolve() });
      eq(called, 1, '触发了一次 encryptString 预热');
      eq(r.action, 'backed', '预热后备份成功');
      const r2 = await guard.warmupAndBackupKey({ userDataDir: dir, platform: 'win32', safeStorage, timeoutMs: 2000, intervalMs: 1, sleep: () => Promise.resolve() });
      eq(called, 1, '密钥与备份已就绪 → 不再调用 encryptString');
      eq(r2.action, 'same', '再次 warmup 直接 same');
      eq((await guard.warmupAndBackupKey({ userDataDir: dir, platform: 'darwin' })).action, 'skip', '非 Windows warmup 跳过');
      fs.rmSync(dir, { recursive: true, force: true });
    }

    head('② crypto:decryptDetailed / isDecryptable');
    {
      const crypto = require('./lib/crypto');
      eq(crypto.decryptDetailed('plain-pw'), { ok: true, value: 'plain-pw' }, '明文原样返回 ok');
      eq(crypto.decryptDetailed(''), { ok: true, value: '' }, '空串 ok');
      eq(crypto.isDecryptable('plain-pw'), true, '明文视为可解');
      eq(crypto.isDecryptable(''), true, '空串视为可解');
      // 非法的 enc:v1: 密文在无 Electron 环境下必然解不开;验证 distinct 失败态(不抛异常)
      const badEnc = 'enc:v1:AAAA';
      const d = crypto.decryptDetailed(badEnc);
      eq(d.ok, false, '损坏/解不开的 enc:v1: → ok=false');
      eq(d.value, '', '解不开时值为空串');
      eq(crypto.decrypt(badEnc), '', 'decrypt 兼容旧签名返回空串');
      eq(crypto.isDecryptable(badEnc), false, 'isDecryptable 判 false');
    }

    head('③ 源码接线会话更新不被空值覆盖');
    {
      const ipc = fs.readFileSync(path.join(__dirname, 'lib/session-ipc.js'), 'utf8');
      const has = (src, re, n) => { if (re.test(src)) ok(n); else bad(n); };
      has(ipc, /decrypt_failed:\s*decryptFailed/, 'sessions:list 返回 decrypt_failed 字段');
      has(ipc, /if \(!pw\.ok\) decryptFailed\.push\('password'\)/, 'password 解密失败被标记');
      has(ipc, /if \(!su\.ok\) decryptFailed\.push\('su_password'\)/, 'su_password 解密失败被标记');
      has(ipc, /if \(accounts\.failed\) decryptFailed\.push\('accounts'\)/, 'accounts 解密失败被标记');
      has(ipc, /keepUnreadable = \(incoming, curVal\) => incoming === '' && crypto\.isEncrypted\(curVal\) && !crypto\.isDecryptable\(curVal\)/, 'update 定义 keepUnreadable 守卫');
      has(ipc, /if \(s\.password !== undefined && keepUnreadable\(s\.password, cur\.password\)\) password = cur\.password/, 'password 空值不覆盖解不开的旧密文');
      has(ipc, /if \(s\.passphrase !== undefined && keepUnreadable\(s\.passphrase, cur\.passphrase\)\) passphrase = cur\.passphrase/, 'passphrase 空值不覆盖旧密文');
      has(ipc, /if \(s\.suPassword !== undefined && keepUnreadable\(s\.suPassword, cur\.su_password\)\) suPassword = cur\.su_password/, 'suPassword 空值不覆盖旧密文');
      has(ipc, /accounts\.length === 0 &&[\s\S]*?accounts = cur\.accounts/, 'accounts 空列表不覆盖解不开的旧 accounts');
      has(ipc, /mo\.password = cj\.password/, 'jump 解不开的旧密码保留');
      has(ipc, /mo\.passphrase = cj\.passphrase/, 'jump 解不开/未传的旧 passphrase 保留');
      has(ipc, /mo\.private_key = cj\.private_key/, 'jump 未传的旧 private_key 保留');
      const crypto = fs.readFileSync(path.join(__dirname, 'lib/crypto.js'), 'utf8');
      has(crypto, /function decryptDetailed\(stored\)/, 'crypto.js 提供 decryptDetailed');
      has(crypto, /function isDecryptable\(stored\)/, 'crypto.js 提供 isDecryptable');
      const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
      has(main, /restoreKeyFromBackup\(app\.getPath\('userData'\)/, 'main.js 启动最早时从备份恢复 Local State 密钥');
      has(main, /warmupAndBackupKey\(\{[\s\S]*?safeStorage/, 'main.js ready 后预热并备份 safeStorage 密钥');
      const idxRestore = main.indexOf('restoreKeyFromBackup');
      const idxReady = main.indexOf('app.whenReady()');
      if (idxRestore > 0 && idxReady > 0 && idxRestore < idxReady) ok('密钥恢复在 app.whenReady 之前(也早于 Chromium 读 Local State)');
      else bad('密钥恢复时机不对', `${idxRestore} / ${idxReady}`);
    }

    head('④ 源码接线:su 密码保存后同步 state.sessions(防重新连接/编辑保存覆盖丢失)');
    {
      const r = fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8');
      const has = (src, re, n) => { if (re.test(src)) ok(n); else bad(n); };
      has(r, /function syncSessionCache\(id, patch\)/, 'renderer.js 定义 syncSessionCache');
      has(r, /syncSessionCache\(session\.id, \{ su_password: pw \}\);\s*\/\/ 同步列表缓存/, 'saveSuPassword 普通会话成功后同步 state.sessions');
      has(r, /syncSessionCache\(session\.id, \{ accounts: list\.map/, 'saveAccountSuPassword 成功后同步 accounts 缓存');
      has(r, /row\.dataset\.privateKey = a\.privateKey \|\| ''/, '账号行保留 privateKey(编辑保存不丢)');
      has(r, /row\.dataset\.passphrase = a\.passphrase \|\| ''/, '账号行保留 passphrase(编辑保存不丢)');
      has(r, /privateKey: row\.dataset\.privateKey \|\| '',/, 'collectAccountRows 带回 privateKey');
      has(r, /passphrase: row\.dataset\.passphrase \|\| '',/, 'collectAccountRows 带回 passphrase');
      has(r, /decrypt_failed/, 'openSessionModal 使用 decrypt_failed 提示');
      has(r, /decFail\.includes\('accounts'\)/, 'openSessionModal 提示 accounts 解密失败');
      has(r, /els\.fJumpHost\.dataset\.privateKey = jump \? \(jump\.private_key \|\| ''\) : ''/, 'openSessionModal 保留跳板机 private_key');
      has(r, /els\.fJumpHost\.dataset\.passphrase = jump \? \(jump\.passphrase \|\| ''\) : ''/, 'openSessionModal 保留跳板机 passphrase');
      has(r, /out\.private_key = els\.fJumpHost\.dataset\.privateKey/, 'doSaveSession 回传跳板机 private_key');
      has(r, /out\.passphrase = els\.fJumpHost\.dataset\.passphrase/, 'doSaveSession 回传跳板机 passphrase');
    }
  } catch (err) {
    bad('测试异常', err && (err.stack || err.message));
  }
  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
})();
