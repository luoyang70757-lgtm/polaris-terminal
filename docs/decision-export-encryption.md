# 决策:导出会话 Excel 用「导出密码」加密

> 状态:已实现(2026-12)。相关代码:`lib/xlsx-secure.js`、`lib/sessions-xlsx.js`、
> `lib/session-ipc.js`、`src/renderer.js`(`promptFilePwd`)。

## 需求

- 导出会话时**单独设置一个密码**(不等于 App 解锁密码),导出的 `.xlsx` 用该密码加密;
- 导入这个文件时输入同一密码即可解密;手工整理的明文模板**仍然免密码**直接导入;
- 密码只存在于本次操作的内存里,不写磁盘、不进日志。

## 选型:为什么是 officecrypto-tool

SheetJS `xlsx@0.20.3` **不支持写密码加密**——`XLSX.write(wb, { password })` 会忽略 `password`,
输出仍是明文 ZIP(`PK\x03\x04`),这一点在选型时实测确认。因此加密必须另找实现。

| 方案 | 结论 |
|---|---|
| SheetJS 自带 password | ❌ 不支持写加密,只输出明文 |
| 自研 ECMA-376 Agile | ❌ KDF/加密包/CFB 容器细节多,出错就是「文件打不开」 |
| `officecrypto-tool@0.0.19` | ✅ 纯 JS、MIT、标准 OLE/CFB + Agile Encryption,`encrypt` 同步、`decrypt` 异步 |

互操作验证:用 Python `msoffcrypto-tool` 解密 officecrypto-tool 生成的文件成功
(`encrypted? True`,明文 xlsx 完整);即容器是标准格式,Excel / WPS 打开会要求输入密码。

## 加解密格式事实

- 明文 xlsx:ZIP,文件头 `PK`。
- 加密后 xlsx:OLE/CFB,文件头 `d0 cf 11 e0`;内部是 `EncryptionInfo` + `EncryptedPackage`。
- 错误密码:库抛 `The password is incorrect` → 统一转成「密码错误,请重新输入」。
- 密码长度:前端/后端都要求 **≥8**;officecrypto 硬上限 255,`lib/xlsx-secure.js` 同步限制。
- 加密后的文件扩展名仍是 `.xlsx`(Excel 按内容识别,不按扩展名)。

## 流程约束

1. **主进程负责加密写盘**:渲染层只传 `rows + password`,主进程
   `buildXlsxBuffer()` 在内存生成明文 → `encryptXlsx()` → 只写加密字节;
   **绝不写明文临时文件**,也不把明文字节留在磁盘。
2. `xlsx` / `officecrypto-tool` 都在 handler 内**惰性 require**,不拖慢启动。
3. 导入两段式:`sessions:openXlsx` 先无密码探测 `isEncrypted`;明文直接解析,
   加密文件回 `needPassword` → 渲染层弹密码框 → 带密码解密。密码错时**弹窗不关**,
   错误显示在弹窗内让用户重输。
4. 导出/导入共用 `#file-pwd-modal`(`promptFilePwd('set'|'enter')`),复用
   `topVisibleModal()` + `focusModalInput()` 的焦点锁;弹窗打开时移动到 `body` 末尾,
   保证叠在导入窗/新手引导之上时仍能收到按键。
5. 密码**不落盘、不入日志**:不写 localStorage、不进 `appLog`、不出现在 argv;
   与 App 解锁密码、数据库整库加密(`lib/db-crypto.js`)完全无关。

## 威胁边界

- 防护目标是**文件离开本机后的静态泄露**(网盘/邮件/共享目录里的导出包);
- 不防本机同用户进程读内存、不防键盘记录器;导出期间密码在渲染层与主进程内存中短暂存在;
- 忘记导出密码无法恢复(没有后门/密钥托管),只能重新导出。

## 回归

- `node verify-sessions-xlsx.js`(79 条纯 Node):工作簿结构、明文往返、
  Agile 加解密往返、加密后不含明文主机/密码/会话名、密码口径、源码/依赖守卫。
- `node verify-export-encrypt.js`(36 条 e2e):后端拒绝短密码且不写文件、
  正确密码写出 OLE 容器、导出 UI 校验与状态栏、加密文件导入错/对密码、
  明文模板免密码。
- e2e 用 `POLARIS_TEST_EXPORT_PATH` 绕开原生保存框(仅测试环境),加密链路仍走真实 IPC。
