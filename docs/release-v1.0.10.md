# Polaris v1.0.10（2026-12-21）

本版修复**保存的 root/su 密码丢失**与**Windows 发布版读取不到已保存密码**的问题。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 修复：su / root 密码保存后被覆盖丢失

- **根因**：切换 root / 确认 su 密码后，`saveSuPassword()` 只更新了数据库和当前标签的 `tab.session.su_password`，**没有同步会话列表缓存 `state.sessions`**。导致：
  1. 关闭标签后从左侧列表重新连接，仍用旧的空密码 → 又弹密码框，看起来"没有保存"；
  2. 打开「编辑会话」看到的是旧的空 root 密码，只要点保存（哪怕只改名称），就会用空值调用 `sessions:update({ suPassword: '' })`，把刚保存的 root 密码从数据库里覆盖清空。
- **修复**：新增 `syncSessionCache()`，保存 root 密码 / 账号 su 密码成功后同步 `state.sessions`（普通会话）与标签会话内存；多账号的 `accounts[].suPassword` 同步更新。账号编辑行同时保留 `privateKey` / `passphrase`，编辑保存不再顺手清空。

## 修复：Windows 发布版读取不到原来保存的密码

- **根因**：Windows 的 Electron `safeStorage` 不使用系统钥匙串，而是生成随机 AES 主密钥，用当前 Windows 用户的 **DPAPI** 加密后存入 `<数据目录>\Local State` 的 `os_crypt.encrypted_key`，再用来加密每个密码（`enc:v1:`）。
  - 便携版的数据目录是 exe 同目录的 `.Polaris`，`Local State`、`data.bin` 都在这里；同一文件夹升级 exe 时数据仍在。
  - Chromium 的 `Local State` 写盘有约 10 秒延迟：启动后很快保存密码再崩溃/强杀，密钥可能尚未落盘；下次启动 Chromium 发现没有密钥（或 DPAPI 解不开旧密钥）会**直接生成新密钥并覆盖**，之前所有 `enc:v1:` 密文都解不开。
  - 把 `.Polaris` 数据拷到别的 Windows 电脑 / 别的 Windows 用户 / 从 macOS 拷来，DPAPI 也解不开（密钥绑定 Windows 用户 + 机器）。
- **代码层面的放大问题**：`lib/crypto.js` 解密失败时静默返回空串；编辑会话再保存就会把空值写回，把原本还能恢复的 `enc:v1:` 密文永久抹掉。JMS 配置恢复/保存也有同样风险。
- **修复**：
  - 新增 `lib/win-key-guard.js`：
    - 启动最早时（`main.js` 顶层、Chromium 读取 `Local State` 之前）若 `Local State` 缺少 `os_crypt.encrypted_key`，自动从同目录 `os-crypt-key.bak.json` 恢复（保留其他设置；已有不同密钥时标 `conflict` 不覆盖）；
    - app ready 后提前触发 `safeStorage` 初始化并轮询等待密钥落盘，然后备份密文（备份仍受 DPAPI 保护；已有不同旧备份不覆盖）。
  - `lib/crypto.js` 新增 `decryptDetailed()` / `isDecryptable()`，解密失败会打 `[crypto] 已保存密码解密失败...` 日志。
  - `sessions:list` 返回 `decrypt_failed` 字段；编辑弹窗对解不开的字段提示「已保存的密码无法在本机解密(请重新输入)」。
  - `sessions:update`：解不开的旧密文（`password` / `passphrase` / `suPassword` / `accounts` / `jump`）不会被空值覆盖；JMS 配置恢复时保留原始密文 `__encPassword`，后续保存不会用空串覆盖。
- **说明**：已经丢失的旧密文无法恢复（除非还能找到原来的 `.Polaris\Local State` 拷回），需要重新输入一次密码；重新输入后会用当前有效密钥保存，新版本开始会维护密钥备份，避免再次发生。

## 回归

- `node run-verify.js --pure`：**17/17 脚本、604 条断言**（新增 `verify-win-key-guard.js` 56 条）。
- `verify-su-root.js`：**24/24 e2e**（新增：`state.sessions` 缓存同步、编辑弹窗回显、编辑保存后 root/登录/账号 su 密码均保留）。
- `verify-session-accounts-ui.js`：**38/38 e2e**。
- `verify-session-modal.js`：**13/13 e2e**。
