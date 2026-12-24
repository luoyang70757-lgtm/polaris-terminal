# Polaris v1.0.12（2026-12-24）

本版给 Excel 会话导入/导出加上 **root 密码（`su - root` 密码）** 支持。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 新增：第 7 列「root密码」

- **导出**：导出的 `会话列表` 工作表新增第 7 列 `root密码`，内容为会话保存的 `su_password`（切换 root / `su - root` 时自动使用的密码）；导出文件仍由导出密码加密。
- **导入**：`rowsToSessions()` 解析第 7 列到 `suPassword`，主进程 `sessions:import` 入库前用 `crypto.encrypt()` 加密后写入 `su_password` 列；旧 6 列文件仍兼容（第 7 列按空串处理）。
- **覆盖更新**：同名会话勾选「覆盖更新」时，Excel 第 7 列**留空则保留库中原有 root 密码**，只有填了非空值才覆盖（避免只改主机/登录密码时把 root 密码清空）。
- **导入预览**：显示「其中含 root 密码：新增 N 台 / 更新 N 台」。
- **导入模板**：「下载导入模板」表头、示例行、填写说明同步增加第 7 列 `root密码`。
- **说明表**：说明第 7 列用途，并继续注明一个连接的「其他账号」不会导出。

## 回归

- `node run-verify.js --pure`：**17/17 脚本、617 条断言**（`verify-sessions-xlsx.js` **102** 条：表头 7 列、行映射、明文/加密往返、导入加密 `suPassword` 源码守卫、模板 7 列）。
- `verify-export-encrypt.js`：**39 条 e2e**（导出表含 root 密码列且加密文件无明文 root 密码、加密导入后 `su_password` 可读回、未填列为空）。
