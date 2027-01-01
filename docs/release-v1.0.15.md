# Polaris v1.0.15（2027-01-01）

本版包含性能优化与生产环境安全/数据治理增强。Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 性能优化

- **录制与会话日志批量写盘**（`lib/recorder.js`、`main.js`）：新增 `createWriter()` 与会话日志内存队列，按 200ms 合并落盘，收尾/退出时同步冲刷，显著降低高吞吐输出场景下的主进程 I/O 阻塞。
- **终端输出热路径优化**（`src/renderer.js`）：`onSshData` 每块数据仅包装一次 `Uint8Array`，`AUTOFILL`/`SUAUTO`/`outTail` 复用解码与 ANSI 剥离结果；缓存 `highlightKeywords` 过滤结果。
- **堡垒机轮询前台守卫**（`src/renderer.js`）：`bastionFocusCheck` 在窗口隐藏或失焦时跳过每 500ms 的跨进程 `executeJavaScript`。

## 生产环境增强

- **视觉隔离**（`src/styles.css`、`src/renderer.js`）：生产分组会话的标签显示红条、终端顶部显示 3px 红色警戒线、终端右上角显示「生产环境」半透明徽标（`pointer-events: none`），切换分组生产标记时实时同步。
- **生产会话默认禁自动填充登录密码**（`src/renderer.js`）：避免意外向生产机发送凭据（除非显式设置 `prodAllowAutoFill: true`）。
- **会话日志敏感词脱敏**（`lib/session-log.js`、`main.js`）：新增 `redactSensitiveText()`，落盘前自动掩码 `password`/`passwd`/`pwd`/`secret`/`api_key`/`token` 及 `Authorization: Bearer ...`。
- **剪贴板敏感内容定时清空**（`main.js`、`preload.js`）：新增 `window.api.copySecret(text, ttlMs)`（默认 30s，仅当剪贴板内容未被覆盖时才清空）。
- **每日加密备份与日志/录制自动清理**（`lib/data-retention.js`、`main.js`）：启动空闲后（延迟 4s）自动将关键密文/哈希文件按天快照备份到 `<数据目录>/backups/YYYY-MM-DD/`（保留最近 7 份，权限 `0700`/`0600`），并按 30 天 / 500MB 上限清理 `session-logs/` 与 `recordings/`。

## 安装包

| 文件 | 说明 |
|---|---|
| `Polaris.Portable.1.0.15.exe` | Windows 便携版（免安装，每次启动自解压） |

由 GitHub Actions 在 `windows-latest` 上原生编译并上传到 GitHub Releases。
