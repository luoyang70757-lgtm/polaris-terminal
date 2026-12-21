'use strict';
/**
 * fake-shell.js — mock 目标资产上的"假 shell"
 * 用于在本地模拟真实服务器,让 POC 无需真实资产即可演示 SSH 会话。
 *
 * 重要:这个 shell 的文件系统 = SFTP 的磁盘根目录(mock/sftp-root/)。
 * 所以在 SFTP 面板里改的文件,在终端里 ls / cat 能看到同一个结果——
 * 不再出现"SFTP 保存了但命令行看不到"的割裂。
 */

const fs = require('fs');
const path = require('path');

const SFTP_ROOT = path.join(__dirname, 'sftp-root'); // 和 sftp-vfs 共用同一份"磁盘"

const OS_HINTS = {
  'web-server-01': { hostname: 'web01', os: 'Linux web01 5.15.0-91-generic #101-Ubuntu SMP', distro: 'Ubuntu 22.04.3 LTS' },
  'db-server-01': { hostname: 'db01', os: 'Linux db01 3.10.0-1160.el7.x86_64 #1 SMP', distro: 'CentOS Linux 7 (Core)' },
  'app-server-02': { hostname: 'app02', os: 'Linux app02 6.1.0-13-amd64 #1 SMP PREEMPT_DYNAMIC', distro: 'Debian GNU/Linux 12 (bookworm)' },
};
const DEFAULT_HINT = { hostname: 'unknown', os: 'Linux unknown', distro: 'Generic Linux' };

// 列出 SFTP 磁盘根目录(和 SFTP 面板看到的完全一致)
function listRoot() {
  try {
    return fs.readdirSync(SFTP_ROOT).map((name) => {
      const full = path.join(SFTP_ROOT, name);
      const st = fs.statSync(full);
      return { name, size: st.size, dir: st.isDirectory(), mtime: st.mtimeMs };
    });
  } catch {
    return [];
  }
}

function createFakeShell(stream, session, audit) {
  // 模拟 Linux 账号 shell=/usr/sbin/nologin:认证成功后只回这句并立即断开。
  // 用于 verify-nologin-hint.js(账号名 nologin,通常经 KoKo 复合用户名传入)。
  const accountName = String((session && session.account) || '').toLowerCase();
  if (accountName === 'nologin') {
    stream.write('\r\nThis account is currently not available.\r\n');
    setTimeout(() => { try { stream.exit(1); } catch { /* ignore */ } try { stream.end(); } catch { /* ignore */ } }, 30);
    return;
  }
  const hint = OS_HINTS[session.asset.name] || DEFAULT_HINT;
  let user = session.account;
  let cwd = '/'; // 与 SFTP 根目录一致
  const history = [];
  // 模拟 sudo 二次密码提示(测试「自动填充密码」用):收到正确密码才授权
  const SUDO_PW = process.env.MOCK_SUDO_PW || 'admin123';
  let sudoWait = false; // true = 正在等 sudo 密码,输入不回显
  // 模拟 su 二次密码提示(测试「切换 root(su - root)」用):收到正确 root 密码才切换
  const SU_PW = process.env.MOCK_SU_PW || 'root123';
  // 多账号 su:按目标用户配置密码,例如 MOCK_SU_PW_USERS='{"ops":"ops123"}'。
  // 没配到的用户回落到 MOCK_SU_PW(兼容既有的「切换 root」用例)。
  let SU_PW_USERS = {};
  try { SU_PW_USERS = JSON.parse(process.env.MOCK_SU_PW_USERS || '{}') || {}; } catch { SU_PW_USERS = {}; }
  let suTarget = 'root';
  let suWait = false; // true = 正在等 su 密码,输入不回显

  const C = {
    reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
    green: '\x1b[32m', blue: '\x1b[34m', cyan: '\x1b[36m',
    yellow: '\x1b[33m', red: '\x1b[31m', magenta: '\x1b[35m',
  };

  function out(s) {
    stream.write(s);
    audit.out(s);
  }

  function prompt() {
    return `${C.green}${user}@${hint.hostname}${C.reset}:${C.blue}${cwd}${C.reset}${C.bold}$${C.reset} `;
  }

  function banner() {
    out(`${C.bold}${hint.distro}${C.reset} ${hint.hostname} ${hint.os}\r\n`);
    out(`${C.dim}mock asset: ${session.asset.name} (${session.asset.address})  ·  session via JumpServer KoKo (audited)${C.reset}\r\n\r\n`);
    out(`输入 ${C.yellow}help${C.reset} 查看可用命令。\r\n`);
  }

  function runCmd(line) {
    const [rawCmd, ...args] = line.trim().split(/\s+/);
    const cmd = (rawCmd || '').toLowerCase();
    switch (cmd) {
      case 'help':
        out(`${C.bold}可用命令(mock 演示):${C.reset}\r\n`);
        ['help', 'whoami', 'pwd', 'ls [-l]', 'date', 'echo <text>', 'uname -a', 'cat <file>', 'history', 'clear', 'su [- root]', 'exit / logout', 'ssh <ip> (模拟跳转到其他资产)'].forEach((c) => {
          out(`  ${C.cyan}${c}${C.reset}\r\n`);
        });
        break;
      case 'whoami':
        out(`${user}\r\n`);
        break;
      case 'pwd':
        out(`${cwd}\r\n`);
        break;
      case 'ls': {
        const long = args.includes('-l') || args.includes('-la') || args.includes('-al');
        for (const f of listRoot()) {
          const perms = f.dir ? 'drwxr-xr-x' : '-rw-r--r--';
          const size = String(f.size).padStart(8, ' ');
          const name = f.dir ? `${C.blue}${f.name}/${C.reset}` : `${C.reset}${f.name}${C.reset}`;
          out(`${long ? `${perms} 1 ${user} ${user} ${size} Jan  1 09:00 ` : ''}${name}\r\n`);
        }
        break;
      }
      case 'date':
        out(new Date().toString() + '\r\n');
        break;
      case 'echo':
        out(args.join(' ') + '\r\n');
        break;
      case 'uname':
        if (args.includes('-a')) out(`${hint.os}\r\n`);
        else out('Linux\r\n');
        break;
      case 'cat': {
        // 读的就是 SFTP 磁盘根目录里的文件(和 SFTP 面板共用一份数据)
        const f = listRoot().find((x) => x.name === args[0]);
        if (!f) { out(`${C.red}cat: ${args[0]}: No such file or directory${C.reset}\r\n`); break; }
        if (f.dir) { out(`${C.red}cat: ${args[0]}: Is a directory${C.reset}\r\n`); break; }
        try {
          let text = fs.readFileSync(path.join(SFTP_ROOT, f.name), 'utf8');
          if (!text.endsWith('\n')) text += '\n';
          out(text.replace(/\n/g, '\r\n'));
        } catch {
          out(`${C.dim}... (无法读取)${C.reset}\r\n`);
        }
        break;
      }
      case 'history':
        history.forEach((h, i) => out(`${String(i + 1).padStart(4)}  ${h}\r\n`));
        break;
      case 'clear':
        out('\x1b[2J\x1b[H');
        break;
      case 'exit':
      case 'logout':
        out('Connection to JumpServer KoKo closed.\r\n');
        stream.exit(0);
        return;
      case 'sudo':
        sudoWait = true; // 转入密码等待:打印提示,不再打普通提示符
        out(C.yellow + '[sudo] password for ' + user + ': ' + C.reset);
        break;
      case 'su': {
        // su [- root] / su - ops:第一个非选项参数是目标用户;没给就是 root
        const targetArg = args.find((a) => a && !a.startsWith('-')) || 'root';
        suTarget = targetArg.replace(/^['"]|['"]$/g, '');
        suWait = true; // 转入密码等待:真实 su - root 打印 "Password: "(中文 locale 下是「密码：」)
        // MOCK_SU_PROMPT 可改提示文案(如 MOCK_SU_PROMPT='密码：' 回归中文 locale)
        out(C.yellow + (process.env.MOCK_SU_PROMPT || 'Password: ') + C.reset);
        break;
      }
      case 'ssh': {
        // 模拟从一个资产跳转到另一个资产(只换 hostname/OS 展示,文件系统不变)
        const target = args[0];
        out(`${C.yellow}模拟跳板:ssh ${target} (真实环境由 KoKo 转发到目标资产)${C.reset}\r\n`);
        const keys = Object.keys(OS_HINTS);
        const pick = keys[Math.floor(Math.random() * keys.length)];
        const next = OS_HINTS[pick];
        hint.hostname = next.hostname;
        hint.os = next.os;
        hint.distro = next.distro;
        break;
      }
      default:
        if (cmd === '') break;
        out(`${C.red}bash: ${rawCmd}: command not found${C.reset}\r\n`);
        out(`${C.dim}(mock 环境只支持 help 列出的命令)${C.reset}\r\n`);
    }
  }

  banner();

  let buf = '';
  stream.on('data', (d) => {
    const s = d.toString();
    audit.in(s);
    for (const ch of s) {
      if (sudoWait) {
        // sudo 密码模式:字符只收不显(和真实终端一致),回车时校验
        if (ch === '\r' || ch === '\n') {
          const pw = buf; buf = '';
          if (pw === SUDO_PW) {
            sudoWait = false;
            out('\r\n' + C.green + '(sudo) 密码正确,已获得 root 权限' + C.reset + '\r\n');
            console.log(`[SUDO] 密码正确(长度 ${pw.length},不回显明文)`);
            out(prompt());
          } else {
            out('\r\n' + C.red + 'Sorry, try again.' + C.reset + '\r\n');
            console.log(`[SUDO] 密码不匹配(收到=${JSON.stringify(pw)})`);
            out(C.yellow + '[sudo] password for ' + user + ': ' + C.reset);
            // sudoWait 保持 true,继续等下一次密码输入
          }
        } else {
          buf += ch; // 收进缓冲,不回显
        }
        continue; // 密码字符不进入普通行缓冲,也不回显
      }
      if (suWait) {
        // su 密码模式:与 sudo 一致;支持 Ctrl+C 中止切换
        if (ch === '\r' || ch === '\n') {
          const pw = buf; buf = '';
          const expected = Object.prototype.hasOwnProperty.call(SU_PW_USERS, suTarget) ? String(SU_PW_USERS[suTarget]) : SU_PW;
          if (pw === expected) {
            suWait = false;
            user = suTarget;
            out('\r\n' + C.green + `(su) 已切换到 ${suTarget}` + C.reset + '\r\n');
            console.log(`[SU] 密码正确(目标=${suTarget},长度 ${pw.length},不回显明文)`);
            out(prompt());
          } else {
            out('\r\n' + C.red + 'su: Authentication failure' + C.reset + '\r\n');
            console.log(`[SU] 密码不匹配(目标=${suTarget},收到=${JSON.stringify(pw)})`);
            suWait = false;
            out(prompt());
          }
        } else if (ch === '\x03' || ch === '\x04') {
          buf = '';
          suWait = false; // Ctrl+C 中止 su
          out('^C\r\n');
          out(prompt());
        } else {
          buf += ch; // 收进缓冲,不回显
        }
        continue; // 密码字符不进入普通行缓冲,也不回显
      }
      if (ch === '\r' || ch === '\n') {
        // 真实 tty 会把回车回显成 CRLF;补上,否则自动填充看到的是 `su - opsPassword:`
        // (命令回显和提示粘在同一行,正则要求 Password 前有分隔符,会判不出提示)。
        out('\r\n');
        // 字符集探测探针:应用连接后会发 `printf '\x1b]0;POLARISENC:%s\x07' "${LC_ALL:-$LANG}"`。
        // 真实 shell 会执行 printf 并输出 OSC-0 标题,应用据此在 ~300ms 内完成初始化;
        // 旧 mock 不认 ESC 序列,只会把残片当未知命令回显 → 探针只能等满 3s 兜底超时,
        // 期间终端被 initMask 遮住并显示「正在连接…」(verify-recommend 曾因此看不到回显)。
        if (buf.includes('POLARISENC:')) {
          // MOCK_PROBE_SILENT=1:模拟不支持 printf/OSC 的设备,不回应探针(verify-enc-probe 用来测 3s 兜底)
          if (process.env.MOCK_PROBE_SILENT !== '1') {
            out(`\x1b]0;POLARISENC:${process.env.MOCK_LANG || 'en_US.UTF-8'}\x07`);
          }
          buf = '';
          if (!sudoWait && !suWait) out(prompt());
          continue;
        }
        if (buf.trim()) {
          history.push(buf.trim());
          runCmd(buf);
          audit.cmd(buf.trim());
        }
        buf = '';
        if (!sudoWait && !suWait) out(prompt()); // sudo/su 已转入密码等待,不再打普通提示符
      } else if (ch === '\x7f' || ch === '\b') {
        if (buf.length > 0) { buf = buf.slice(0, -1); out('\b \b'); }
      } else if (ch === '\x03') { // Ctrl+C
        buf = '';
        out('^C\r\n');
        out(prompt());
      } else if (ch === '\x1b') {
        // 忽略方向键等 ANSI 序列(简化的行编辑器)
      } else if (ch >= ' ') {
        buf += ch;
        out(ch);
      }
    }
  });

  stream.on('close', () => { audit.close(); });
  stream.on('error', () => { audit.close(); });

  // PTY 窗口尺寸变化(真实场景会发送 SIGWINCH)
  stream.on('resize', () => {});
}

module.exports = { createFakeShell };
