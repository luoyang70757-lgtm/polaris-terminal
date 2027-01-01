# Polaris v1.0.14（2027-01-01）

本版修复编辑会话保存时的两处数据丢失隐患（跳板机私钥/口令与多账号密文提示）。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 修复

- **保留跳板机 `private_key` 与 `passphrase`**（`src/renderer.js`、`lib/session-ipc.js`）：
  - `openSessionModal` 打开时暂存原跳板机的 `host`、`username`、`private_key`、`passphrase`；
  - `doSaveSession` 保存时若 `host`/`username` 未改变，原样带回 `private_key` 和 `passphrase`（更换跳板机目标时不携带旧私钥）；
  - 主进程 `sessions:update` 在同一条跳板机下补上兜底：未传 `private_key` / `passphrase` 时沿用原值，且解不开的旧 `password` / `passphrase` 密文均不会被空值覆盖。
- **补全多账号 `accounts` 解密失败提示**（`src/renderer.js`）：当 `sessions:list` 返回的 `decrypt_failed` 包含 `accounts` 时，在编辑弹窗的账号区域明确提示「已保存的其他账号无法在本机解密(不新增保存将保留原密文;新增账号保存会覆盖原密文)」，避免用户误以为列表为空并新增账号覆盖旧密文。

## 回归

- `node verify-win-key-guard.js`：**63 通过, 0 失败**（新增 7 条覆盖跳板机私钥/口令保留与 `accounts` 解密失败提示）。
- `node verify-session-accounts.js`：**78 通过, 0 失败**。
- `node verify-winscp-tunnel.js`：**20 通过, 0 失败**。

## 安装包

| 文件 | 说明 |
|---|---|
| `Polaris.Portable.1.0.14.exe` | Windows 便携版（免安装，每次启动自解压） |

由 GitHub Actions 在 `windows-latest` 上原生编译并上传到 GitHub Releases。
