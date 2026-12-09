# Polaris v1.0.5（2026-12-08）

会话导入/导出收敛成一种格式：**Excel `.xlsx`**。加密备份、Xshell/iTerm2、手动粘贴等多格式入口全部删除，导入窗只剩「从 Excel 导入」+「下载模板」。Windows 版为**便携版**（免安装，每次启动自解压）。

## 导入/导出只保留 Excel(.xlsx)

- **导出 = 直接生成 `.xlsx`**：
  - 第一张表「会话列表」的表头/列序与导入模板完全一致：`名称,主机,端口,用户名,密码,分组`，端口按数字写入
  - 第二张表「说明」写明列含义、分组默认值与**密码为明文**的提醒
  - 分组右键「导出此分组」、菜单「导出会话(Excel)…」、命令面板都走同一条链路
  - 导出成功后状态栏提示「含明文密码，请妥善保管」
- **导入只认 `.xlsx`**：文件选择框限定 `.xlsx`，选到 `.xls`/CSV 等会直接提示「只支持 .xlsx 文件（请在 Excel/WPS 里另存为 .xlsx 后再导入）」；首行表头自动识别跳过，`名称/主机/端口/用户名/密码/分组` 与模板一致
- **删掉的旧入口**：
  - 加密备份 `.polaris`（导入 + 导出、导出密码弹窗与 8 位校验）
  - Xshell `.xsh` / iTerm2 JSON / 手选 SSH config 文件导入
  - 手动粘贴文本导入
- **保留**：`~/.ssh/config` 一键导入仍是独立功能（空态卡片 / 新手引导 / 命令面板，读系统配置生成会话，含 ProxyJump 解析），不在导入窗里
- 原生菜单同步改为「导入主机(Excel)…」「导出会话(Excel)…」

## 升级说明（重要）

- **旧 `.polaris` 加密备份在 v1.0.5 里无法再导入**。如果手里还有这种备份：先用旧版（≤ v1.0.4）导入，再用 v1.0.5 导出成 `.xlsx` 留档
- 旧 CSV / Xshell / iTerm2 数据：按导入模板（`名称,主机,端口,用户名,密码,分组`）整理成 `.xlsx` 即可；`~/.ssh/config` 继续用一键导入
- 便携版：下载 `Polaris.Portable.1.0.5.exe` 直接运行；未签名包首次运行可能被 SmartScreen 提示，选「更多信息 → 仍要运行」
- 数据目录不变（Windows 便携版默认在 exe 同级 `.Polaris/`，该目录不可写时回退 `%USERPROFILE%\.jms-terminal`），升级不会动会话、密码与已保存的堡垒机配置

## 回归

- 新增 `verify-sessions-xlsx.js`（33 条纯 Node）：工作簿结构、写盘往返（含逗号/引号/换行/中文/emoji）、明文说明、源码守卫
- `verify-ssh-config-import.js` 15 条 e2e：导入窗无旧入口、`~/.ssh/config` 往返与 warn 预览
- `verify-onboarding.js` 24/24、`verify-xlsx-lib.js` 4/4
- `node run-verify.js --pure`：15/15 脚本、407 断言（开发机 macOS）
- Windows 版由 GitHub Actions 在 `windows-latest` 上原生编译
