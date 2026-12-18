# Polaris v1.0.8（2026-12-18）

本版修掉「堡垒机/快捷连接切换 root 时提示 **保存 root 密码失败：会话不存在**」，并把 su/root 密码改为**确认即自动持久保存**。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 修复：堡垒机/临时会话保存 root 密码报「会话不存在」

- 根因：堡垒机资产与快捷连接打开的临时会话，运行时 id 是 `bastion-N` / `jms-N`（或没有 id），**从未写入 SQLite `sessions` 表**；保存 root 密码时却调用了 `sessions:update`，数据层查不到记录就返回「会话不存在」。
- 修复：普通会话仍写入加密的 `sessions.su_password` / `accounts[].suPassword`；临时会话改存数据目录下的本机加密文件 **`su-passwords.json`**（与现有 `jms-servers.json` / `bastion-servers.json` 同目录，权限 `0600`），值经 Electron `safeStorage` 加密为 `enc:v1:`，**不落明文**。
- 存储按**资产身份**而不是本次临时 id 记账，关掉标签、重连或重启应用后仍能取回：
  - JumpServer 资产：`jms|<serverId>|<资产地址>|<账号>`
  - H3C 资产：`h3c|<站点地址>|<devId>|<账号>`
  - 其他快捷连接：`ssh|<用户名>@<真实目标主机>:<端口>`
  - 其他登录账号的 su 密码追加 `|user:<用户名>`
- 连接时自动把已保存的 root 密码回填到 `session.su_password`，各账号 su 密码回填到 `session.__suExtra`；再次切换 root / 切其他账号时直接自动发送，不再弹框。
- 桌面端 IPC：`suPw:get` / `suPw:set` / `suPw:delete`，经 `preload.js` 暴露为 `window.api.suPwGet / suPwSet / suPwDel`；跨平台解不开的密文返回可读错误，按未保存处理。

## 输入 su/root 密码后自动持久保存

- 密码框不再显示「记住到本会话」复选框；确认密码后自动按上述规则保存（普通会话入库，临时会话落本机加密文件），并提示「下次切换将自动使用」。
- 取消密码框仍会发送 `Ctrl+C` 中止 `su`，不会误保存密码。
- 兼容旧行为：会话里清空 root 密码后再次切换仍会弹框；账号级 su 密码仍按用户熔断，连续失败 2 次停止自动发送。

## 顺带修复

- **su 提示识别**：放宽 `Password:` 提示正则，支持 `Password for <user>:` 等变体，继续由 `suCtx` 语境把关，不会把登录密码误发给 su。
- **单分组导出文件名**：导出某个分组时默认文件名用分组名（去掉 Windows 非法字符、避开保留设备名、限长 120 字符），无分组名回落 `Polaris加密会话_<时间戳>.xlsx`。

## 升级说明

- 数据目录与 v1.0.7 完全一致；已有会话、多账号、root 密码、堡垒机配置都不动。
- `su-passwords.json` 会在第一次为堡垒机/快捷会话保存 su 密码时创建；它同样依赖系统 `safeStorage`，换机器/换系统账号后需重新输入密码。
- 便携版下载后直接运行；未签名包首次运行可能被 SmartScreen 提示，选「更多信息 → 仍要运行」。

## 回归

- `verify-su-root.js` **21** 条 e2e：首次弹框、确认自动保存、再次切换 root 不弹框、清空后取消发送 Ctrl+C、多账号 `su - ops` 自动发送与 `suPending` 复位。
- `node run-verify.js --pure` **16/16 脚本、551 条断言**（含新增的导出文件名清洗/回落断言）。
- `verify-export-encrypt.js` **36** 条 e2e：单独导出密码、加密落盘、导入解密与明文模板。
- `verify-session-accounts-ui.js` **38** 条 e2e：多账号编辑、su 密码加密往返、连接选择与保存 root 密码后账号不被覆盖。
- Windows 便携版由 GitHub Actions 在 `windows-latest` 上原生编译并随 Release 上传。
