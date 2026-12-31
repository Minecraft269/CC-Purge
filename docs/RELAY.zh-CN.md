# CC-Purge Relay：位于 CCSwitch 上游的可选本机 HTTP relay

**0.5.0 定位**：给 CCSwitch 等会重写 `settings.json` 的供应商管理器配套的可选独立组件。Claude Code → CCSwitch（继续管理真实 provider、token 和 settings）→ CC-Purge relay → 真实上游。

CC-Purge CLI **不修改** `settings.json`、CCSwitch 数据库、Claude 程序或 DSH；真实 API token 仍只在 CCSwitch/provider 侧，relay 仅透传请求头且不记认证头/请求体。默认只绑定 `127.0.0.1`。

## 新用户快速开始

在终端运行（`<cc-purge>` 是解压后的插件目录或 `cc/` 目录）：

```powershell
node cc\bin\cc-purge.mjs relay init --upstream "https://provider.example/anthropic" --route my-provider --port 15731
```

输出：

```text
Relay 配置已写入：C:\Users\<you>\.claude\cc-purge\relay.json
CCSwitch Base URL：http://127.0.0.1:15731/r/my-provider
```

1. 推荐后台启动（0.6.0）：
   ```powershell
   node cc\bin\cc-purge.mjs relay start --json
   node cc\bin\cc-purge.mjs relay status --json
   ```
   或前台运行（保留终端，Ctrl+C 停止）：
   ```powershell
   node cc\bin\cc-purge.mjs relay serve
   ```
2. 在 **CCSwitch UI** 编辑或复制对应 provider：
   - Base URL 改成 `http://127.0.0.1:15731/r/my-provider`
   - API 格式保持与原 provider 一致（Anthropic `/v1/messages` 为 `anthropic`）
   - 真实 Token 不改，由 CCSwitch 继续管理。
3. Claude Code 仍只使用 CCSwitch 写入的 `http://127.0.0.1:15721`；切换 provider 时 CCSwitch 重写 settings 不会影响 relay。
4. 检查：
   ```powershell
   node cc\bin\cc-purge.mjs relay status --json
   ```

注意：`--upstream` 必须是**真实上游 Base URL**，不是 CCSwitch 的 `127.0.0.1:15721`，否则会形成回环。relay 与 CCSwitch 都绑定各自独立端口。

## 请求改写

第一版只支持 Anthropic 格式的请求侧 system 追加，用于需要独立于 Claude 插件的实验：

```powershell
node cc\bin\cc-purge.mjs relay init --force `
  --upstream "https://provider.example/anthropic" `
  --route my-provider --port 15731 `
  --append-system-file "D:\prompts\extra-system.txt"
```

- POST JSON 的 `system` 为字符串时在末尾追加 `\n\n<text>`；为 text block 数组时 push `{type:"text",text}`；缺失时设置；其他形状拒绝改写并返回 400。
- 请求体上限 32 MiB；压缩请求体拒绝改写（415）；invalid JSON 返回 400，不会发半截请求。
- 只追加 system，不修改 messages、tools、模型或认证头。

## 已支持 / 尚未支持

| 能力 | 0.5.0 |
|---|---|
| loopback only、配置校验、健康检查 | 支持 |
| 流式响应透明转发、保序、取消/超时传播、上游错误 502/504 | 支持 |
| Anthropic/OpenAI 格式不透明透传（format 仅标注，不改协议） | 支持 |
| Anthropic 请求 system 追加 | 支持 opt-in |
| SSE 影子观测 `--shadow [--reasoning-prefix-chars N]` | 0.7.0 支持：只读统计 thinking/text/tool、reasoning/text 拒答规则命中；不保存原文、不改写或延迟字节、不阻断；`/health.stats` 可读 |
| `relay doctor [--json]` | 0.8.0 支持：配置、health、PID、日志、shadow stats、loopback upstream、Startup 包装版本自检；包装过期会提示用当前版本重新 `autostart on` |
| 修改 response/SSE、流中识别拒答并中止重发 | **未实现**；需要后续 SSE 状态机、重试与计费边界设计，不能宣称已生效 |
| 修改 messages/tools、多 vendor 格式转换 | 未实现 |
| 后台 `start/stop/restart/status/logs`（独立 Node 子进程、PID 文件、健康检查、5MiB 日志轮转） | 0.6.0 已支持 |
| Windows 当前用户登录自启 `relay autostart on/off/status`（当前用户 Startup 文件夹 `.vbs`，隐藏调用 `relay-service.cmd`） | 0.6.1 已支持；**不需要管理员或 `schtasks`**；不自动立即启动，请另跑 `relay start` |
| Windows 服务/系统托盘 | 未支持（仅当前用户登录任务，不需管理员） |

## 安全边界

- `listen.host` 只允许 `127.0.0.1`；`routes.*.upstream` 只允许 http/https，禁止内嵌用户名/密码/query/fragment。
- `relay.json` 可能含 `rewrite.appendSystemText`（不是认证秘密），建议保持用户目录权限；不要把文件提交 Git。
- 上游 TLS 证书按 Node 默认校验；不提供关闭校验开关。
- 只有设置 `CC_PURGE_RELAY_LOG=1` 才写一行无敏感信息的访问日志（method、route 名、status、耗时），永不记录 header/body/token。
- 不做自动重试，避免代理层与 CCSwitch/Claude 的重试相乘重复计费。
- 影子观测永远旁路，只统计长度/布尔/规则编号，内存样本只用于判定并在流结束清空；不会把 reasoning/text/tool 参数写入日志或 health。`--shadow` 仅 Anthropic SSE 且未压缩时生效。
- 后台模式自动写 `CC_PURGE_RELAY_LOG=1` 的无敏感访问摘要到 `<relay.json>.log`；`relay logs --tail N` 查看，严禁日志出现 header/body/token。`autostart` 只在当前用户 Startup 文件夹创建 `CC-Purge Relay.vbs` 和状态目录内的 `relay-service.cmd`，不修改 CCSwitch、Claude 或系统全局代理；登录时若 relay 已运行，新的实例会因端口占用退出，不影响已运行实例。
