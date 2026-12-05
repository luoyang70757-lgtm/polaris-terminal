'use strict';
/**
 * verify-mac-localnet.js — macOS 15「本地网络」隐私限制的打包/提示固化
 *
 * 背景(2026-12 现场):双击 /Applications/Polaris.app 连内网主机必报
 *   `connect EHOSTUNREACH 192.168.x.x:22 - Local (…)`
 * 老结论(「双击启动被拦、命令行跑二进制没事」)是**错的**。实测(同一目标主机):
 *   · 未签名 app → connect 返回 EHOSTUNREACH(65),系统设置里开「本地网络」也不管用
 *   · `codesign --force --deep --sign -`(ad-hoc)后 → 正常连上(「SSH 服务正常」)
 *   · 同机 /usr/local/bin/nc(Homebrew 未签名)→ "No route to host";/usr/bin/nc(Apple 签名)→ 通
 * 所以修法不是换启动方式,而是**打包必须签名**(无证书时 ad-hoc)+ Info.plist 带
 * NSLocalNetworkUsageDescription + 系统设置「本地网络」授权。
 *
 * 断言:
 *   ① package.json: build.mac.extendInfo.NSLocalNetworkUsageDescription 有内容
 *   ② npm run dist = scripts/dist.js = clean → electron-builder(参数原样转发) → scripts/sign-mac.js
 *      (签不上就失败,不悄悄产出坏包;参数必须在 dist.js 里转发,不能靠 npm 追加到最后一条命令)
 *   ③ scripts/sign-mac.js: ad-hoc 签名 + --verify + 非 darwin 跳过 + 失败 exit 1
 *   ④ main.js 失败提示给的是「本地网络」/「npm run dist」两条可操作路径,不再让用户换启动方式
 *   ⑤ 本机 /Applications/Polaris.app 若存在:必须是已签名(未签名的包连不了内网)
 *
 * 运行:node verify-mac-localnet.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
let passed = 0, failed = 0;
const ok = (n) => { passed++; console.log('  ✓ ' + n); };
const bad = (n, e) => { failed++; console.error('  ✗ ' + n + (e ? ' → ' + e : '')); };
const head = (t) => console.log(`\n— ${t} —`);
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const pkg = JSON.parse(read('package.json'));

head('① Info.plist 用法说明(系统弹窗文案 / 授权依据)');
{
  const desc = (((pkg.build || {}).mac || {}).extendInfo || {}).NSLocalNetworkUsageDescription;
  if (typeof desc === 'string' && desc.trim().length >= 8 && /局域网/.test(desc)) ok('extendInfo.NSLocalNetworkUsageDescription 存在且说明了局域网用途');
  else bad('build.mac.extendInfo.NSLocalNetworkUsageDescription 缺失或没写清用途', JSON.stringify(desc));
}

head('② 打包链必须签名');
{
  const dist = (pkg.scripts || {}).dist || '';
  if (/node scripts\/dist\.js/.test(dist)) ok('dist 走 scripts/dist.js 统一入口');
  else bad('dist 没有走 scripts/dist.js', dist);
  const dp = path.join(ROOT, 'scripts', 'dist.js');
  if (!fs.existsSync(dp)) bad('scripts/dist.js 不存在');
  else {
    const s = fs.readFileSync(dp, 'utf8');
    if (/electron-builder\/out\/cli\/cli\.js/.test(s)) ok('dist.js 调用 electron-builder');
    else bad('dist.js 不再调用 electron-builder');
    if (/process\.argv\.slice\(2\)/.test(s) && /forwarded/.test(s)) ok('dist.js 把命令行参数原样转发给 electron-builder(--win/--publish never 才不会被 npm 追加到签名脚本上)');
    else bad('dist.js 没有转发参数(CI 的 --publish never 会失效 → tag 构建隐式发布失败)');
    if (/sign-mac\.js/.test(s)) ok('dist.js 在打包后调用 scripts/sign-mac.js');
    else bad('dist.js 没有签名步骤(未签名包在 macOS 15 上连不了内网)');
    if (/clean-release\.js/.test(s)) ok('dist.js 先清 release(避免旧包残留)');
    else bad('dist.js 没有 clean 步骤');
  }
  const wf = path.join(ROOT, '.github', 'workflows', 'build-windows.yml');
  if (fs.existsSync(wf) && /npm run dist -- --win --publish never/.test(fs.readFileSync(wf, 'utf8'))) ok('Windows CI 用 --publish never 构建(发布统一交给 release job)');
  else bad('Windows CI 缺少 --publish never(tag 构建会尝试隐式发布并因缺 GH_TOKEN 失败)');
}

head('③ scripts/sign-mac.js 行为');
{
  const p = path.join(ROOT, 'scripts', 'sign-mac.js');
  if (!fs.existsSync(p)) { bad('scripts/sign-mac.js 不存在'); }
  else {
    const s = fs.readFileSync(p, 'utf8');
    if (/--force/.test(s) && /--deep/.test(s) && /--sign/.test(s) && /['"]-['"]/.test(s)) ok('使用 codesign --force --deep --sign -(ad-hoc)');
    else bad('没有 ad-hoc 签名(--sign -)');
    if (/--verify/.test(s) && /--strict/.test(s)) ok('签名后做 codesign --verify --deep --strict');
    else bad('签名后没有校验');
    if (/process\.platform !== 'darwin'/.test(s) && /return/.test(s)) ok('非 macOS 直接跳过(Windows 打包不受影响)');
    else bad('没有非 darwin 的短路');
    if (/POLARIS_SKIP_ADHOC_SIGN/.test(s)) ok('保留排障逃生阀 POLARIS_SKIP_ADHOC_SIGN=1');
    else bad('缺少逃生阀');
    if (/process\.exit\(1\)/.test(s)) ok('签名失败让 dist 失败(绝不悄悄产出连不了内网的包)');
    else bad('签名失败不阻断打包');
    if (/EHOSTUNREACH/.test(s)) ok('注释记录了根因 EHOSTUNREACH,后来人不会又猜「启动方式」');
    else bad('没有记录根因,容易被改回去');
  }
}

head('④ 失败提示 = 可操作的两条路径');
{
  const m = read('main.js');
  const block = m.slice(Math.max(0, m.indexOf("if (LAUNCHED_VIA_LAUNCHSERVICES") - 200), m.indexOf("if (LAUNCHED_VIA_LAUNCHSERVICES") + 900);
  if (/本地网络/.test(block)) ok('提示里指向 系统设置 → 隐私与安全性 → 本地网络');
  else bad('提示没说本地网络授权');
  if (/npm run dist/.test(block)) ok('提示里说明未签名构建要重新打包(会自动 ad-hoc 签名)');
  else bad('提示没提签名/重新打包');
  if (!/启动Polaris\.command/.test(m)) ok('不再推荐「启动Polaris.command」(老结论是错的:未签名二进制同样被拦)');
  else bad('main.js 里还在让用户换启动方式绕过');
  if (/code === 'ECONNREFUSED' \|\| e\.code === 'EHOSTUNREACH'/.test(m)) ok('test:connect 仍把 EHOSTUNREACH 归到「端口未开放/拒绝连接」(与文档口径一致)');
  else bad('test:connect 的 EHOSTUNREACH 映射丢了');
}

head('⑤ 本机已装包必须已签名(有才测)');
{
  const app = '/Applications/Polaris.app';
  if (process.platform !== 'darwin') ok('非 macOS:跳过实机签名检查');
  else if (!fs.existsSync(app)) ok('本机未安装 /Applications/Polaris.app:跳过');
  else {
    let out = '';
    const run = (args) => { const r = execFileSync('codesign', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return r || ''; };
    try {
      // codesign -dv 把签名详情写到 stderr:必须用 spawnSync 一起收,否则永远读不到 "Signature=adhoc"
      const { spawnSync } = require('child_process');
      const dv = spawnSync('codesign', ['-dv', app], { encoding: 'utf8' });
      out += (dv.stdout || '') + (dv.stderr || '');
      out += run(['--verify', '--deep', '--strict', app]);
    } catch (e) {
      out += (e.stdout || '') + (e.stderr || '') + (e.message || '');
    }
    if (!/Signature=/.test(out) || /not signed at all/.test(out)) bad('已安装的 Polaris.app 未签名(macOS 15 上连不了内网)', out.split('\n')[0]);
    else {
      ok('已安装的 Polaris.app 已签名(ad-hoc 也可)' + (/Signature=adhoc/.test(out) ? '[adhoc]' : ''));
      if (out.indexOf('Signature=adhoc') === -1 && /Authority=Developer ID/.test(out)) ok('且是 Developer ID 正式签名');
    }
  }
}

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
