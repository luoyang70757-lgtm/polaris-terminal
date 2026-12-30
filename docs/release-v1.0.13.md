# Polaris v1.0.13（2026-12-30）

本版修复在内置堡垒机浏览器（`<webview>`）中打开 RDP 资产时弹出**两个远程桌面连接**的问题。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 修复：浏览器中打开 RDP 出现两个远程桌面窗口

- **根因**：H3C 堡垒机网页唤起 `accessclient://` 客户端时可能同时触发多种方式（`window.open` / `location.href` / 隐藏 `iframe`），同时 Electron 43 下 `<webview>` 仅靠渲染层 `will-navigate` / `new-window` 拦截不够可靠，可能出现 Chromium 原生协议拉起一次 + 代码调用 `shell.openExternal` 再拉起一次；且左侧 RDP/Web 资产连点也缺少并发防重入锁。
- **主进程统一拦截**（`main.js`）：在 `web-contents-created` 的 `webview` 分支注册 `setWindowOpenHandler`、`will-navigate`、`will-redirect`、`will-frame-navigate`，拦截 `accessclient://` 并通过 `bastion:accessclient` 转发到唯一处理入口（同时继续拦截 `file://` / `about:`，其余 `http/https` 新窗口留在同一 webview 打开）。
- **双端短时去重**（`lib/h3c-client.js`、`main.js`、`src/renderer.js`）：新增 `isAccessClientPrefix()` 与 `createLaunchDeduper(4000)`；主进程 `app:openExternal` 与渲染层 `handleAccessClientUrl` 对同一 `accessclient://` 在 4 秒内只放行一次，解码或拉起失败时调用 `forget()` 允许立即重试，并在日志中记录触发来源 `source` 与 `token-dedupe` 便于排查。
- **防连点锁**（`src/renderer.js`）：`bastionConnectNonSsh` 增加 `bastionNonSshInflight` 并发锁，防止左侧资产列表快速连点重复请求 `accessUrl`。

## 回归

- `node verify-h3c-client.js`：**35 通过, 0 失败**（新增前缀判断、去重窗口、`forget()` 重试与主/预加载/渲染接线断言）。
- `node run-verify.js --pure`：**622 条断言全通过**。
- `node verify-bastion-client-open.js`：**19 通过, 0 失败**（新增主进程 4s 重复 `openExternal` 去重与 webview 双事件同 token 去重断言）。
- `node verify-bastion-browser-ui.js`：**13 通过, 0 失败**。
