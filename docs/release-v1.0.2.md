# Polaris v1.0.2 — 堡垒机连接的主机也能用 WinSCP 打开 SFTP 了

> 一句话：**拉起 WinSCP 之前先自己开一次 SFTP 通道探路**，起始目录只给"真的列得出来"的那个；
> 堡垒机的复合用户名不再塞进 URL，改用 `-username` / `-password` 原样传。

## 现象（用户反馈）

- 直连主机：工具栏「🪟 WinSCP」/ ⌘⇧S 打开正常。
- **通过堡垒机（JumpServer KoKo）连上的主机**：WinSCP 要么报「列出'.'的目录项时出错 / 目录不存在」，
  要么直接"认证失败/用户名不对"，SFTP 进不去。

## 根因（三条，各自独立）

### ① 起始目录是 shell 视角，SFTP 视角根本没有这个路径

终端里 `cd /root` 时 Polaris 会跟踪到 `tab.shellCwd = /root`，并作为 `RemoteDirectory=` 交给 WinSCP。
但**堡垒机的 SFTP 是 chroot 的**（KoKo 平台 `setting.sftp_home` 决定，Linux 平台常见 `/tmp`，或资产自己的家目录）：

| 视角 | `/root` 是什么 |
|---|---|
| 资产 shell（终端） | 真实的家目录，存在 |
| 网关 SFTP（chroot） | 不存在（SFTP 的 `/` 才是目标的根） |

于是 WinSCP 拿到一个不存在的起始目录 → `OPENDIR` 失败 → 报错/直接不进目录。
v1.0.24 之前"不给起始目录"也不行（WinSCP 会拿 `.` 去 `OPENDIR`，chroot 网关对这个请求回错误码 4）。

### ② 复合用户名（三个 `@`）塞进 URL，中间要过三道编解码

堡垒机的用户名是 `JMS用户@协议@账号@资产IP`。放进 `sftp://用户:口令@网关:2222/` 时：

- Polaris `encodeURIComponent` → `%40`
- WinSCP 解析 URL → 拆 host/userinfo
- WinSCP 解码 → 再拼回用户名

任何一层出偏差，现场表现就是"认证失败 / 用户名不对"，而且**口令里只要含 `@ : / # ?` 也同样受影响**。

### ③ H3C 堡垒机的口令是**一次性**的，终端已经用掉了

H3C 这条路把 `accessclient://` 里的 `pw`（`OTP:…`）直接当 SSH 口令连网关——**这枚口令在终端连上时就已经被消费**
（单次有效）。此时把它原样交给 WinSCP，必然认证失败，和上面两条都无关。


## 修法

### 1. 探路（`main.js resolveSftpTarget()`）

`winScp:open` 现在是"**先验证再拉起**"：

1. 在当前会话上开一次 SFTP 通道（同一个 `ssh2` 连接，`openSftp`）；
2. 按候选顺序 `readdir` 找**真的能列出来**的目录：
   终端跟踪的 `shellCwd` → `exec pwd`（拿不到再探 `%USERPROFILE%`）→ `.` → `/`；
3. 用第一个列成功的作为 `RemoteDirectory=`（必须是绝对路径）；
4. 顺带解决了 v1.0.24 的"起始目录未知就现探家目录"，`resolveSftpHome()` 因此被它取代。

探路失败（SFTP 子系统开不起来 / 所有候选目录都列不出）时：**仍然拉起 WinSCP**（新连接的限制未必一样），
但不给 `RemoteDirectory`（交给 WinSCP 自己探测），并把原因带回渲染层——

```
已用 WinSCP 打开「xxx」,但起始目录没能自动确定(SFTP 通道打不开: …)
```

状态栏是橙色，不再假装成功。SCP 会话跳过探路（SCP 不走 SFTP 子系统，没有 `readdir` 可用），
仍按 `pwd` 给一个绝对目录参考。

### 2. 凭据改用显式开关（`lib/winscp-open.js usesSwitchAuth()`）

用户名里含 `@ : / \` 时（堡垒机复合用户名、Windows 域账号），URL 里**不带 userinfo**，改成：

```
WinSCP.exe sftp://网关:2222/ -username=JMS用户@协议@账号@资产IP -password=口令 /rawsettings SFTPRealPath=off RemoteDirectory=/
```

- 三个 `@` 原样进 argv，没有任何一层解析；
- 口令里的特殊字符不再依赖 URL 解码；
- 普通会话（`root`、`admin`）继续用老口径 `sftp://user:pass@host:port/`（已实测可用，不动它）。

`describeCommand()` 把 `-password=` 也抹成 `***`（日志/状态栏只见 `-password=***`），
**WinSCP 自身日志仍然默认关闭**（`Parameter:` 行会打印明文口令，见 v1.0.24 的结论）。

### 3. H3C：拉起前现申请一枚新口令（`mintBastionSftpCreds()`）

从资产列表发起的 H3C 会话，`handleAccessClientUrl()` 会把申请凭证三件套记在 `session.h3c = { baseUrl, dev, account }`；
点 WinSCP 时渲染层用同一套 H3C API（`h3c:accessUrl`，`proto: 'ssh'`）**现申请一条新的接入凭证**，
`bastionDecode` 解出 `hn/pn/sa/pw` 后再交给 WinSCP——终端那条连接不受影响，堡垒机侧也会正常记一条文件传输审计。

- 申请不到（登录过期 / 没设备 ID / 网络）→ **仍然拉起**（用老凭证），状态栏橙色说明原因，不假装成功；
- 从网页里点出来的会话没有 `devId`（拿不到设备号），会如实提示"这个会话不是从资产列表发起的，无法现申请凭证"。

### 4. 提示

拉起前状态栏先给「正在用 WinSCP 打开…（先验证 SFTP 起始目录）」——慢网关/串行设备探路要几秒，
不让用户以为点了没反应。

## 用户看到的变化

| 场景 | v1.0.25 | v1.0.2 |
|---|---|---|
| 直连主机，`cd /root` | 打开在 `/root` | 一样（探路确认 `/root` 可列） |
| 堡垒机主机，`cd /root`（SFTP chroot 根是 `/tmp`） | WinSCP 报目录错误/进不去 | 打开在 `/`（chroot 根），能正常浏览 |
| 堡垒机主机，复合用户名 | 可能"认证失败" | `-username` 原样传，正常认证 |
| SFTP 子系统真的开不起来 | WinSCP 弹错误框 | 仍然拉起（不带起始目录）+ 状态栏说明原因 |
| H3C 堡垒机资产 | 认证失败（口令早已被终端消费） | 现申请一枚新口令，正常认证 |
| 本机没装 WinSCP | 按钮变暗 + 提示 | 不变 |

## 涉及文件

- `lib/winscp-open.js`：新增 `usesSwitchAuth()`；`buildArgs({ username, password })` 输出 `-username=` / `-password=`；
  `describeCommand()` 脱敏 `-password=`。
- `main.js`：`resolveSftpHome()` → **`resolveSftpTarget(sessionId, wantedPath)`**（开 SFTP 通道 + 候选 `readdir` 验证）；
  新增 `resolveScpStart()`（SCP 只要 `pwd` 参考）；`winScp:open` 组装 `switchAuth`、探路结果、`warning` 返回值。
- `src/renderer.js`：`handleAccessClientUrl()` 给 H3C 会话记 `h3c = { baseUrl, dev, account }`；
  新增 `mintBastionSftpCreds(h3c)`（现申请凭证 → 解码 → 新 `hn/pn/sa/pw`）；
  `winScpPayloadFor()` 带上 `h3c`；`openSessionInWinScp()` 先申请、再显示"进行中"状态、透传 `r.warning`。

## 回归

- `node verify-winscp-args.js`：**42/42**（新增 `usesSwitchAuth` 判定、复合用户名 argv 形态、`-password=***` 脱敏）
- `node verify-winscp-open.js`：**52/52**（新增"终端目录在 SFTP 里不存在 → 换成探路可列目录"、
  "存在的目录原样下发"、"探路失败不塞假目录 + 状态栏说明"、复合用户名三条）
- `node verify-sftp-entry.js`：**31/31**（`resolveSftpTarget` 结构断言替换旧的 `resolveSftpHome`）
- `node run-verify.js --pure`：**9/9 脚本，207 断言**

## 已知边界

- 本机（macOS）没有真实 WinSCP、也没有真实 KoKo 网关，**探路逻辑用 mock SFTP 验证**；
  真实环境请按下面两步确认：
  1. 打开堡垒机资产（**从会话列表里双击资产打开**，这样才有设备 ID 现申请凭证）→ 点「🪟 WinSCP」
     → 应能直接进去并落在最近可访问目录；
  2. 如果仍失败，先设 `POLARIS_WINSCP_LOG=1` 再复现，把 `<数据目录>/logs/app-*.log` 里那两行
     `[WINSCP]` / `[WinSCP] 探路…` 发回来（**日志里有明文口令，请先删掉该主机口令或自行脱敏**）。
- 设置里仍可把「WinSCP 协议」切到 **SCP**：完全绕过 SFTP 子系统（探路也随之跳过），
  适合"SFTP 子系统残缺、`LSTAT`/`OPENDIR` 一律回错误码 4"的老设备。
- 起始目录改成 chroot 视角的根后，用户在 WinSCP 里看到的路径和终端 `pwd` **可能不一样**（这是网关 chroot 的客观现实，
  不是 bug）。
