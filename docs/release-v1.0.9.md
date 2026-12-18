# Polaris v1.0.9（2026-12-18）

本版是**回归测试修复与健壮性优化**，不改变已有数据格式与功能入口；Windows 版仍为**便携版**（免安装，每次启动自解压）。

## 修复

- **mock 假 shell 回应字符集探针**：应用连接后发送 `printf '\x1b]0;POLARISENC:%s\x07' "${LC_ALL:-$LANG}"` 探测服务器字符集；旧 mock 不认 OSC 转义序列，只能等 3s 兜底超时，期间终端被「正在连接…」遮住（导致 `verify-recommend` 等用例看不到回显、每个 mock 连接白等 ~3s）。现在假 shell 返回 `OSC-0 POLARISENC:<locale>`，初始化约 300ms 完成；设置 `MOCK_PROBE_SILENT=1` 可关闭回应，继续覆盖 3s 超时兜底路径。
- **Telnet SGA 协商方向**：收到服务端 `DO SGA` 时旧代码错误地回 `DO SGA`，改为正确的 `WILL SGA`（`lib/telnet-client.js`）。
- **日志导出标签**：`dumpLogs()` 导出头部重复的「数据目录:」第二行修正为「日志目录:」。
- **原子写临时文件权限**：`atomicWriteFileSync` 创建临时文件时即应用 `mode`（如 0600），避免 `known_hosts.json`、`su-passwords.json`、`app.lock` 等敏感文件在 rename 前短暂可读。
- **知识库写入原子化**：`kb.addDocFromText()` 改用 `atomicWriteFileSync`，避免崩溃留下半截文档。
- **测试基建**：`run-verify.js` 超时改为递归结束全部后代进程（含 detached Electron），避免孤儿窗口抢焦点/占端口导致后续脚本级联失败；`verify-line-clear.js` 审计日志扫描排除运行前已存在的旧日志；`verify-term-links.js`、`verify-vim-space.js` 等待连接初始化清屏结束再写入终端。

## 兼容性 / 升级说明

- 数据目录（`~/.jms-terminal` 或 `POLARIS_LOCK_DIR`）与 v1.0.8 完全一致，无迁移动作。
- 仅测试/mock 与少量底层健壮性改动，不影响已有会话、堡垒机配置、su/root 密码存储。
- 便携版下载后直接运行；未签名包首次运行可能被 SmartScreen 提示，选「更多信息 → 仍要运行」。

## 回归

- `node run-verify.js --pure`：**16/16 脚本、548 断言**。
- `node run-verify.js --e2e`：**75/75 脚本、842 断言**（Electron 43.9.2；`verify-export-encrypt.js`、`verify-space-composition-flush.js` 首跑失败、1 次重试通过，属已知 CDP 时序抖动）。
- 逐项复跑验证：`verify-recommend.js` 23/23、`verify-enc-probe.js` 4/4、`verify-line-clear.js` 6/6、`verify-key-forward.js` 7/7、`verify-term-links.js` 28/28、`verify-nologin-hint.js` 5/5、`verify-vim-space.js` 2/2。

## 安装包

| 文件 | 说明 |
|---|---|
| `Polaris.Portable.1.0.9.exe` | Windows 便携版（免安装，每次启动自解压） |

由 GitHub Actions 在 `windows-latest` 上原生编译并上传到 GitHub Releases。
