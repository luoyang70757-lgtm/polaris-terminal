# CONTEXT.md — 当前开发会话上下文快照

> 本文件是 2026-08-15 开发会话（DSH session-d735fe6b）的可移植上下文快照，随项目克隆。任何 Agent（DSH / Claude Code / Cline / Codex / Cursor）在新环境读完本文件即可恢复对本项目的完整认知，无需原始会话。
> 原始会话 JSONL（57093 行，14MB，zstd 压缩）位于本机 `~/.dsh/sessions/--Users-major-DeepSeek-polaris-terminal--/session-d735fe6b-21be-467e-a4b4-6fd18970d3f5/session.jsonl.zstd`（仅本机可读，克隆环境不可用——本文件即其精华摘要）。
> **2026-08-23 刷新**：Claude Code 会话按 git log（2026-08-16 → 08-21，至 v1.0.8）补录「需求脉络②」「已完成功能」「技术决策」，原 08-15 内容保留为历史基线；待办/已知边界逐条核对过代码仍成立。

## 项目与目标

Polaris（北极星）— Electron SSH/SFTP 终端。开发主线：**参考 Chaterm 完善功能**，本会话聚焦：堡垒机（JumpServer + H3C）对接与体验打磨、SFTP（v1.0.25 起交给本机 WinSCP）、稳定性修复、全量日志、**CI 发布流水线（GitHub Releases）**。当前版本 **v1.0.13**（2026-12-30；历史 Releases/`v*` 标签已清理，以下 v1.0.x 仅作开发历史）。v1.0.13：修复内置堡垒机浏览器打开 RDP 弹出两个远程桌面连接（主进程 webview 统一拦截 `accessclient://` + 主/渲染双端 4s 去重 + `bastionNonSshInflight` 防连点锁）。v1.0.12：Excel 会话表新增第 7 列「root密码」导入/导出（`sessions:import` 加密 `suPassword`、旧 6 列兼容、覆盖留空保留原值）。v1.0.11：修中文 locale su 密码提示「密码：」无法识别导致已保存 root 密码不自动发送（`isPasswordPromptTail()`）。v1.0.10：修 su/root 密码保存后被覆盖丢失（同步 `state.sessions` 缓存）+ Windows safeStorage 主密钥（Local State）备份恢复与解密失败防覆盖（`lib/win-key-guard.js`、`decryptDetailed`）。v1.0.9：回归修复 + mock/健壮性优化（mock 回应 OSC-0 字符集探针、Telnet SGA 协商方向、日志标签、原子写 0600、知识库原子写、测试孤儿进程清理）。v1.0.8：修堡垒机/临时会话保存 root 密码报「会话不存在」+ su/root 密码确认即自动持久保存（见第 42 条）；v1.0.7：一个会话多账号 + `su` 多账号切换。

- 架构：单文件主进程 `main.js`（~2700 行）+ 渲染进程 `src/renderer.js`（~10000 行）+ `preload.js` contextBridge 安全桥（无 nodeIntegration）

## 用户需求脉络

### ① 2026-08-15 会话（DSH 104 条消息提炼，历史基线）

1. 拉取项目 → 开发环境跑通（沙箱 workaround：`--no-sandbox --disable-gpu` + `POLARIS_LOCK_DIR=.polaris-data`）
2. SFTP 打开范围修正：改为**按标签各自独立**（之前一开全开）；堡垒机多主机 SFTP 标签要能区分是哪台（`displayHost` 资产 IP 前置）
3. 提供 DeepSeek API Key 配置 AI；删除"展开资产列表"按钮及对应面板
4. **信任弹窗**每次连接都弹 → 加 `autoTrustHostKey` 自动信任
5. 堡垒机 SFTP 空目录 → 登录 JumpServer 实查：资产 PVE-堡垒机缺 sftp 协议 → API 启用
6. 上传成功但不知文件到哪 → 状态栏明确路径 + 列表高亮闪烁
7. 测试 H3C 堡垒机（h3c-bastion.example）→ 提供真实 HAR 分析 → 实现 accessclient:// 对接
8. **右键菜单 open/close 刷屏**（多轮）：空菜单数组 → 残留 click 防抖（250ms）→ webview 抢焦点（bastionFocusCheck 暂停）→ 焦点跟随用户（__hostAnyClickTs）
9. **堡垒机连接后频繁刷新** → pollBastionAssets 站点守卫（仅 H3C /shterm）→ 事件驱动 + 15s 兜底 → 数据无变化零刷新（stableJson + 提示去重）
10. SFTP 下载失败排查 → 底层全通 → **macOS TCC 权限**（桌面不可写 EPERM）→ 保存位置预检 + 明确指引
11. 全量日志系统：主/渲染层/dlog/异常落盘 `logs/app-*.log` + 调试面板「⬇ 下载日志」
12. **SFTP 默认家目录**：sftp:home 探测（exec pwd → SFTP readdir 验证 → 回退 /tmp）；上传用同一路径（显示=上传）
13. SFTP 路径显示：连接信息下方第二行完整路径；面包屑 `//root` → `/root` 修复
14. 启动过场简化为**单边框环**
15. **登录堡垒机配置**：JumpServer Linux 平台 sftp_home /tmp → /root（protocol-settings API）
16. H3C 同步：SFTP 菜单入口加回 + 共享功能（家目录/路径）验证
17. 编译安装正式版 `/Applications/Polaris.app`（npm run dist，未签名）
18. （当前）克隆到别处 + 保留会话上下文（多 agent）→ 本文件
19. **堡垒机入口整合**：把会话列表头部「🛡 堡垒机」按钮与「会话列表下 🛡 堡垒机分组」合并成一个入口——删除头部按钮，其 3 项（JumpServer API 对接 / JumpServer Web / H3C 浏览器登录）并入堡垒机分组右键菜单。右侧堡垒机浏览器面板保持原样

### ② 2026-08-16 → 08-21 后续开发（git log 提炼，v1.0.0 → v1.0.8）

1. **CI 发布流水线**：GitHub Actions 编译 Windows 便携版（.exe）+ macOS 版（.app 打包 zip）；push main 只传 artifact，打标签 `v*` 自动发布 Releases，手动触发发草稿；显式声明 `contents:write` 权限（修复发布被拒）
2. **gitee（码云）镜像发布**：GitHub 发布后自动把产物同步到 gitee（`scripts/sync-to-gitee.js`），gitee 不构建只接收产物；海外 runner 大块上传易断 → 10MB 分块 + 失败重试 3 次 + 60s 超时，提示按文件分条
3. **堡垒机收藏分组**：左侧收藏按收藏分组展示（默认收藏/各分组子区块）；收藏分组自动获取 + 业务目录/收藏分组上下级缩进
4. **堡垒机分组计数与网页一致**：设备可出现在多个业务目录，计数去重（871 不虚增到 2066）；旧版单目录数据启动自动重新分组；重捕获期间分组不消失（mergeBastionCapture 并集）；逐目录补充把扁平捕获缺失的设备补进资产集
5. 堡垒机收藏分组脏 `favGroup` 清洗；webview 焦点不再抢占终端
6. **SFTP 上传/下载远端大小对账**：中继截断不再误报成功；上传校验三态区分（0 字节不再被静默放过）；**读回核对**（设备 stat 骗人——报 0 但数据在——不再误报失败/误删文件）
7. **自动重连死循环修复** + 输入法死键守卫 + 上传失败后终端恢复
8. **主题系统升级**：auto 跟随系统 + 12 新预设 + deriveUiTokens 派生 UI 变量
9. 界面字体大小独立设置（与终端字号分开）；折叠左面板+无终端时 AI 面板不再跑到最左
10. 工具栏输出过滤框 → 弹窗创建多个条件 + 复选框多选启用 + 百分比高亮 + 设置开关
11. 终端编码修复 + 自定义关键字高亮
12. 锁屏边框合并；默认收起主机/堡垒机分组；锁定后窗口缩小；已保存堡垒机连接区块默认折叠
13. 堡垒机连接管理体验：编辑入口、批量连接、浏览器入口按钮（部分后来被简化/移除）
14. 虚拟机资产导出 csv 加入 .gitignore（含内网 IP/人员信息，防误提交）；macOS 只编译 x64（arm64 不再编译）；升级 electron 43.4.0 / electron-builder 26.15.3

## 已完成功能（代码已提交）

### 堡垒机（JumpServer + H3C）
- JumpServer API（登录/资产/复合用户名 KoKo 网关）+ H3C Web（accessclient:// token 解码、自动登录、资产捕获）
- 堡垒机入口整合：头部🛡按钮删除，3 项菜单并入会话列表🛡分组右键菜单；堡垒机连接 CRUD（type=jms|h3c）、编辑入口、双击资产直连 SSH（`bastionConnectAsset`，未登录自动用保存账号登录）；右侧浏览器面板保留
- 堡垒机收藏分组（按收藏分组展示 + 自动获取 + 上下级缩进）；分组计数与网页一致（多业务目录去重）；收藏分组脏 favGroup 清洗
- **SFTP 只留「交给本机 WinSCP」一个入口（v1.0.25）**：内置面板在堡垒机网关上反复踩坑（`OPENDIR(".")` 错误码 4、独立 SFTP 通道被限流、维护成本高），**整个删掉不做双轨**——面板/列表/进度/传输记录/远程编辑器/权限属性弹窗/三档模式设置/限速设置/18 个 `sftp:*` IPC/`lib/sftp-*` 五个模块/`lib/ssh-client.js` 的上传下载实现全部移除（`ssh-client.js` 208 行，导出只剩 `connect/connectRaw/openSftp/execCommand/warmup`）。入口统一收敛到 `openSftpEntry(sessionId)`；`syncSftpEntryButton()` 只做 dim/title；`trackShellCwd()` + `resolveSftpTarget()` 保留（只为 WinSCP 起始目录，v1.0.2 起它还会先验证目录能不能列出来）；顺手修 `MaxListenersExceededWarning: 11 did-stop-loading listeners`（webview 型 contents `setMaxListeners(50)`，主窗口不动）。
- **WinSCP 拉起前先探路 + 复合用户名走显式开关（v1.0.2）**：`resolveSftpTarget(sessionId, wantedPath)` 在**当前会话**上开一次 SFTP 通道，按 `shellCwd` → `exec pwd`/`%USERPROFILE%` → `.` → `/` 顺序 `readdir`，只把真的列得出来的绝对路径写进 `RemoteDirectory=`（堡垒机 SFTP 是 chroot 的，shell 视角的 `/root` 在 SFTP 里常常不存在）；探路失败仍拉起（不带起始目录）+ `warning` 回传让状态栏说原因（不假装成功）。用户名含 `@ : / \` 时（`usesSwitchAuth()`）URL 不带 userinfo，改 `-username=`/`-password=` 原样进 argv（口令里的 `@ : / # ?` 不再依赖 URL 解码）；`describeCommand()` 脱敏 `-password=`。SCP 会话跳过 SFTP 探路（`resolveScpStart()` 只取 `pwd` 参考）。**H3C 一次性口令**：`accessclient://` 的 `pw`（`OTP:…`）在终端连上时已被消费，WinSCP 复用必失败 → `session.h3c = {baseUrl, dev, account}` + 渲染层 `mintBastionSftpCreds()` 现申请新凭证（`h3c:accessUrl` → `bastionDecode` → `hn/pn/sa/pw`），申请不到仍拉起 + 状态栏说明。见 `docs/release-v1.0.2.md`
- **WinSCP 起始目录必须绝对 + 日志默认关（v1.0.24；起始目录部分 v1.0.2 起由探路取代）**：现场日志证明 `SFTPRealPath=off` 之后唯一翻车点是 WinSCP 拿 `"."` 去 `OPENDIR`（服务器回 4）；所以起始目录未知时主进程现探家目录（`resolveSftpHome`）；WinSCP 日志的 `Parameter:` 行是明文口令，故默认不写日志，`POLARIS_WINSCP_LOG=1`/`POLARIS_WINSCP_DEBUG=1` 才开。见 `docs/winscp-realpath-fix.md` 第八节、`docs/release-v1.0.24.md`
- **对外可见文字去 IP 化（v1.0.23）**：界面占位符/文档/注释/测试/Release 正文不再出现真实 IP 与凭据串，占位符 `h3c-bastion.example`/`jms.example`/`pve.example`/`storage.example`；HAR 用例按后缀扫 `*.har`；规则写进 `AGENTS.md` 安全约定。见 `docs/release-v1.0.23.md`
- **SFTP 默认与 WinSCP 协议（v1.0.22）**：点 SFTP **默认开内置面板**（`button` 档，WinSCP 只是面板上的按需按钮）；老配置里没自己选过的 `replace` 一次性迁移到 `button`（`settingsVersion` 4 + `winscpModeMigrated`）。新增「WinSCP 协议 SFTP/SCP」：`scp://` 走服务器 `scp` 命令、绕过 SFTP 子系统（给 `LSTAT/OPENDIR` 回 4 的老设备），SCP 会话不下发 `SFTPRealPath=off`。见 `docs/release-v1.0.22.md` / `docs/winscp-realpath-fix.md` 第七节
- **WinSCP 排障（v1.0.21）**：WinSCP 会话日志**默认就写** `<数据目录>/logs/winscp-<时间戳>.log`（`/loglevel=1` 请求级，无口令/文件内容；`POLARIS_WINSCP_DEBUG=1` → `*` 全协议包），拉起日志带 `日志=<path>`；`POLARIS_WINSCP_RAWSETTINGS`（`名=值;名=值`）叠加覆盖默认 rawsettings，出问题现场试开关不用发版。`buildArgs()` 的 `logPath` 不再依赖 `debug`。见 `docs/winscp-realpath-fix.md` 第六节 / `docs/release-v1.0.21.md`
- **SFTP 权限与限速（v1.0.20）**：面板右键「🔐 权限与属性…」先 `sftp:stat` 读远端真实属性再允许保存，mode/uid/gid/mtime 一起改，目录可递归（上限 20000 条、软链不递归），**下发顺序 chown→chmod→utimes**；设置里「传输限速(每条连接,KB/s;0=不限)」用节流 Transform 插在 `rs.pipe→mid→ws`，0 档不插流零开销，取消/出错分支都销毁流。纯函数在 `lib/sftp-attrs.js` / `lib/sftp-throttle.js`，回归 `verify-sftp-attrs`(100)/`verify-sftp-throttle`(37)/`verify-sftp-attrs-dialog`(16)。见 `docs/release-v1.0.20.md`
- **协议识别（v1.0.18）+ 客户端透传（v1.0.19）**：`dev.services.services` 的键=协议名，RDP/存储 Web 资产不再当 SSH 连（不请求 accessUrl、加橙色徽标）；去掉「RDP 在终端里跑」的错误预期，改为把堡垒机签发的 `accessclient://` **原样交给本机 `AccessClient.exe`**（`lib/h3c-client.js` 纯函数 + `h3cClient:detect` + `app:openExternal` 的 `accessclient:` 分支，**分支提前且不过 `new URL()`**）。没装客户端 → 提示缺 AccessClient + 浏览器直达，不发无效请求。见 `docs/decision-rdp-support.md`、`docs/release-v1.0.19.md`
- 左侧列表显示未登录的 JMS 服务器；默认折叠分组；webview 焦点不抢占终端

> **v1.0.25 起内置 SFTP 面板整套删除**（SFTP 只保留「用本机 WinSCP 打开这个会话」）。以下三条为历史记录，保留作背景。

### SFTP（历史，已删除）
- 面板（浏览/上传下载断点续传/编辑/重命名/删除/多选）、按标签独立状态、连接名下拉、真实目标主机区分、路径面包屑、文件右键菜单、默认家目录探测
- 上传/下载远端大小对账（三态校验 + 读回核对），中继截断不再误报成功、0 字节不再被静默放过、设备 stat 骗人不再误删文件
- **断点续传磁盘化**（lib/sftp-partials.js）：中断点落盘，app 重启/崩溃后跨会话续传，不再退化为全量重传；大批量压测通过（verify-sftp-stress.js / verify-sftp-partials.js）

### 稳定性 / 体验
- 右键菜单防刷屏（3 层）、BODY 焦点兜底、堡垒机轮询优化、上传后刷新（path 崩溃修复）
- 自动重连死循环修复、输入法死键守卫、上传失败后终端恢复
- 锁屏边框合并、折叠面板/无终端时 AI 面板位置修复、锁定后窗口缩小

### 界面 / 主题
- 主题系统：auto 跟随系统 + 12 新预设 + deriveUiTokens 派生；界面字体大小独立设置
- 输出过滤框（多条件弹窗 + 百分比高亮 + 设置开关）；终端编码修复 + 自定义关键字高亮

### 日志 / 发布
- 全量日志系统（lib/app-log.js + 调试面板下载）
- CI 发布流水线（GitHub Releases + gitee 码云镜像同步）

### 其他
- AI 功能（前会话）：Agent 技能、命令推荐、知识库
- 生产环境危险命令确认、known_hosts 指纹校验、GBK 编码、隧道、录制回放

## 关键技术决策（重要，勿轻易改）

1. **SFTP 默认路径探测**（main.js `sftp:home`）：`exec('pwd')` 拿 shell 视角真实家目录 → SFTP `readdir` 验证可访问 → 家目录不可访问（堡垒机 chroot）回退 `/tmp`。**不要**只依赖 SFTP `realpath('.')`（chroot 下返回 `/` 误导）
2. **SFTP 路径显示=上传路径一致**：`state.sftp.path` 唯一来源；`loadSftpList` 只在请求相对路径（`.`）时用 realpath 覆盖，绝对路径（家目录探测结果）保留
3. **面包屑渲染**：首段按钮自带根 `/`，段间分隔符 `/` 仅多级路径出现（`/root` 不能显示成 `//root`）
4. **堡垒机轮询**：`pollBastionAssets` 只在 URL 含 `/shterm` 或裸根时运行（JMS 站点跳过）；15s 低频 + 用户操作事件驱动；`stableJson`（键排序）比较防误判；拉取提示只弹一次
5. **webview 焦点**：`bastionFocusCheck` 只在用户 3s 内操作过 guest 且宿主无更近点击时 `wv.focus()`；菜单打开时暂停——否则 webview 抢焦点触发 window blur，菜单闪关、点 ✕ 无效"无法退回"
6. **右键菜单防抖**：打开后 250ms 内 click 一律忽略（含菜单项），防 macOS 右键残留 click 误触
7. **JumpServer SFTP chroot**：由平台协议 `setting.sftp_home` 控制（`PATCH /api/v1/assets/protocol-settings/{id}/`，内置平台不可整体 PUT，403 Internal platform）；Linux 平台已改 /root
8. **堡垒机入口整合**：头部「🛡 堡垒机」按钮与「会话列表 🛡 堡垒机分组」是重复入口，合并为一——删头部按钮，其 JumpServer API / Web / H3C 三项并入分组右键菜单；右侧浏览器面板保留。**H3C 资产枚举/连接已改主进程原生**（`lib/h3c-api.js` + `h3c:*` IPC，`ses.fetch` 带 `persist:bastion` cookie；webview 只做登录会话载体，登录成功自动最小化，会话过期自动弹出重登）—— 不再注入 webview 钩子捕获 `/shterm/api/*`
9. **会话上下文**：`.polaris-data/`、`*.har`、probe 脚本、含真实凭据的 verify 脚本、虚拟机资产导出 csv 不入库（.gitignore）
10. **SFTP 上传校验**（lib/ssh-client.js `uploadFile`）：传完 `statSize` 对账远端大小（三态：`null`=一致 / `{unverifiable}`=设备不支持 stat 无法对账按成功 / 数值=真实不符——**0 字节是真实不符而非成功**）；不符全量重传一次；再不符**读回远端逐字节对比本地**（`verifyByReadback`）——区分"设备 stat 骗人（如 H3C 网络设备恒报 0 但数据已落盘）"和"真没传上"，前者视为成功，后者删远端残缺 + 明确报错。**绝不静默丢数据**
11. **自动重连防死循环**（renderer.js）：connected 后**延迟 15s** 才清零重连计数——"握手成功→立刻被服务端关闭"（瞬连瞬断）计数不归零，MAX_RECONNECT 正常触发；否则每轮 connected 都清零，每 3 秒连一次永不停
12. **输入法死键守卫**（renderer.js）：中文输入组合中 textarea 失焦会让 xterm 一直 `_isComposing=true` → 先清残留 preedit 再补派发 `compositionend` 强制复位；回车"提交"判定 `!e.isComposing && e.keyCode !== 229`
13. **堡垒机分组计数**：设备可在多个业务目录同时显示（与网页一致），计数按设备去重（871 不虚增到 2066）；根级设备归到业务根
14. **CI 发布**（`.github/workflows/build-windows.yml`）：push main 只传 artifact；标签 `v*` 自动发布、手动触发发草稿；macOS 只编译 x64（`--mac --x64`，arm64 不编译）；两平台 build job 完成后由单独 release job 汇总发布（避免并发建 Release 冲突）
15. **gitee 同步**（`scripts/sync-to-gitee.js`）：只依赖 Node 18+ 内置 fetch/FormData，无第三方依赖，CI 和本机都能跑；**10MB 分块** + 每附件 60s 超时 + 失败重试 3 次（2/4s 背退），对抗海外 runner → 国内网络；多个分片文件**逐条**拼接提示，不混进一条 cat 命令拼坏
16. **主题系统**（renderer.js）：11 套配色（10 套取自 Tabby 社区配色（Xresources 转换，MIT；v1.0.8 替换掉原来的自研 10 套）+ **默认 `tango`＝cube-shell 开箱外观**），预设写 term 配色 + `appearance`（个别主题再带 `css` 覆盖外壳，如 tango 钉 PyQtDarkTheme dark 的 `#202124/#3f4042/#e4e7eb` + primary `#00A1FF`），其余 UI 变量走 `deriveUiTokens` 派生（dark 面板/边框比 bg 提亮，light 则加深）并做**对比度保底**（正文 ≥4.5、`--text-dim` ≥3.0）；旧键走 `THEME_ALIASES` 迁移；`auto` 跟随系统（深→默认主题 tango / 浅→github）；终端字体预设按平台裁剪 `FONT_PRESET_TABLES`（Windows Consolas/Lucida Console/Courier New/Cascadia、macOS Monaco/Menlo/SF Mono、Linux DejaVu/Liberation/Ubuntu）、`DEFAULT_FONT_FAMILY`＝当前平台默认（Windows→Consolas、macOS→Monaco）、字号 14；界面字体同理走 `UI_FONT_PRESET_TABLES`（苹果 SF Pro/苹方、Windows 雅黑/思源黑体）；启动解锁窗口 `src/lock.html` 的光晕/辉光跟同一套外壳色（`#202124`/`#2a2b2f` + `rgba(var(--accent-rgb), …)`），不再钉死 Tokyo Night 的 `#1a1b26`/`#2a2f4a`
17. **断点续传磁盘化**（lib/sftp-partials.js + main.js）：中断点存 `lockDir()/sftp-partials.json`（仿 known-hosts：原子写 + 0600 + 损坏兜底），每次 set/remove **同步落盘**（崩溃/强杀后记录仍在，这是磁盘化的核心价值）；键用**稳定主机身份** `hostId:kind:path`（`hostId` 在 ssh:connect 时补存 = `username@host:port`，JMS 复合用户名区分同网关不同资产；sessionId 每次启动从 sess-1 重计、不能单独做键，否则 A 主机断点会续到 B 主机）；启动时 `prune` 掉 7 天前过期条目防磁盘表无限增长；「判定失效删记录返回 0（全量）」与「续传成功后删记录」语义不变
18. **main.js 拆模块**（v1.0.38，3263→2712 行）：抽 `lib/connect-opts.js`（makeHostVerifier/resolvePrivateKey/withHostVerify 指纹校验链，被 ssh:connect/批量/AI/导入共用）、`lib/session-groups.js`（分组/命令历史归档/快速命令/导入模板 IPC）、`lib/session-ipc.js`（会话管理/导入导出/系统探测，含 packJump/unpackJump）。**依赖惰性注入**：`register(ipcMain, { getSessionStore, schedulePersist, getMainWindow })`——sessionStore/mainWindow 启动早期不可用，传 getter 不取快照。SFTP/SSH/堡垒机等被数据管线重度消费的命脉区块**未拆**（拆分需同步改消费方，收益/风险不成比例）
19. **命令补全**（v1.0.38，renderer.js）：输入命令前缀 ≥2 字符弹候选（内置常用命令数组 + `recommendCmds(host)` 该主机历史高频带 desc + 快捷命令首词），**Tab 补全选中 / ↑↓ 切换 / 点击补全，不自动执行**；转义/回车/Ctrl+C/U/点击面板外自动关闭；**dirty 保护**（行被服务器改写时不补全，避免误删输入）；只补全命令词（第一个词），不做路径/参数（远程文件系统不可知）
20. **SFTP 进度节流**（v1.0.35/38，lib/sftp-progress-throttle.js）：每 job 每 100ms 发一条，完成 flush 补终态；**文件切换（`p.file` 变化）立即发送**——多文件/递归上传保证面板每文件一行（verify-pack-upload 回归点）
21. **macOS「本地网络」隐私限制**（v1.0.4，main.js `LAUNCHED_VIA_LAUNCHSERVICES` + scripts/sign-mac.js）：内网 `EHOSTUNREACH` 真正原因是**未签名 app** 被 macOS 15 静默拒绝（errno 65），不是双击启动 —— 实测未签名→拒连；`codesign --force --deep --sign -` 后→「SSH 服务正常」；同机 `/usr/local/bin/nc`（未签）报 No route to host、`/usr/bin/nc`（Apple 签）通。修法：`build.mac.extendInfo.NSLocalNetworkUsageDescription` + `npm run dist` 末尾 `node scripts/sign-mac.js`（ad-hoc，签失败 exit 1）+ 用户在 系统设置→隐私与安全性→本地网络 打开 Polaris（改完重开 app）。回归 `verify-mac-localnet.js`（15 条）。
22. **H3C 网页收藏持久化**（v1.0.38，main.js）：退出与 `bastion:clearAll` 都改为 `clearStorageData({storages:['cookies','cachestorage','serviceworkers']})` + clearCache——**保留 localStorage**（H3C 网页收藏分组存这），只清登录态 cookie；全清会把收藏一起丢（用户重登后收藏消失）
23. **堡垒机连接编辑入口**（v1.0.39/40，renderer.js）：新建连接后 `collapsedBastionSaved=false` 展开子区（连接项可见）；首次有已保存连接时 `bastionSavedAutoExpanded` 自动展开一次；H3C 资产区块头菜单首位加「✏️ 编辑连接」（当前站点按 `bastionOrigin` 匹配已保存连接）
24. **xterm 组合态复位唯一入口**（v1.0.41，renderer.js `resetTermComposition`）：xterm 5.x 的 `CompositionHelper._finalizeComposition` 会把**隐藏 textarea 的内容**当作用户刚输入的文字 `triggerDataEvent` 发给 SSH（异步分支 `substring(start)`、同步分支 `substring(start,end)`），而 textarea 平时就残留按键字符（实测敲一次空格后 `textarea.value === " "`），组合位置又可能是上次输入法组合的旧值 → **"复位组合态"这个动作本身会把残留字符插进命令行**（用户实测 `df -Th` → `df -Th T`）。两道保险：① 只在 xterm 真卡组合态（`_compositionHelper.isComposing || _isSendingComposition`，取不到退回 DOM `.composition-view.active`）时才派发 `compositionend`；② **派发前先清空 textarea**，冲刷内容恒为空。三处调用点（空格兜底 / 失焦·聚焦复位 / 死键 229）统一走它
25. **SFTP 上一级与慢读取反馈**（v1.0.41，renderer.js `sftpGoUp`/`sftpParent`/`loadSftpList` + main.js `sftp:list`）：① 已在根目录（H3C 会话常见 path=`/`）时旧版仍重读同目录 → 改为直接提示、不发请求；② `sftpParent` 认 `flash:/`、`cfcard:/` 设备文件系统根（旧版会切出 `flash:` 这种不存在路径）；③ 发起读取立刻状态栏「正在读取 …」、结束换「已读取 …（N 项）」/失败报原因——设备慢也不再"点了没反应"；④ readdir 40s 超时时，**无传输任务（`hasActiveTransfer`）在跑才 `resetSftp`**：挂死请求会堵住设备串行 SFTP 通道，不重置则后续每次点击都再等 40s；有传输在跑不动它（重置会掐断在传文件）

26. **传输取消/超时语义**（v1.0.43，lib/ssh-client.js）：取消或 120s 假死超时一律 **reject `code:'CANCELLED'`** 并**保留本地/远端半成品**（下载侧用 `settled=true` 阻止 `settle()` 按大小不符 unlink）；调用方记续传点、UI 明示"已取消(可续传)"。旧版取消只 destroy 流、不结算 → `ws 'close'` 把 promise resolve 成"成功" → 走校验分支删半成品且记不下续传点。**真失败仍按原逻辑删残缺 + 报错**
27. **后台开标签模式**（v1.0.43，renderer.js `connectToServer(session, { background: true })`）：批量入口（会话列表批量/菜单连接选中/JMS 批量/H3C 批量/已保存连接批量）传 `background` → 不切激活标签、不抢键盘焦点；无激活标签时仍走前台。**注意**：后台标签的 pane 不在 DOM 里 → 先按 80x24 建 PTY，点开时 `activateTab → fit + scheduleRefit` 自愈。另修：`renderLayout()` 重建容器 DOM 会让焦点掉到 body（旧版被 `activateTab` 内 `term.focus()` 掩盖），现由 `activateTab` 与后台模式分别补回（用户正在输入框打字时不抢）
28. **敏感输入不落盘**（v1.0.43，main.js `isSecretInput`）：`ssh:write` 支持 `opts.noLog`；并兜底"待写入文本包含该会话密码(长度≥3)"→ 一律跳过 `recorder.writeInput` 与会话日志。自动填充密码（renderer 传 `noLog`）是主要来源；**登录宏仍照常记录**（审计需要，含密码时由兜底命中）。Telnet 密码不走本条链路
29. **xlsx 依赖**（v1.0.43）：`package.json` 指向 SheetJS 官方 tarball `xlsx-0.20.3`（非 npm registry —— npm 线止于 0.18.5 且有 2 个 high 无法修复）。`npm ci`/CI 需能访问 cdn.sheetjs.com；`npm audit` 不再跟踪它。评估与 PoC 见 `docs/deps-xlsx-evaluation.md`

30. **传输失败的可见性**（v1.0.44，renderer.js `onSftpDone` + lib/ssh-client.js）：传输行只在"首个进度事件"创建，**读失败/零字节失败的文件不会有行** → 用户看到的是"点了下载没反应"。规则:① 下载结束按 `failed` 列表补出「✗ 失败」行（含原因）;② 部分失败必须点出失败数（**不能被"已下载"掩盖**）;③ 主进程对逐文件失败写 `[SFTP]` 日志（排障唯一依据）;④ **读/写任一出错成对销毁两个流**（否则本地 0 字节文件写句柄泄漏,实测进程 lsof 可见残留 fd）;⑤ 远端报 0 字节时留痕（无法区分"真空文件"与"设备撒谎"）

31. **分组层级与命名**（2026-10-30，lib/session-store.js + renderer.js）：① 树形/列表/网格共用同一份 `groups.parent_id` 数据；列表与树形共用 `buildGroupHierarchy/renderGroupHierarchy`（列表不折叠，仅缩进），修复"列表模式子分组不合并、目录结构不一致"；② 分组名从**全局唯一**改为**同一父级下唯一**——旧库 `name TEXT UNIQUE` 启动时自动重建 groups 表（保留 id），唯一性由部分索引 `ux_groups_root_name`（根级）与 `ux_groups_sibling_name`（同 parent_id）保证；不同父级允许同名（如 `生产/网络` 与 `测试/网络`）；③ 导入/旧 `group_name` 迁移只按**根级**名称解析；会话弹窗分组下拉显示完整路径（`父组 / 子组`）；④ 拖拽移动会话改用整行完整字段（私钥/口令/编码/协议/登录宏/跳板机/标签色），避免 updateSession 整行覆盖导致丢配置。回归：`verify-group-views.js`、`verify-group-name-unique.js`

32. **弹窗焦点锁（导出密码无法输入）**（2026-10-30，renderer.js + preload.js + main.js）：导出加密备份的「设置导出密码」弹窗打开后，原生菜单关闭/终端重聚焦/堡垒机 webview 可能把焦点抢回终端，随后按键被 BODY 兜底转发进终端 → 密码框永远为空（实测复现）。修法：① `focusModalInput` 立即聚焦 + rAF/50/250/500/1000/2000ms 补聚焦；② 全局 `focusin`/`focusout` 守卫：焦点落到弹窗外时拉回最上层弹窗第一个可输入元素；③ 全局 keydown：弹窗打开且焦点不在弹窗内时绝不把按键转发给终端；④ **v1.0.48 加固**：导出流程去掉原生 `confirm()`（数量/加密说明并入密码弹窗），避免 Windows 上 confirm 关闭后的焦点恢复抢走密码框；新增 `window:focus` IPC（主进程 show/focus + webContents.focus）恢复 OS 级焦点；弹窗打开期间暂停 `bastionFocusCheck`，避免 webview 每 500ms 抢焦点。同时统一密码长度口径为 **8 位**（前端标签/渲染层校验/`sessions:export` 后端校验；旧 4 位备份仍可导入）。回归：`verify-export-password.js`（9/9）；⑤ **v1.0.49**：导入加密备份时导入弹窗仍开着、密码弹窗叠在上面，旧 keydown 守卫用 `querySelector` 取到背后的导入弹窗，把按键抢到导入框 → 新增 `topVisibleModal()`（DOM 中最后一个可见 `.modal`）统一用于 keydown/focusin/focusout/bastionFocusCheck。

33. **H3C 自签名证书放行**（2026-11-03，lib/h3c-api.js）：诊断包 `Polaris-bastion-diag-2026-11-03-03-38-58.json` 实测同一 `accessUrl` 前两次返回 `net::ERR_CERT_AUTHORITY_INVALID`、第三次才成功。根因：`app.on('certificate-error')` 只对 webContents 生效，`session.fetch()` 走 Chromium 网络栈时不触发该事件。修法：对 `persist:bastion` 会话安装 `setCertificateVerifyProc((_req, cb) => cb(0))`，与内置浏览器放行口径一致；只作用于堡垒机专用 partition。回归：`verify-h3c-cert.js`（自签名 HTTPS + `window.api.h3cTree`）。


34. **右侧堡垒机下拉同步**（2026-11-03，renderer.js）：左侧新建 JMS 服务器时 `baseUrl` 为空，右侧下拉会过滤掉；`jmsDoSave` 只刷新左侧 JMS 弹窗下拉，`jmsDoLogin`/`jmsDoMfa`/`jmsDeleteServerCompletely` 同样没有刷新右侧 → “右侧堡垒机获取不到左侧创建的连接信息”。修法：保存/登录/MFA/删除后统一调用 `bastionRenderServerSelect()`，保存后同时 `renderSessionList()`。回归：`verify-bastion-server-sync.js`（4/4）。

35. **检查更新 + Windows 自动更新**（2026-11-03，main.js/preload.js/renderer.js + electron-updater）：① 检查：`app:checkUpdate` 用 Electron `net.fetch` 查 GitHub Releases latest，`compareVersions` 判断 `hasUpdate`；`app:openRelease` 仅允许本项目 Release 地址。② 自动下载/安装：`electron-updater` + GitHub provider，electron-builder 生成 `app-update.yml`；仅 **Windows 安装版**（`app.isPackaged && win32 && !PORTABLE_EXECUTABLE_DIR`）走「下载 → 进度 → 重启安装」，便携版/开发版/非 Windows 回退打开下载页。③ CI 上传 `latest.yml`/`.blockmap` 并随 Release 发布；安装包 `artifactName` 用无空格点号，确保与 GitHub 资产名一致。④ 未签名发布 → `win.verifyUpdateCodeSignature=false`。回归：`verify-check-update.js`（6/6）、`verify-about.js`（15/15）。


36. **堡垒机浏览器显示优化**（2026-11-03，src/index.html/styles.css/renderer.js + main/preload）：① 工具栏去掉重复标题，清除历史收进「⋯」更多菜单（隐藏 DOM/ID 保留，兼容 verify-bastion-clear）；② 空态/加载/错误态改为结构化（图标/标题/说明/配置/重试），不再用 `textContent` 覆盖 `#bastion-empty` 导致按钮消失；③ 错误态显示重试、隐藏配置；④ 更多菜单：系统浏览器打开、复制地址、重置缩放、清除历史；新增 `app:openExternal` 仅允许 http/https；⑤ 双击缩放百分比恢复 100%，拖动面板宽度后自动 `bastionFitToWidth`；⑥ 当前页信息行为空时 CSS `:has` 自动隐藏。回归：`verify-bastion-browser-ui.js`（8/8）。


37. **空格被 xterm 组合态吞掉的自恢复**（2026-11-03，renderer.js）：调试日志出现 `KEY '␣'` 但无 `SEND`，失焦/聚焦后恢复 → xterm 的 CompositionHelper/输入法会话卡住，xterm 未产生 `onData`。修法：空格 keydown 保留原有 `resetTermComposition`（确认卡住才复位，避免空 SEND）；额外 `armSpaceWatchdog` 250ms 检查本次空格是否产生输入，没有则 `textarea.blur()/focus()` 重建输入法会话（**不自动补发空格**，避免真实组合双空格）；KEY 日志补 `ime=0/1 kc=<keyCode>`。回归：`verify-space-composition-flush.js`（6/6，新增 disableStdin 模拟吞键 → RECOVER）。


38. **nologin 账号识别**（2026-11-03，renderer.js + mock/fake-shell.js）：现场 `STATUS connected` → `RECV 45B`（`\r\nThis account is currently not available.`）→ `closed`；认证成功但目标账号 shell=`/usr/sbin/nologin`，服务器立即断开。修法：`onSshData` 检测该消息 → `tab.noLogin=true`、状态栏提示、`dlog('NOLOGIN')`；`closed` 时在终端写明原因与处理方式（换有 shell 的账号 / `usermod -s /bin/bash <账号>`）；`scheduleReconnect` 跳过 nologin（账号问题重试无意义）。mock 支持 `account=nologin` 模拟。回归：`verify-nologin-hint.js`（5/5）。


39. **堡垒机配置弹窗遮挡修复**（2026-11-03，index.html/renderer.js）：`bastion-cfg-modal` 缺少右上角 ✕（只有底部「关闭」）；且打开时 bastion-webview（Electron guest view）可能盖住宿主弹窗。修法：补 `#bastion-cfg-x` 并绑定 `closeBastionCfg`；`openBastionCfg` 时 `webview.style.visibility='hidden'`，关闭时若无其它可见弹窗再恢复（`setBastionWebviewForModal`）。回归：`verify-bastion-browser-ui.js`（9/9）。


40. **H3C 证书放行时机**（2026-11-03，main.js + lib/h3c-api.js）：Electron `setCertificateVerifyProc` 的结果会被网络服务缓存；H3C webview 先登录时可能把 `ERR_CERT_AUTHORITY_INVALID` 缓存下来，h3c-api 首次请求才懒安装放行已来不及。修法：`app.whenReady` 一开始（任何 webview/请求之前）对 `persist:bastion` 安装 `callback(0)`；h3c-api 保留懒安装兜底，并在捕获 `ERR_CERT_*` 时重新安装 + 重试一次（诊断包实测手动重试第三次才成功）。回归：`verify-h3c-cert.js`（含 webview 先走自签名 HTTPS 再调原生 API）。

41. **会话导入/导出只保留 Excel(.xlsx) + 导出密码加密**（2026-12，lib/session-ipc.js + lib/sessions-xlsx.js + lib/xlsx-secure.js + renderer.js）：产品要求砍掉多格式导入导出，只留 xlsx；并进一步要求**导出时单独设置密码、导出文档用该密码加密**。① **删**：加密备份(.polaris，CSV+AES)的导入/导出、Xshell(.xsh)/iTerm2(JSON)/SSH config **选文件**导入（`sessions:importExternal` + `parseIniText`）、手动粘贴文本（`parseHostLines` + `#import-text`）；② **导出**：`exportSessionsToXlsx()` 弹 `#file-pwd-modal`（`promptFilePwd('set')`，≥8 位 + 两次一致，与 App 解锁密码无关、不落盘）→ `sessions:export` 收密码，内存生成工作簿（`lib/sessions-xlsx.js` 第一张 `会话列表` 列序 = 导入模板 `名称,主机,端口,用户名,密码,分组`，第二张 `说明` 写明已加密）→ `lib/xlsx-secure.js`（officecrypto-tool，ECMA-376 Agile）加密 → **只写加密字节**；保存框只允许 `.xlsx`、缺扩展名补 `.xlsx`，状态栏提示「已导出 N 个会话(密码加密)」。③ **导入**：`accept=".xlsx"` 硬校验；`sessions:openXlsx` 先探测 `isEncrypted`——明文模板直接解析，加密文件回 `needPassword` → 弹同一个密码框（`promptFilePwd('enter')`，隐藏确认框）→ `decryptXlsxSafe()` 解密后进 `rowsToSessions` 预览；**密码错弹窗不关**，错误显示在 `#file-pwd-msg` 让用户重输。密码框叠加在导入窗上时必须靠 `topVisibleModal()`（最后一个可见 modal）+ `focusModalInput()`，`#file-pwd-modal` 放在 `#import-modal` 之后。④ **`~/.ssh/config` 一键导入保留**（独立入口：空态卡片/新手引导/命令面板，导入窗内按钮已删），它读系统配置、不是文件导入格式，`lib/ssh-config.js` 与 `verify-ssh-config.js`（41 条纯 Node）不动。⑤ 依赖 `officecrypto-tool` 惰性加载、必须在 `dependencies`（打包要带）；e2e 用 `POLARIS_TEST_EXPORT_PATH` 绕开原生保存框。⑥ 回归：`verify-sessions-xlsx.js`（**79** 条纯 Node：结构/明文往返/Agile 加解密/密码口径/源码守卫/依赖）、`verify-export-encrypt.js`（**36** 条 e2e：短密码拒绝、文件无明文、导出 UI、错/对密码导入、明文模板免密码）、`verify-ssh-config-import.js`（15 条 e2e，已去掉 importExternal 段）。
42. **一个会话多套登录账号 + su 多账号切换**（2026-12，lib/session-store.js + lib/session-ipc.js + renderer.js）：默认账号仍存 `username/password` 列；其他账号存加密 `accounts` 列 JSON `[{id,label,username,password,suPassword}]`（私钥/口令/跳板随连接共用；`suPassword` 是该账号被 `su` 时的密码，可留空=用登录密码）。连接前多账号且非后台任务弹 `#account-picker-modal`，解析顺序「显式 accountId > 记住的选择（localStorage `polaris.lastAccount.<id>`）> 默认」；`tab.session` 是合并当前账号的副本、`tab.defaultCreds` 始终是默认账号，保存 root 密码/改标签颜色/复制/重连一律走 `sessions:update` 部分更新，未传字段保留库内原值。**已连接 SSH 会话可用标签右键「👤 切换账号（su）…」/ 命令面板 / 手敲 `su` 不重连切账号**：`suTargetOptions()` 永远给 root（`id '__root__'`）+ 已保存账号（默认账号也可切回，root 名不重复），`pickSuTarget()` 默认选非当前、非 root 的账号；密码链 root → `su_password` > root 账号 `suPassword` > 登录密码，其他 → 账号 `suPassword` > 登录密码 > 本次输入，**绝不发当前登录密码去 su root/其他账号**；命令统一 `suCommandFor()`（拒绝空/前导 `-/控制字符，单引号安全构造），手敲目标由 `parseSuTargetName()` 识别。失败计数 `suFailsByUser`/`suAutoBlockedByUser` **按用户熔断**（root 双写旧 `suFails`/`suAutoBlocked` 兼容，旧 root 计数不连坐其他账号）；`SU_MAX_FAILS=2`。**v1.0.8 起**取消「记住到本会话」勾选：用户确认 su/root 密码即自动保存；普通会话 root 写 `su_password`、其他账号写 `accounts[].suPassword`（加密列）；临时会话（`bastion-N`/`jms-N`/空 id，不在 SQLite `sessions` 表）改走 `suPw:get/set` → 数据目录 `su-passwords.json`（`safeStorage` `enc:v1:`，0600，按资产身份 `suPwLocalKey()` 记账，其他账号 key 追加 `|user:<username>`），`connectToServer()` 时回填 `session.su_password` 与 `session.__suExtra`。xlsx 导出只导默认账号，堡垒机/老会话保持单账号口径。回归 `verify-session-accounts.js`（78 纯 Node）+ `verify-session-accounts-ui.js`（38 e2e）+ `verify-su-root.js`（21 e2e，含多账号 ops/自动保存/Ctrl+C）+ `verify-autopw-guard.js`（31 纯 Node）；`--pure` **16/16 551 断言**；mock 多用户 su 用 `MOCK_SU_PW_USERS='{"ops":"ops123"}'`，普通命令回车回显 CRLF（否则提示粘连），编程式连接多账号会话须 `skipAccountPicker:true` 免得弹框卡死。
43. **一次性连接沿用主连接的主机指纹口径**（2026-12，main.js + renderer.js）：系统探测/批量执行/AI run_command 都是后台另开的 SSH 连接，必须把 `verifyHostKey`/`autoTrustHostKey` 从 settings 一路传到 `connectOpts.withHostVerify`。漏传的后果不是「多弹一次框」而是**主进程被同步原生框冻死**：主连接 `verifyHostKey=false` 不写 known_hosts → 后台探测按默认校验 → 首次信任框无人点击 → 终端/心跳/CDP 全部卡住（2026-12-08 e2e 实测，曾误判为多账号 bug）。回归 `verify-host-trust.js` #22–#29。

## 运行与调试

```bash
# dev（自动 mock）
POLARIS_LOCK_DIR="$PWD/.polaris-data" ./node_modules/.bin/electron . --dev --no-sandbox --disable-gpu
# 正式版编译（本机）
npm run dist   # release/mac/Polaris.app（未签名）
# CI 产物：仅 Windows 便携版 Polaris.<v>.exe（GitHub Releases 附件）；macOS 由本机 `npm run dist` 产出 release/mac/Polaris.app（未签名，CI 不编 macOS）
# e2e 验证（会 pkill electron，测完重启）
node verify-<功能>.js
```

- **发布流程**：`git tag vX.Y.Z` → `git push origin <tag>` → GitHub Actions 编译 Windows → 自动创建 Release 并附 `.exe`
  **只推 main 不会出 Release**（workflow 的 release job 条件是 `refs/tags/v*`）；CI 不编 macOS、也不再向 gitee 同步产物（gitee 只留源码仓库）
- 真实环境：JumpServer `jms.example`（admin / 密码见本地 `~/.jms-terminal/jms-servers.json` 或用户提供），PVE 资产 `pve.example`（root，经 KoKo 网关 2222）；H3C 参考 `h3c-bastion.example`（HAR 已入 .gitignore）
- 日志：`数据目录/logs/app-*.log`（全量）；调试面板 🧾 → ⬇ 下载日志
- verify 脚本：`verify-bastion-merge.js`（堡垒机入口整合回归）、`verify-sftp-*.js`、`verify-bastion-*.js`、`verify-h3c*.js`、`verify-ctxmenu*.js` 等 40+ 个（CDP e2e，自建 electron + 调试端口 + 临时数据目录）

## 待办 / 已知边界

- **正式版未签名**（Gatekeeper 需右键打开或系统设置放行）：package.json build 无 sign/identity/notarize 配置，CI 产物同样未签名；**macOS 仅 x64**，arm64 机型需本机 `npm run dist` 自行编译（用户已决定暂不做签名相关）
- **H3C 资产 SFTP 根目录取决于 H3C 网关配置**（非 JumpServer sftp_home），家目录探测会自动回退（服务端配置，app 无法改）
- **堡垒机面板为 Electron `<webview>` 嵌入**（guest view），受宿主层叠顺序限制，已在分隔条拖动与锁屏时显式隐藏（Electron 固有限制）

**已解决（2026-08-23）**：SFTP 断点续传磁盘化（跨重启续传，lib/sftp-partials.js + hostId 键）；SFTP 大批量压测（verify-sftp-stress.js + verify-sftp-partials.js）；工作目录调试产物清理（long_text_*.txt / polaris-logs-*.zip 已删并 gitignore）

**已解决（2026-08-25，历史会话复盘）**：**历史最高频问题——左侧堡垒机（尤其 H3C）获取不到资产列表 /「未捕获到资产」**，跨 4 个会话出现 15+ 次。它是一串根因而非单个 bug，已在 v1.0.2→v1.0.12 逐个铲除，关键节点：v1.0.2 `4ac370d`（API 写死 getAccessViewTree → 改读浏览器真实请求体 paths）、v1.0.3 `c7a28de`（钩子注入死锁）、v1.0.8/9 `8b331c2` + `5c63ff2`（**根因**：注入脚本正则被宿主模板解码破坏 → 钩子永远进不去）、v1.0.12 `f5b5401`（H3C 会话保活放宽到面板隐藏也运行）、08-25 未打 tag（JMS/H3C 共性问题：折叠层级把资产藏起来 → 登录后默认展开）。**判断依据**：v1.0.13 起用户抱怨转移到显示层（分组重复 `df6f473`、收藏分组 `66d4184`/`2a8fffc`/`471aab2`，均已修），资产捕获链路本身是通的（确认 870/879 台设备 dirs 含根），当前 v1.0.18「获取不到资产列表」本体不再出现。**遗留**：SFTP 偶发目录读取超时/大文件传输失败——根因是 v1.0.11 加的 stat 探测挂住 H3C 串行 SFTP 通道，v1.0.17 `5dbb8ef` 移除修复，v1.0.18 `0076967` 加 [SFTP] 调试日志，等真实设备复现后按日志收尾
- **UI 布局优化**（`docs/layout-redundancy.md`，2026-08-23 分析）：**A1/B1/B2 已完成**（2026-09-11 核对），**A2 已完成**（2026-11-03：堡垒机下拉只留 tabs 覆盖不到的站点——左侧 JumpServer 服务器 + 已有资产的堡垒机 URL，按来源分组，无额外站点时整个下拉收起；`bastionSelectServer` 仍支持 `B:id` 双击资产链路并同步标签高亮）。剩 A3（工具栏 🌐 与分组右键入口轻度重复）、A4/A5、B3/B4/B5 为可选体验项
- **主题/字体优化**（`docs/theme-font-optimization.md`）：T1–T4 已实现；v1.0.8 起 10 套主题改为 Tabby/iTerm2 精选配色（每套带 ANSI 16 色，署名见 `NOTICE`）
- **回归与 CI**：全量入口 `node run-verify.js`（入库；`--pure` 纯 Node / `--e2e` / `--only=` / `--retry=N`，默认对失败脚本重跑 1 次以吸收 CDP/mock 抖动）；CI 两道——`build-windows.yml`（tag `v*` 出包发 Release）+ `test.yml`（push/PR 跑 `run-verify.js --pure`）。已知红灯 3 例（debug-log / space-composition-flush / vim-real，与本轮改动无关）见 `docs/verify-known-red.md`

**已解决（2026-09-01，v1.0.35→v1.0.40）**：
- **SFTP 大文件上传加固**（v1.0.35）：进度节流（lib/sftp-progress-throttle.js，高频进度不再打满渲染层）、120s 传输假死看门狗（连接假死主动终止）、stat 30s 超时（H3C 串行通道挂住不阻塞）；断开/关标签清空传输记录、彻底移除启动自动连接（v1.0.35）
- **性能**（v1.0.37）：主终端 xterm WebGL 渲染（GPU 不可用自动回退 canvas）、scrollback 5000→3000、启动延迟加载堡垒机资产（300ms 后异步）
- **main.js 拆模块 + 命令补全 + macOS 启动提示 + H3C 收藏持久化 + 节流文件切换修复**（v1.0.38，见关键技术决策 18-23）
- **堡垒机连接编辑入口**（v1.0.39/40）：新建连接自动展开子区 + H3C 资产区块头「编辑连接」——用户"左侧连接没编辑功能"根因是已保存连接子区默认折叠 + 资产区块头无编辑入口，非功能缺失
- 完整回归：14 项 verify 脚本全过（含 verify-pack-upload 抓到节流文件切换回归并修复）

**遗留**：macOS 双击启动网络限制**根治需公证**（无 Apple 证书，短期保留启动器方案）；`docs/layout-redundancy.md` 仅剩 A3/A4/A5、B3/B4/B5 可选体验项（A1/A2/B1/B2 已完成）；H3C 网页收藏若要彻底 SQLite 化（跨设备/清 localStorage 也不丢）需读取 H3C 网页 localStorage 结构设计捕获，当前靠"保留 localStorage"兜底。

**已解决（2026-09-10，v1.0.41）**：
- **输入法残留被当输入发到服务器**（renderer.js）：用户报「敲 `df -Th` 回车，服务端收到 `df -Th T` 报 `df: T: 没有那个文件或目录`」。日志取证：空格键每次出现两条 SEND（一条多余的空串/`" T"`，一条正常空格），多出的内容来自 xterm 组合冲刷（见技术决策 24）。修法：统一入口 `resetTermComposition`（只在真卡组合态复位 + 复位前清空 textarea）。复现/回归 `verify-space-composition-flush.js`（改前逐字复现 `SEND " T"`，改后 4/4 通过）；`verify-vim-space.js`（原"vim 退出后空格失效"修复）无回退
- **SFTP「⬆ 上一级」点了没反应**（renderer.js + main.js）：根目录空转 + readdir 超时后通道不重置（后者是"越点越坏"的放大器，用户 [SFTP] 日志里 8 次 `readdir path:"/"` 40s 超时即此）。修法见技术决策 25。回归 `verify-sftp-up.js`（6/6）、`verify-sftp-panel.js`（5/5）
- **备用屏切换乱抢焦点**（v1.0.42，renderer.js `onBufferChange`）：补焦点加两道前提——只对**当前标签**补（后台标签不抢）、焦点停在别的输入框（`INPUT/TEXTAREA/contentEditable`）时不补。原来远端任何全屏程序切备用屏都会把用户正在别处输入（搜索框/路径框/堡垒机地址框）的焦点拽回终端。回归 `verify-bufferfocus.js`（4/4）、`verify-vim-real.js`（5/5，真实 vim 退出后仍能输入）
- **H3C/批量连接抢焦点（2026-09-11 未发版已修）**：`connectToServer(session, opts)` 加 `background` 后台模式（不切激活标签、不抢焦点），5 个批量入口全部传入；连带修掉 `renderLayout()` 重建 DOM 后焦点掉到 body（旧版被 `activateTab` 内的 `term.focus()` 掩盖）。回归 `verify-batch-focus.js`

**已解决（2026-09-11，v1.0.43）**：本清单 `docs/issues-2026-09-11.md` 的 #1～#12、#14、#15 与"三条新发现"全部完成（#13 需用户决定是否改写 git 历史）。要点：敏感输入不落盘、取消传输保留半成品+可续传、批量传输并入加固管线、危险命令确认覆盖 6 类一键入口(含 batch:exec)、批量连接不抢焦点(后台模式)、多堡垒机资产按 bastionUrl 分键、关闭命令记录后补全失效等交互四修、终端行残留两处防护、xlsx 换官方 tarball 且 `npm audit` 清零、verify 脚本端口全库去重 + `freePort` 校验真空闲、过时 verify 脚本清理（删 2 重写 1）。回归：19 个 verify 脚本全绿 + `npm run dist` 打包通过并已装入本机 /Applications。

**已实现（2026-11-11，v1.0.13）**：**「文件夹下载 / 多文件下载失败」五个成因全修**——① `walkRemote` 子目录 `readdir` 失败不再整批抛错（记失败项 + 继续，界面出「✗ 失败」行）；② 批量下载失败项**串行重试**一次（H3C/KoKo 串行 SFTP 设备上"并发 2 路部分文件失败、单文件正常"正是这个原因，`retried:true` + 日志「下载重试成功」，重试前 `getSftp` 重开通道）；③ 符号链接按 `stat` 跟随判真实类型（链接到目录继续递归 + `visited` 防环）；④ `sftp:downloadMany` 对 `isDir:false` 条目 stat 兜底；⑤ 批量进度 `total` 不再被回调参数遮蔽（此前总进度恒 100%）。附带：`friendlyDownloadError` 按错误码补提示（ENAMETOOLONG/ENOSPC/EISDIR/EPERM）、递归时先 `mkdirSync` 本地子目录（空目录不再丢）。回归 `verify-sftp-download-many.js` 16/16（修复前 5/11）。

**已实现（2026-11-11，v1.0.14）**：**修「AI 对话区文字不能复制」+「Ctrl+C 不生效」**（用户同一份日志，同一根因）——全局 keydown 兜底（BODY 焦点）对每个按键 `preventDefault()` 后合成 `KeyboardEvent` 转发给终端：一方面把 ⌘/Ctrl+C 的**原生复制**一起吞掉（AI 对话区不可聚焦 → 点过面板焦点就掉 BODY），另一方面合成事件**没带 keyCode**（日志 `KEY 'c' ^ … kc=0`）→ xterm 键码映射拿不到 → 静默丢弃（`SEND` 一条都没有，Ctrl+C/Ctrl+D/Tab/字母全废）。修法：`#ai-chat` 加 `tabindex="-1"` + mousedown 取焦点；`hasSelectionOutsideTerm()` 命中时放行 ⌘C（不 preventDefault、不转终端）；合成事件 `Object.defineProperty` 补 `keyCode`/`which`；合成事件打 `__polarisSynthetic` 防递归；对话区 ⌘A = `selectAllInRegion`；每条消息「📋」+ 代码块「📋 复制命令」（`window.api.copyText`）；`.ai-*` 补 `user-select: text`；对话区组合键不转发（避免无声 `^C` 打断远端命令）。回归 `verify-ai-copy.js` 11/11（修复前 1/9）、`verify-key-forward.js` 7/7（修复前 3/7）。

**已实现（2026-11-11，v1.0.12）**：**DeepSeek 默认改 OpenAI 兼容端点**（`https://api.deepseek.com/v1` + `format:openai`，实测工具调用正常），Anthropic 兼容端点（`…/anthropic` + `format:anthropic`）作为备选模板保留；**端点与格式必须配套**，`migrateDeepSeekUrl` 按各厂商 `format` 补对应地址（否则空地址的 openai 厂商会被补成 `…/anthropic` → `…/anthropic/chat/completions` 404）。回归 `verify-ai-config.js` 11/11。

**已实现（2026-11-11，v1.0.11）**：**修「AI 功能用不了」+ 工具栏「调试」移入菜单栏**——
① 用户填了 DeepSeek Key 仍发不出消息,根因是配置缺失时**静默回落**:新厂商 `url` 为空 → 请求偷偷发到 `https://api.anthropic.com/v1/messages`,界面只有 `HTTP 401/404`;`model` 为空 → 静默用 `claude-sonnet-5` 请求 DeepSeek → 400。现 `main.js` `ai:chat` / `lib/session-groups.js` `ai:suggestCmd` 在 url/model 为空时直接返回可读错误,`aiSend` 发送前校验并自动展开 ⚙,`lib/ai-stream.js` 新增 `aiErrorHint`(401/403 Key 无效、402 余额、404 地址或模型名、429 限流、5xx 服务端)。② ⚙ 新增「快速模板」(`AI_VENDOR_PRESETS`:DeepSeek/OpenAI/DashScope/智谱/Moonshot/Anthropic/OpenRouter),选中即填地址+协议+模型(Anthropic 格式的 base 不带 `/v1`,否则 normalize 会拼成 `/v1/v1/messages`);「＋ 新增厂商」默认即 DeepSeek 可跑通配置。③ 工具栏「调试」删除,入口移到菜单栏「调试」(紧跟「帮助」);**新增菜单项必须同步登记 `preload.js` `onMenu` 白名单,否则点击静默无反应**(本次踩过)。回归 `verify-ai-config.js` 10/10(含可选 `POLARIS_AI_KEY` 真实连通性)。

**已实现（2026-11-06，v1.0.10）**：**修「输入法死键吞字符」**——IME 卡在假组合时字符键只出 `KEY 'Process' kc=229`、无任何 SEND（命令打不进，仅退格/回车有效）。旧门槛「连续 3 个死键」被用户「2 连发 → 退格 → 2 连发」的节奏复位，永不触发。改为**时间窗 + 延迟判定**：每个 229 各自排 150ms 结算，期间无 `compositionstart` 才算死键，3s 内累计 2 个即 `blur()+focus()` 重建 IME 会话；跨窗口不累计；`compositionstart` 清空统计。同时修掉"真字符清计数"从未生效的问题（xterm 处理普通按键后 `stopImmediatePropagation`，只有 229 能到 ta 的 keydown）→ 改用 `term.onData`。状态栏提示放开到全平台、每终端一次。回归 `verify-ime-deadkey.js` 9/9（修复前 6/9）。

**已实现（2026-11-06，v1.0.9）**：**终端打开浏览器链接**——此前终端里的 URL 只是死文本。现由 `registerTermLinks`（`term.registerLinkProvider`）识别 `http/https` 链接：悬停下划线/手型光标 + 状态栏提示，⌘/Ctrl+点击走 `app:openExternal` 打开系统浏览器；裸点击仍归拖选。要点：range 按单元格宽度算（CJK 占两列，用字符串下标会点偏）；折行按 `isWrapped` 拼回；主进程保留 http/https 白名单，另加 `POLARIS_TEST_NO_EXTERNAL=1` 测试钩子。回归 `verify-term-links.js` 28/28。

**已解决（2026-11-06，v1.0.8）**：**自动锁定后无法输入密码**（用户反馈，已用 `verify-autolock-input.js` 复现并修复）——根因是锁定覆盖层没守住焦点：① 点卡片空白处 → 焦点掉到 BODY → 全局 keydown 的"BODY 兜底转发给终端"把密码字符发到 SSH 会话；② 弹窗开着时锁定 → 弹窗焦点锁（`focusin`/`focusout`）把焦点抢回弹窗输入框；③ 命令补全面板 z-index 1000 浮在锁定层（300）之上。修法：锁定期全局 keydown 一律路由到 `#lo-pw`（Enter 解锁/Backspace 删除，不 preventDefault 正常字符）、覆盖层 mousedown 抓回焦点、`lo-pw` blur 抓回、弹窗焦点锁锁定时让位、`refocusTerminal`/`sftpRefocusTerminal` 锁定时不抢、窗口 focus 回密码框、`.lock-overlay` z-index → 1200

**已解决（2026-09-15，v1.0.44）**：用户报「SFTP 点击下载后没有任何反应」。现场取证（直接查运行中的 app）：进程仍持有 4 个残留写 fd、`sftp-partials.json` 有 0B/2106B 两条失败记录、本地落下 3 个 0 字节文件、app 日志**无任何下载记录**、面板截图**无任何传输行**。根因是"失败文件零进度 → 不建行 + 不写日志"，叠加"读错不销毁写流 → fd 泄漏"。修法与回归见技术决策 30 与 `verify-sftp-download-fail.js`(7/7)。

**已实现（2026-11-12，v1.0.15）**：**「点 SFTP 直接用本机 WinSCP 打开这个会话」**（Windows-only 外链，不集成引擎）——
上一轮评估已否决"把 WinSCP 当引擎"（GPLv3 + 17 个 C++Builder `.cbproj` + VCL 无公共 C ABI，见 `docs/decision-winscp-integration.md`），
本轮只做外链且**升级为默认行为**（用户要求自动登录，据此推翻了原"密码不进 URL"的口径）。要点：
① 三档设置 `#set-winscp-mode`：`replace`（默认，点 SFTP 拉起 WinSCP，未装/失败回落内置面板）/ `button`（内置面板 + 工具栏按钮）/ `panel`（入口隐身）；
入口显隐只认 `state.winScp.installed`。② 参数 `sftp://账号:密码@主机:端口/ [-privatekey=<路径>] [-passphrase=<口令>]`，
user/password 一律 `encodeURIComponent`（否则 WinSCP 解析歪成"密码错误"）；堡垒机复合用户名整体编码、`displayHost` 只展示不连接；
主机指纹交 WinSCP 自己问（PuTTY 风格与 `known_hosts` 不通用）。③ 密码进 argv 的配套硬约束：**不落盘 + 不写日志**
（`redactUrl`/`describeCommand` 把密码与 `-passphrase=` 压成 `***`，`termDebug`/状态栏/`app-*.log` 只见 `sftp://user:***@host:22/`），
风险边界（同用户/本机管理员可见 argv）写进文档，不要就切 `button`/`panel`。④ 代码：新增 `lib/winscp-open.js`（纯函数，可注入
`platform/env/exists` 便于单测）+ `main.js` `winScp:detect|open`（`spawn` `detached:true` + `unref()`）+ `preload.js` 两桥接 +
`toggleSftpPanel` 抽出 `openInlineSftp()` 供回落；`POLARIS_WINSCP_PATH` / `POLARIS_WINSCP_DEBUG=1` 供自定义路径与排障。
⑤ 非 Windows 无感：`detectExe` 对 `darwin/linux` 返 `null`。回归新增 `verify-winscp-args.js` 25/25（纯 Node）、
`verify-winscp-open.js` 27/27（Electron + shell 桩）、`--pure` 13/13 脚本 128 断言。

**已实现（2026-11-12，v1.0.16）**：**修「WinSCP 报『不能获得 '.' 的真实路径』（错误码 4）」**——用户装上 v1.0.15 后一拉起 WinSCP 就弹这句、会话进不去。根因在 WinSCP 侧：建会话时先对 `"."` 发 `SSH_FXP_REALPATH` 当作家目录（`source/core/SftpFileSystem.cpp:2976` `FHomeDirectory = RealPath(L".")`；`SessionData.cpp:303` 默认 `SFTPRealPath = asAuto`），chroot 型服务端（JumpServer KoKo / H3C 网关 / `internal-sftp` chroot / 老 ProFTPD）对该请求直接回 `SSH_FX_FAILURE`（错误码 4）→ WinSCP 当致命错误抛出。Polaris 自己面板从不发 REALPATH（家目录 `exec pwd` + `readdir`），所以没这问题。修法：拉起命令追加 `/rawsettings SFTPRealPath=off`（`RealPath()` 改走 `LocalCanonify`、不发请求）+ 已知绝对路径作为 `RemoteDirectory`（优先级：面板当前目录 > 标签 `sftpPath` > 跟踪的 `shellCwd`；相对/未知不传）；要还原 WinSCP 原生行为设 `POLARIS_WINSCP_REALPATH=on`。代码：`lib/winscp-open.js` 加 `RAW_SETTINGS_DEFAULTS`/`buildArgs({rawSettings})`/`normalizeRemotePath()`/`realPathCompat(env)`；`main.js winScp:open` 组装 rawsettings 并在拉起日志记 `rawsettings=…`（无凭据）；`renderer.js winScpPayloadFor()` 加 `remotePath`。回归：`verify-winscp-args.js` 32/32、`verify-winscp-open.js` 32/32、`--pure` 13/13 脚本 135 断言。排障/手工绕过见 `docs/winscp-realpath-fix.md`。

**已实现（2026-11-12，v1.0.17）**：**WinSCP 排障日志可见**——用户贴回 v1.0.16 的调试日志导出一看，里面一条 `[WINSCP]` 都没有（只有 `FOCUS window blur … active=BUTTON#btn-sftp-toggle`）。查明是**日志可观测性缺口**：`main.js` 里 WinSCP 拉起/失败走 `appLog.log('main', …)`，它**只写 `数据目录/logs/app-*.log`，不转发渲染层调试面板**（面板只能看到经 `main:log` 转发的 `console.log` 系内容），于是「点 SFTP 后 WinSCP 到底起没起、`SFTPRealPath=off` 带没带」在面板上完全无痕。修法：① 主进程两处改 `console.log`（面板 + 落盘双写，内容仍是 `describeCommand` 脱敏后的命令行 + `rawsettings={…}`）；② 渲染层 `openSessionInWinScp`/`toggleSftpPanel` 新增 `dlog('WINSCP', …)`（`交给 WinSCP: 账号@主机:22 起始目录=…` / `WINSCP·错误 …` / `拉起失败 → 回落内置面板` / `本机未检测到 WinSCP`），只含账号/主机/路径，**永不写密码**；③ `verify-winscp-open.js` 的 sid 轮询失败会再点一次连接再等一轮，消除一次 mock 握手抖动连带 18 条断言全红的偶发。回归：`verify-winscp-open.js` 32→**37**、`--pure` 13/13 脚本 135 断言、key-forward 7/7、ai-copy 11/11、sftp-panel 5/5。发布说明 `docs/release-v1.0.17.md`。

**已实现（2026-11-13，v1.0.18）**：**H3C 资产协议识别（RDP / Web 不再当 SSH 连）**——用户给出真实流量 `bastion-5.har`，对照后发现 `dev.services.services` 的键**就是 H3C 的 proto 名**（实测 `ssh` / `rdp` / `Device_Storage_web`），而旧代码只认 `srv.ssh`/`srv.sftp`、其余一律当 `ssh`。后果：双击 RDP 或存储资产时 **拿 `proto='ssh'` 去 `POST /shterm/api/deviceAccess/accessUrl`**（堡垒机侧协议不匹配，还留一条失败访问记录），若真的拿到图形 token（`app:"mstsc"`、`fa:"网关:3389"`、`as:"…OTP:…"`，**没有 `pw`/`hn`/`pn`**）前端只能落到「堡垒机连接信息不完整」——用户完全看不出是资产类型不支持。规模：`-11.har` 全量复算 **854 台资产里 180 台（约 21%）不是 SSH**，旧版下都是"点了没反应/连不上"。

修法：① `src/renderer.js bastionParseDevs` 按服务键识别协议，新增 `protocols`（保留原始键，缺省 `['ssh']` 兼容老缓存）、`webUrl`（`services.<*web*>.url`，只收 `http/https`），`proto` 取 `ssh`→`sftp`→首个服务键，`port` 取所选服务端口（缺省 22）；② `bastionConnect` 开头用 `bastionAssetSupportsSsh()` **拦下非 SSH 资产、不发 `accessUrl`**，提示由 `bastionUnsupportedAssetMsg()` 生成（写明真实协议；有 `webUrl` 就指到右键「🌐 用系统浏览器打开」，否则让用户去 H3C 网页打开）；③ `handleAccessClientUrl` 先 `accessClientSessionKind(info)` 分类：`mstsc/rdp/vnc/guacamole/xfreerdp/spice` → `graphic`（明确"图形会话，Polaris 无法接管"）、缺 `pw`+`hn/pn` → `incomplete`、其余（含带 `app` 字段的 SSH token）→ `ssh`；④ 批量连接只连 SSH 资产并注明「跳过 M 台非 SSH」；⑤ 列表行非 SSH 资产加橙色协议徽标（`asset-proto`：`RDP`/`Web`/原始键，多协议并集）+ 名字压次要色（`.asset-nonssh`）+ `title` 写"双击查看说明"，右键菜单首项换成「ℹ️ 非 SSH 资产(RDP)，点此查看说明」、有 `webUrl` 增加「🌐 用系统浏览器打开」，SSH 专属项（连接/账号/断开/打开 SFTP）只对 SSH 资产出现。

回归：**新增 `verify-bastion-proto.js`（纯 Node，29/29）**——直接从 `src/renderer.js` 切出 `bastionTagPaths … // 合并:按 devId 去重` 区块 eval，覆盖 SSH / RDP / Web / `ssh+rdp` / `sftp-only` / 无 services（向后兼容）/ 树结构 / token 类型判定 / 真实 HAR 一致性（21 台 SSH 11 + 非 SSH 9 全部对上）；`verify-bastion-har.js` **6/6**（`-5.har` 小样本）/ **13/13**（`-11.har` 全量）：`findHar()` 支持 `POLARIS_HAR` 与 `-5.har`，小样本 HAR（只录一页 20 台）不再被「≥800 台 / >100 目录 / 多目录设备」阈值误报红，新增真实数据协议判定（⑦）与 DOM 徽标/文案断言（⑧）；`run-verify --pure` **14/14 脚本 164 断言**（原 13/135）；`verify-bastion-ui` 11/11 无退化。发布说明 `docs/release-v1.0.18.md`。
