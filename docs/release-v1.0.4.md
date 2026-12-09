# Polaris v1.0.4（2026-12-05）

默认外观对齐 cube-shell（Tango 主题 + 平台原生字体），并根治 macOS 15「本地网络」拦截内网连接的问题。Windows 版为**便携版**（免安装，每次启动自解压）。

## 新默认：Tango 主题 + cube-shell 字体

- **默认主题换成 Tango**（与 cube-shell 开箱一致）：终端黑底白字 + 经典 16 色，外壳 `#202124 / #3f4042 / #e4e7eb`、强调色 `#00A1FF`（原来是一片近黑的派生外壳 + 青色）
- 其余 10 套主题（Tokyo Night / Dracula / Nord / Solarized Dark / Gruvbox / One Half / Iceberg / Rosé Pine / GitHub Light…）全部保留，切换与旧配置迁移照旧（`dark` → Tango）
- **字体预设按平台裁剪**，只列该平台开箱自带的等宽字体：
  - **Windows：Consolas（默认）/ Lucida Console / Courier New（+ Win11 的 Cascadia Mono），字号 14**
  - macOS：Monaco（默认）/ Menlo / SF Mono
  - Linux：DejaVu Sans Mono（默认）/ Liberation Mono / Ubuntu Mono
  - 自装字体（JetBrains Mono、Fira Code、Nerd Font…）下拉末尾「自定义…」手填
- **界面字体**同样按平台裁剪：macOS 为 SF Pro / 苹方，Windows 为微软雅黑 / 思源黑体，Linux 为 Noto
- 升级只影响**还停在旧默认**的用户（主题 tokyonight、旧字体链、字号 13），自己选过的一律不动
- 解锁窗口光晕跟随主题外壳色，不再固定夜色

## 修复：macOS 15 内网连接报 `EHOSTUNREACH`

- 根因不是「双击启动」：**未签名的 app 被系统静默拒掉局域网连接**（errno 65），系统设置里的「本地网络」开关对未签名 app 无效
- 现在 `npm run dist` 打 macOS 包时**自动 ad-hoc 签名**，Info.plist 带 `NSLocalNetworkUsageDescription`；签名失败直接让打包失败，不会悄悄产出连不上内网的包
- 仍连不上时：系统设置 → 隐私与安全性 → **本地网络** → 打开 Polaris（改完需重开 app）
- Windows 不受影响（本条目仅 macOS）

## 同时包含：此前未发布的 v1.0.2 / v1.0.3 修复

- **v1.0.2** 经堡垒机连接的主机，WinSCP 打不开 SFTP：起始目录改为拉起前在会话上真的列一遍再下发（堡垒机 SFTP 是 chroot 的）、复合用户名 `JMS用户@协议@账号@资产IP` 改走 `-username=`/`-password=` 原样进 argv、H3C 的 `OTP` 一次性口令在点 WinSCP 时现申请新凭证
- **v1.0.3** 自动填充密码不再把登录密码发给 `su`；密码错会熔断重发，避免触发服务器 `pam_faillock` 锁号

## 升级说明

- 便携版：下载 `Polaris.Portable.1.0.4.exe` 直接运行；未签名包首次运行可能被 SmartScreen 提示，选「更多信息 → 仍要运行」
- 数据目录不变（Windows 便携版默认在 exe 同级 `.Polaris/`，该目录不可写时回退 `%USERPROFILE%\.jms-terminal`），版本升级不会动会话、密码与已保存的堡垒机配置

回归（本次开发机，macOS）：`node run-verify.js --pure` 14/14 脚本、371 断言；Windows 版由 GitHub Actions 在 `windows-latest` 上原生编译。
