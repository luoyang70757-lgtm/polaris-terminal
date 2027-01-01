'use strict';
/**
 * lib/session-ipc.js — 会话管理 / 导入导出 / 系统探测 IPC
 *
 * 从 main.js 拆出(原 IPC:会话管理区块),依赖 sessionStore(惰性)+ crypto/ssh-client/
 * connect-opts。packJump/unpackJump 只被本区块使用,一并带入。
 * 会话导入/导出只支持 Excel(.xlsx):导出的文件用「导出密码」(单独设置,与 App 解锁密码无关)加密,
 * 导入加密文件时需输入同一密码;~/.ssh/config 一键导入是独立入口(读系统配置,不是文件格式)。
 * sessionStore / mainWindow 启动早期不可用 → 用 getter 惰性注入。
 */
const fs = require('fs');
const { dialog, ipcMain } = require('electron');
const crypto = require('./crypto');
const sshClient = require('./ssh-client');
const connectOpts = require('./connect-opts');
const jumpHost = require('./jump-host'); // 一次性连接经跳板(系统探测也要能连内网主机)
const { parseSshConfig, defaultSshConfigPath } = require('./ssh-config');

let getSessionStore = () => null;
let schedulePersist = () => {};
let getMainWindow = () => null;
const store = () => getSessionStore();

// 跳板机(SSH 代理)配置:会话里的 jump 字段存成 JSON 字符串,其中的密码/口令同样加密
function packJump(j) {
  let o = j;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch { return ''; } } // 已是 JSON 串(反复导入/更新)也照常归一
  if (!o || !o.host) return '';
  return JSON.stringify({
    host: o.host,
    port: o.port || 22,
    username: o.username || '',
    password: o.password ? crypto.encrypt(o.password) : '',
    private_key: o.private_key || o.privateKey || '',
    passphrase: o.passphrase ? crypto.encrypt(o.passphrase) : '',
  });
}
function unpackJumpDetailed(s) {
  if (!s) return { value: null, failed: false };
  try {
    const j = JSON.parse(s);
    if (!j || !j.host) return { value: null, failed: false };
    const pw = j.password ? crypto.decryptDetailed(j.password) : { ok: true, value: '' };
    const pp = j.passphrase ? crypto.decryptDetailed(j.passphrase) : { ok: true, value: '' };
    return {
      value: {
        host: j.host, port: j.port, username: j.username,
        password: pw.value,
        private_key: j.private_key || '',
        passphrase: pp.value,
      },
      failed: !pw.ok || !pp.ok,
    };
  } catch { return { value: null, failed: false }; }
}
function unpackJump(s) { return unpackJumpDetailed(s).value; }

// 其他登录账号(一个连接存多套用户名/密码):JSON 整段加密入库。
// 每条 { id, label, username, password };默认账号仍是 sessions.username/password 两列,
// 这样老会话/导出模板/堡垒机等既有代码全部保持"单账号"口径,不用跟着改。
function packAccounts(list) {
  return crypto.encrypt(JSON.stringify(Array.isArray(list) ? list : []));
}
function unpackAccountsDetailed(stored) {
  if (!stored) return { list: [], failed: false };
  if (crypto.isEncrypted(stored) && !crypto.isDecryptable(stored)) return { list: [], failed: true };
  try {
    const arr = JSON.parse(crypto.decrypt(stored) || '[]');
    return { list: Array.isArray(arr) ? arr : [], failed: false };
  } catch { return { list: [], failed: false }; }
}
function unpackAccounts(stored) {
  return unpackAccountsDetailed(stored).list;
}

/** main.js 启动早期调用:注入惰性依赖(sessionStore 解锁后才赋值,mainWindow 建窗后才赋值) */
function register(_ipcMain, deps) {
  if (deps) {
    if (typeof deps.getSessionStore === 'function') getSessionStore = deps.getSessionStore;
    if (typeof deps.schedulePersist === 'function') schedulePersist = deps.schedulePersist;
    if (typeof deps.getMainWindow === 'function') getMainWindow = deps.getMainWindow;
  }
  const H = _ipcMain || ipcMain;

  // 返回给渲染进程时解密(渲染进程连接要用明文);入库时加密
  H.handle('sessions:list', () => {
    try {
      const sessions = store().list().map((x) => {
        const pw = crypto.decryptDetailed(x.password);
        const pp = crypto.decryptDetailed(x.passphrase);
        const su = crypto.decryptDetailed(x.su_password);
        const jump = unpackJumpDetailed(x.jump);
        const accounts = unpackAccountsDetailed(x.accounts);
        // 解密失败的字段名:界面据此提示「已保存的密码无法在本机解密」,且编辑保存时不能把它们覆盖成空
        const decryptFailed = [];
        if (!pw.ok) decryptFailed.push('password');
        if (!pp.ok) decryptFailed.push('passphrase');
        if (!su.ok) decryptFailed.push('su_password');
        if (jump.failed) decryptFailed.push('jump');
        if (accounts.failed) decryptFailed.push('accounts');
        return {
          ...x,
          password: pw.value,
          passphrase: pp.value, // 私钥口令同样加密存储
          su_password: su.value, // 切换 root 密码同样加密存储
          jump: jump.value,
          accounts: accounts.list, // 其他登录账号(默认账号仍在 username/password)
          decrypt_failed: decryptFailed,
        };
      });
      return { ok: true, sessions };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  H.handle('sessions:create', (_e, s) => {
    try {
      const id = store().create({ ...s, password: crypto.encrypt(s.password), passphrase: crypto.encrypt(s.passphrase), suPassword: crypto.encrypt(s.suPassword), jump: packJump(s.jump), accounts: packAccounts(s.accounts) });
      schedulePersist();
      return { ok: true, id };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  H.handle('sessions:update', (_e, id, s) => {
    try {
      const cur = store().get(id);
      if (!cur) return { ok: false, error: '会话不存在' };
      // 部分更新(保存 root 密码 / 改标签颜色 / 导入覆盖更新)只带少数字段:
      // 未传的字段沿用库里的原值,否则会把私钥、跳板机、多账号列表一起清空。
      // 注意 cur 里的密码/账号已是密文,直接透传;传了明文才重新加密。
      // 安全保护:若库里原密文在当前机器上解不开(Windows safeStorage 主密钥丢失/跨机器数据),
      // 表单回填出来是空串;此时空值不能覆盖原密文,否则一次编辑就把还能恢复的密文永久抹掉。
      const keepUnreadable = (incoming, curVal) => incoming === '' && crypto.isEncrypted(curVal) && !crypto.isDecryptable(curVal);
      let password = s.password === undefined ? cur.password : crypto.encrypt(s.password);
      if (s.password !== undefined && keepUnreadable(s.password, cur.password)) password = cur.password;
      let passphrase = s.passphrase === undefined ? cur.passphrase : crypto.encrypt(s.passphrase);
      if (s.passphrase !== undefined && keepUnreadable(s.passphrase, cur.passphrase)) passphrase = cur.passphrase;
      let suPassword = s.suPassword === undefined ? cur.su_password : crypto.encrypt(s.suPassword);
      if (s.suPassword !== undefined && keepUnreadable(s.suPassword, cur.su_password)) suPassword = cur.su_password;
      let accounts = s.accounts === undefined ? cur.accounts : packAccounts(s.accounts);
      if (s.accounts !== undefined && Array.isArray(s.accounts) && s.accounts.length === 0 &&
          cur.accounts && crypto.isEncrypted(cur.accounts) && !crypto.isDecryptable(cur.accounts)) {
        accounts = cur.accounts; // 账号密文解不开 → 空列表不回写覆盖
      }
      let jump = s.jump === undefined ? cur.jump : packJump(s.jump);
      // 跳板机同样保留:未传 private_key / passphrase 时沿用原值;
      // 解不开的旧 password/passphrase 密文不能因为表单里是空而被清掉(保留其余跳板字段的修改)
      if (s.jump !== undefined && cur.jump) {
        try {
          const cj = JSON.parse(cur.jump);
          const nj = (s.jump && typeof s.jump === 'object') ? s.jump : null;
          if (cj && cj.host && nj &&
              (nj.host || '') === (cj.host || '') &&
              (nj.username || '') === (cj.username || '')) {
            const needKeepPw = !!(cj.password && !nj.password && crypto.isEncrypted(cj.password) && !crypto.isDecryptable(cj.password));
            const needKeepPp = !!(cj.passphrase && !nj.passphrase && crypto.isEncrypted(cj.passphrase) && !crypto.isDecryptable(cj.passphrase));
            const needKeepKey = !!(cj.private_key && nj.private_key === undefined);
            const needKeepRawPp = !!(cj.passphrase && nj.passphrase === undefined);
            if (needKeepPw || needKeepPp || needKeepKey || needKeepRawPp) {
              const packed = packJump(nj);
              if (packed) {
                const mo = JSON.parse(packed);
                if (needKeepPw) mo.password = cj.password;
                if (needKeepPp || needKeepRawPp) mo.passphrase = cj.passphrase;
                if (needKeepKey) mo.private_key = cj.private_key;
                jump = JSON.stringify(mo);
              }
            }
          }
        } catch { /* 原 jump 损坏则按传入值处理 */ }
      }
      store().update(id, {
        ...s,
        password,
        passphrase,
        suPassword,
        jump,
        accounts,
      });
      schedulePersist();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  H.handle('sessions:remove', (_e, id) => {
    try {
      store().remove(id);
      schedulePersist();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  H.handle('sessions:import', (_e, list) => {
    try {
      // 入库前逐条加密密码
      // jump 来自 ~/.ssh/config 的 ProxyJump 时是对象 → 落库必须是 JSON 串(密码字段此时为空);
      // 不 pack 会直接 bind 失败("cannot bind object"),这是导入跳板会话最容易踩的坑
      const encrypted = (Array.isArray(list) ? list : []).map((x) => ({
        ...x,
        password: crypto.encrypt(x.password),
        passphrase: crypto.encrypt(x.passphrase),
        suPassword: crypto.encrypt(x.suPassword),
        jump: packJump(x.jump),
        accounts: packAccounts(x.accounts),
      }));
      const results = store().importMany(encrypted);
      schedulePersist();
      const okCount = results.filter((r) => r.ok).length;
      return { ok: true, imported: okCount, total: results.length, results };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // 导出会话为 Excel(.xlsx):密码由用户在导出弹窗里单独设置(与 App 解锁密码无关),
  // 文件用该密码加密(ECMA-376 Agile),Excel/WPS 打开也要输入密码
  // rows: [{name,host,port,username,password,group}]
  H.handle('sessions:export', async (_e, { rows, password, defaultName }) => {
    try {
      const list = Array.isArray(rows) ? rows : [];
      if (!list.length) return { ok: false, error: '没有可导出的会话' };
      // 惰性加载:导出才解析 xlsx(约 1MB),不拖慢主进程启动
      const XLSX = require('xlsx');
      const sessionsXlsx = require('./sessions-xlsx');
      const xlsxSecure = require('./xlsx-secure');
      // 后端再校验一次密码(前端弹窗不是唯一入口,IPC 也可能被直接调用)
      if (!String(password || '').trim() || String(password || '').length < xlsxSecure.MIN_PASSWORD_LEN) {
        return { ok: false, error: `导出密码至少 ${xlsxSecure.MIN_PASSWORD_LEN} 位` };
      }
      const save = process.env.POLARIS_TEST_EXPORT_PATH
        ? { canceled: false, filePath: process.env.POLARIS_TEST_EXPORT_PATH } // e2e 钩子:绕开原生保存框
        : await dialog.showSaveDialog(getMainWindow(), {
          title: '导出会话(Excel · 密码加密)',
          // 单个分组导出时用分组名称作文件名(非法字符由 sessions-xlsx 清洗)
          defaultPath: sessionsXlsx.exportFileName(defaultName),
          filters: [{ name: 'Excel 文件(密码加密)', extensions: ['xlsx'] }],
        });
      if (save.canceled || !save.filePath) return { ok: false, canceled: true };
      // 用户可能删掉/改掉扩展名 → 统一补 .xlsx(导入端只认 .xlsx)
      const outPath = /\.xlsx$/i.test(save.filePath) ? save.filePath : save.filePath + '.xlsx';
      // 先在内存里生成明文 xlsx,再用导出密码整体加密;不写明文临时文件
      const plain = sessionsXlsx.buildXlsxBuffer(XLSX, list);
      const encrypted = xlsxSecure.encryptXlsx(plain, password);
      fs.writeFileSync(outPath, encrypted);
      return { ok: true, path: outPath, count: list.length, encrypted: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // 打开 Excel 文件(导入前):明文 xlsx 直接回传字节;加密 xlsx 需要密码才能解密
  // buf 由渲染层从 file.arrayBuffer() 传入;未带密码时回 needPassword 让弹窗要密码
  H.handle('sessions:openXlsx', async (_e, { buf, password }) => {
    try {
      const raw = Buffer.from(buf || []);
      if (!raw.length) return { ok: false, error: '文件为空' };
      const xlsxSecure = require('./xlsx-secure');
      if (!xlsxSecure.isEncrypted(raw)) return { ok: true, encrypted: false, data: raw };
      if (!password) return { ok: false, needPassword: true, error: '该 Excel 文件已加密,请输入导出时设置的密码' };
      const r = await xlsxSecure.decryptXlsxSafe(raw, password);
      if (!r.ok) return { ok: false, needPassword: true, error: r.error };
      return { ok: true, encrypted: true, data: r.data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // ---- 从 ~/.ssh/config 一键导入(读默认路径,适合新用户首次使用) -------
  H.handle('sessions:importSshConfig', () => {
    try {
      const p = defaultSshConfigPath();
      if (!fs.existsSync(p)) return { ok: false, error: '未找到 ~/.ssh/config 文件(默认路径:' + p + ')' };
      const rows = parseSshConfig(fs.readFileSync(p, 'utf8'));
      if (!rows.length) return { ok: false, error: '~/.ssh/config 里没有解析出可导入的主机(需要 Host 段,且不含通配符)' };
      return { ok: true, rows, path: p };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // 探测远程系统类型(参考 Netcatty 的 OS 识别):exec 跑 os-release / uname 解析
  H.handle('sessions:detectOs', async (_e, opts) => {
    try {
      const r = await jumpHost.withJump(
        connectOpts.withHostVerify(connectOpts.resolvePrivateKey(opts)),
        (o) => sshClient.execCommand(o, 'cat /etc/os-release 2>/dev/null; uname -s')
      );
      const text = r.stdout || '';
      const pretty = text.match(/PRETTY_NAME="?([^"\n]+)"?/);
      const id = text.match(/^ID=(\S+)/m);
      const uname = text.match(/(Darwin|Linux|FreeBSD|SunOS)/);
      const name = pretty ? pretty[1] : (id ? id[1] : (uname ? uname[1] : 'Linux'));
      // id 可能带引号(如 ID="centos"),去掉引号再转小写
      const distro = id ? id[1].replace(/["']/g, '').toLowerCase() : (uname ? uname[1].toLowerCase() : 'linux');
      return { ok: true, distro, name };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

module.exports = { register };
