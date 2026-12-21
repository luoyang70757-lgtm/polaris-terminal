# Polaris v1.0.11（2026-12-21）

本版修复 **中文 Linux 目标机上 `su - root` 不自动使用已保存 root 密码** 的问题。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 修复：中文密码提示「密码：」导致 su 自动发送失效

- **现场日志**：点击「切换 root（su - root）」后收到 `su - root\r\n密码：`（9 字节 UTF-8 的 `密码：`），但应用只打印了
  `SUAUTO sess-2 5s 内没等到 su 的密码提示 → 已解除抑制`，随后用户只能手动在终端右键「📥 粘贴」输入密码。
- **根因**：中文 locale 的 Linux 上 `su` / `sudo` 的密码提示被本地化为「密码：」「口令：」等，而程序里的提示正则只认英文
  `Password:` / `Passwd:` / `Passphrase:`。于是：
  1. 已保存 root 密码时不会自动发送，5 秒后 `SUAUTO` 解除抑制；
  2. 用户手动粘贴密码不经过「确认后自动保存」弹窗，密码也不会被保存；
  3. 中文提示未被识别为密码提示，粘贴的密码还可能被调试日志以 `SEND` 明文记录。
- **修复**：
  - `AUTO-PASSWORD-GUARD` 区块新增纯函数 `isPasswordPromptTail()`：识别英文 `Password:/Passwd:/Passphrase:`（含 `for user`）以及中文「密码：」「口令：」「[sudo] manager 的密码：」「请输入密码：」；
  - `AUTOFILL`、`SUAUTO`、`atPasswordPrompt` 三处统一改用该函数；
  - `AUTH_FAIL_RE` / `SU_FAIL_RE` 补中文失败文案（鉴定故障 / 认证失败 / 拒绝权限 / 密码不正确 / 密码错误），中文环境下的密码错误也能正确熔断并归属到 su 目标账号；
  - `mock/fake-shell.js` 新增 `MOCK_SU_PROMPT` 环境变量（可设为 `密码：`）；新增 `verify-su-prompt-cn.js` e2e 回归。

## 回归

- `node run-verify.js --pure`：**17/17 脚本、606 条断言**
- `verify-su-root.js`：**24/24 e2e**（英文 `Password:` 路径无回归）
- `verify-su-prompt-cn.js`：**7/7 e2e**（中文「密码：」提示下：已保存密码自动发送不弹框、未保存时弹框确认并保存且同步缓存、再次切换自动发送）
- `verify-autopw-guard.js`：**33/33**（新增中文提示与中文失败文案用例）
