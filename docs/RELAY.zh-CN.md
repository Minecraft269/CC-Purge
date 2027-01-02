# CC-Purge Relay：位于 CCSwitch 上游的可选本机 HTTP relay

**当前（0.18.0）定位**：给 CCSwitch 等会重写 `settings.json` 的供应商管理器配套的可选独立组件。Claude Code → CCSwitch（继续管理真实 provider、token 和 settings）→ CC-Purge relay → 真实上游。

CC-Purge CLI **不修改** `settings.json`、CCSwitch 数据库、Claude 程序或 DSH；真实 API token 仍只在 CCSwitch/provider 侧，relay 仅透传请求头且不记认证头/请求体。默认只绑定 `127.0.0.1`。0.32.3 起 `/__cc_purge/health` 与 `/r/*` 也校验 loopback Host（`/r/*` 还要求同源 Origin，若有）；无 Origin 的 CLI/CCSwitch 调用照常放行。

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

## 浏览器 Dashboard 与管理员控制（0.22.0）

Relay 运行时自带浏览器控制台，不需要另开端口；默认只读，用管理员密钥解锁后才能写入：

```powershell
node cc\bin\cc-purge.mjs relay dashboard --open
# 或手动打开：
# http://127.0.0.1:15731/__cc_purge/dashboard
```

- 界面语言（0.33.1 起）：Dashboard 服务端按请求语言渲染，并在内嵌脚本中提供该语言的 `I18N` 字典与客户端 `T(key)`，动态文案同样走翻译键。选择顺序：`?lang=<code>` > 配置项 `locale`（管理员解锁后在「插件配置 → 界面语言」下拉选择，选项由 `cc/locales/*.json` 自动发现；`locale` 在 `EDITABLE_CONFIG_KEYS` 内）> 浏览器 `Accept-Language` > `CC_PURGE_LANG`/系统语言 > 兜底 `en`。英文页面不含中文字符。
- 界面布局（0.34.0 起）：标签页导航（概览 / 配置 / Relay / 备份 / 技能 / 审计 / 维护 / 捕获 / 管理员），粘性标签栏，URL `#hash` 记忆当前页；未解锁时各管理标签页只显示锁定提示与「去解锁」按钮，解锁后变为编辑面板；操作结果同时显示在页内 notice 与右下角 toast；头部语言下拉切换 `?lang=`；样式与客户端脚本位于 `cc/src/dashboard-assets/`，由服务端读取并内联（CSP 仍只用 `'unsafe-inline'`，无外链）。
- 页面每 2 秒读取同源 `/__cc_purge/dashboard.json`，展示 Relay 版本/PID/运行时间、route、SSE 与 earlyRetry 计数、插件配置开关、提示词注入预算（总量/上限、百分比进度条、分片数、各层字符与是否自定义，仅尺寸不含正文）、native/fallback/readiness、Mod 工具/shadow 计数与规则数量。
- 未解锁时页面只读：只读快照 GET 校验 loopback Host，CSP `default-src 'none'`，不加载外部字体/CDN/脚本，不返回可编辑配置。
- 管理员密钥由高强度随机数生成并保存在状态根目录：`dashboard-admin.key`（全权，含重启与真实请求捕获）、`dashboard-operator.key`（配置/备份/用户技能/自检，不能重启）、`dashboard-viewer.key`（只读管理员数据）；Windows 上尽量限制为当前用户，POSIX 尝试 0600。`relay dashboard --show-token [--role admin|operator|viewer]` 读取对应密钥；默认 admin。不会放在 URL、页面 JSON（管理员 API 在会话认证后返回角色/权限，不返回密钥）、localStorage 或日志里。
- 解锁流程：`POST /__cc_purge/api/auth` 校验任一角色密钥后签发 8 小时 HttpOnly + SameSite=Strict 会话 Cookie，会话绑定角色与密钥指纹；写 POST 还必须带 `X-CC-Purge-Admin: 1` 自定义头并通过 loopback Host/Origin 校验。CORS 不开放，跨站表单/请求无法直接写入。admin 全权；operator 不能调用重启接口，也不能读写真实请求捕获；viewer 只读管理员数据。
- 解锁后可编辑：注入层、nativePrompt/nativeFallback、turnShadow、denyTools/hideTools/toolNotes、maxChunkChars、拒答重试、过滤规则（含排除会话 `filters.excludeSessions`）、`diagnostics.verbose` 与 `locale`（界面语言，自动/各语言包）等白名单字段（表单与 `EDITABLE_CONFIG_KEYS` 为同一集合）。保存使用现有 schema 校验，先创建备份，并用 mtime 冲突检测拒绝覆盖外部修改。
- 管理员区“用户技能管理”可查看、新建、编辑、删除 `CLAUDE_CONFIG_DIR/skills`（未设置时 `~/.claude/skills`）顶层用户技能；frontmatter 的 name 必须与目录名一致，编辑/删除前备份到状态目录 `skill-backups`，符号链接技能只读。需要 `writeSkills` 权限（admin/operator）；viewer 只读。
- 可编辑 Relay 全部配置字段并写入 `relay.json`：全局 `timeoutMs`、`listen.port`（host 固定 `127.0.0.1`；改端口保存后需 `relay restart` 生效，响应 `restartRequired: true`），每条 route 的 `upstream`、`format`、`rewrite.appendSystemText`（留空即关闭）、`shadow.enabled / shadow.reasoningPrefixChars`、`earlyRetry.enabled / maxRetries / reasoningPrefixChars / maxBufferBytes`，以及 `transforms`（单独 JSON 表单）。除监听端口外均即时热重载（响应 `hotReload: true`）。支持在页面上新增 route（`addRoutes`：名称/upstream/format，重名 400）与删除 route（`removeRoutes`：删除最后一条 400，其余即时热重载）；不能从页面修改 token 或 `schemaVersion`。可创建备份、从备份恢复（恢复前自动安全备份），下载带 SHA-256 校验的 JSON 备份包、删除指定备份、配置保留策略（`backup-policy.json` 的 keep 1..500 / autoPrune）并手动清理。策略自动清理在 Dashboard 触发的配置保存/备份创建/恢复后执行，并保护本轮备份与恢复安全备份。
- 管理员区“Relay 维护”可运行与 CLI 相同的 `relay doctor` 自检并展示 config/health/PID/shadow/日志/upstream/autostart 检查；安全重启仅允许 PID 文件指向当前 relay 进程的后台实例，返回 202 后由当前 CLI 执行 `relay restart`。重启后内存管理员会话失效，需要重新输入密钥；前台/无 PID 实例会被拒绝。
- 只读配置展示经过脱敏：不返回认证头、system 追加正文（未认证的只读快照只显示是否启用和字符数；认证管理员的 `admin.routeRewrites` 才返回原文，用于编辑）、toolNotes 文本（只显示 pattern 和长度）、prompt 文件正文（只显示哪些层有自定义文件及各自字符/字节数）、会话 ID/filter 值（只显示数量）。relay upstream 只显示配置中无凭据/无 query 的 Base URL。只有已认证管理员才可读取可编辑配置（含 `routeTransforms` / `routeRewrites`）与备份元数据；真实请求捕获仅 admin 可见，且需要再显式开启。
- Mod 会把仅含版本、布尔、计数和规则数量的 `mod-status.json` 写入状态根目录；新 Claude 会话开始后页面才会出现“Mod 实时快照”。文件内容不含 reasoning、回复文本、工具输入、会话 ID 或 token。
- 无头环境或 relay 未运行时 `relay dashboard` 会明确报错/请先启动 relay；需要桌面会话可直接加 `--open` 启动默认浏览器。
- 密钥轮换：`relay dashboard --rotate-token [--role ROLE]` 会生成新密钥并打印一次；该角色的现有会话绑定旧密钥指纹立即失效，其他角色会话不受影响，无需重启 relay。也可停止 relay 后删除对应 `.key` 文件，重启会生成新密钥。
- 管理员写操作会追加到状态根目录的 `dashboard-admin-audit.jsonl`，只记录时间（UTC ISO，Dashboard 按浏览器本地时区带 UTC 偏移显示）、角色、动作、字段名、结果、数量和备份/捕获 ID，不记录配置值、正文或密钥；认证后的 Dashboard 会显示最近记录，并可按动作/角色/字段/备份 ID 实时筛选。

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

## 请求变换 transforms（0.31.0，opt-in）

Route 可配置 `transforms`，在请求层改写模型可见的 `system` / `tools`；仅 Anthropic 生效，未配置的 route 完全透明。

```json
"transforms": {
  "when": { "models": ["claude-*"], "paths": ["/v1/messages*"] },
  "system": {
    "prepend": ["..."],
    "append": ["..."],
    "replaceSections": [
      { "pattern": "旧文本", "with": "新文本", "flags": "g" }
    ]
  },
  "tools": {
    "remove": ["Bash", "mcp__example__*"],
    "descriptionNotes": { "Read": "请优先短范围读取" }
  }
}
```

- 执行顺序：先 `rewrite.appendSystemText`，再 transforms，最后 `earlyRetry`（重试基于变换后的 body）。
- 只修改模型可见的 system/tools；不修改认证头、messages 内容、实际工具执行或 Claude Code 本地权限。
- `when.models` / `when.paths` 使用通配符 `*`；两者都存在时必须都匹配，不满足时跳过并计数。
- tools 的 remove 只是从模型可见 tools 列表移除，不构成安全拒绝；硬拒绝使用 Mod 的 `denyTools` / 宿主权限。
- 配置严格校验：未知字段、非法正则、非 Anthropic 格式均拒绝；system 文本/替换/注释有长度和数量上限。
- 可用 `relay init --transforms-file FILE` 或 `relay route add ... --transforms-file FILE` 导入；管理员可在 Dashboard“请求变换”区逐 route 编辑 JSON，保存后热重载。
- 只读 Dashboard 只展示条件、计数、长度、remove 工具名等脱敏摘要，不展示 system/替换/note 正文；管理员会话才可读取完整 transforms。
- `/health.stats` 新增 transformRequests/Applied/ConditionSkipped/SystemChanges/ToolsRemoved/ToolNotes，仅计数，不记录正文。

## 真实请求捕获（0.32.0，仅 admin、仅内存）

用于本机调试时查看 Claude Code 经 Relay 实际发出的请求，尤其是 `rewrite` / `transforms` 之后模型真正看到的内容。默认关闭，不能通过 `relay.json` 开启；只有 Dashboard 的 admin 会话可在“真实请求捕获”区显式开启。`operator` 与 `viewer` 没有 `readCapture` / `writeCapture` 权限。

- 数据只保存在当前 Relay 进程内存，不写入磁盘、Relay 日志、`/health` 或只读 Dashboard 快照；关闭、TTL 到期或 Relay 重启立即清空。
- 列表元数据包含时间、route、method、path、model、状态码、耗时、字节数、是否截断与是否改写；正文不会出现在只读快照或列表里，管理员点击“查看”时才按条返回并记录 `capture.read` 审计。
- 认证类请求头（`authorization`、`proxy-authorization`、`x-api-key`、`cookie`、名称含 token/secret/password 等）一律替换为 `[REDACTED]`；查询串中名称含 token/key/secret/auth/signature 等参数的值替换为 `REDACTED`。请求正文原样保存，不自动脱敏，可能包含用户对话、代码或正文里手写的密钥。
- 普通 route 捕获原始请求体；经过 `rewrite` / `transforms` / `earlyRetry` 的 route 分别记录“Claude Code 发出的正文”和“发往上游的正文”（含 `--append-system-text` 或 transforms 处理结果）。`earlyRetry` 只记录首次上游尝试的基准 body，不记录重试追加的纠正指令正文。不捕获上游响应正文。
- 只捕获文本/JSON 类正文；压缩或二进制请求会保留元数据并标注未捕获正文的原因。GET/HEAD 无正文。
- 默认：TTL 600 秒、最多 20 条、单条正文上限 8 MiB；可配置 TTL 60..3600 秒、条数 1..50、正文 4096..33554432 字节。内存预算硬上限 512 MiB（按 `条数 × 单条上限 × 2` 估算），超出组合会被拒绝；超过单条上限的正文截断并标注。超量按最旧条目淘汰。
- 管理员 API：`POST /__cc_purge/api/capture`，`action` 为 `enable` / `disable` / `clear` / `read` / `delete`；`enable` 可带 `ttlSeconds`、`maxEntries`、`maxBodyBytes`。所有调用要求管理员会话、同源自定义头与 loopback Host，且仅 admin 角色通过权限检查。
- Dashboard 详情（0.35.0 起）：正文按 System prompt / 工具定义 / 逐条消息 Prompt / 其他参数 / 原始 JSON 分类折叠；轮询重建列表时复用已展开的详情节点（保留分类展开状态与滚动，不重复解析正文）。`read` 响应附带当前生效的提示词层原文（`promptLayers`，state 自定义优先），详情内属于 CC-Purge 的提示词（`<cc_purge_fragment|tail|boost>` 包装块或提示词层原文）以 `<mark class="cc-prompt-mark">` 高亮，分类标题显示命中数（0.35.4 起）；hooks 模式下散落在多条消息中的 `<cc_purge_fragment>` 分片会按 `index` 去重合并为顶部「CC-Purge 提示词（合并 N 个分片 · M 字符）」分类完整显示（0.35.7 起）。

## SSE opt-in 早停重试（0.18.0）

仅对显式启用 `earlyRetry` 的 Anthropic route 生效；默认透明转发的 route 行为不变。

```powershell
node cc\bin\cc-purge.mjs relay init --force `
  --upstream "https://provider.example/anthropic" `
  --route my-provider --port 15731 `
  --early-retry
```

`relay route add <name> ... --early-retry` 同样支持。进一步限制直接在 `relay.json` 的 route 下配置（热重载会校验）：

```json
"earlyRetry": {
  "enabled": true,
  "maxRetries": 1,
  "reasoningPrefixChars": 900,
  "maxBufferBytes": 4194304
}
```

- 仅处理 `POST` + JSON 身份编码的 Anthropic 请求；请求体最多 32 MiB（压缩请求返回 415）。
- 仅处理上游 `200`、`text/event-stream`、无压缩的响应；此时先缓冲响应字节，不立即向客户端发 header。thinking 判定一旦终结即释放：命中推理拒答规则且仍有重试额度→中止重试（额度耗尽则放行最终响应）；或 thinking 已超过 `reasoningPrefixChars + 64` 个字符仍未命中→立即放行并转为流式直通（0.32.2 起；此前要等到第一段可见 text/tool）。
- 只在 thinking 中命中 reasoning 拒答规则，且此前**尚无任何 text/tool 可见内容**时中止本次上游请求并重发。重试请求在原 `system` 末尾追加固定纠正指令，`messages/tools`、工具输入与认证头不改。
- 默认最多重试 1 次、最多缓冲 4 MiB、reasoning 前缀默认检查 900 字符（`reasoningPrefixChars`，可配 128..8000）；`maxRetries` 范围 1..3。达到上限时不再吞掉最终响应，而是把最后一次原始 SSE 完整交给客户端。
- 一旦出现可见 text/tool、上游错误事件、缓冲超限，或 thinking 已超过 `reasoningPrefixChars + 64` 个字符仍未命中拒答规则（0.32.2 起），就立即释放全部已缓冲字节并切换为透明直通；已经释放后不会再中止或重试。可重试尝试被中止时客户端不会收到该次任何字节，也不会产生重复工具调用。
- 0.32.3 起 earlyRetry 释放后 shadow 观测继续覆盖整条流（释放前已缓冲的字节与之后透传的字节都计入统计）。成功响应来自最后一次尝试；被中止的上游请求仍可能被 provider 计费，重试也可能产生额外请求。`/health.stats` 增加 `earlyRetryRequests/Attempts/Aborted/Exhausted/BufferOverflows`，日志只记 route 与尝试次数，不记 body/header/token。
- 这是有限的前置重试，不是通用错误重试；网络错误、非 200、非 SSE、可见输出之后的拒答不会重发。
- 0.32.4：Relay 的 upstream 请求使用自带的 http/https Agent，socket 空闲超时按 `timeoutMs`（默认 180000）而非 Node 全局 Agent 的 5 秒；`/health` 的 `stats.upstream.<route>`（Dashboard 同）记录 `lastStatus`、`lastError`（`http_<status>` / `timeout` / `error`）、`consecutiveFailures`、`lastOkAt`、`lastErrorAt`；`relay doctor` 增加 `upstream-status:<route>` 检查（上游 5xx 或最近连续失败时为 warning）。

## 已支持 / 尚未支持

| 能力 | 0.18.0 |
|---|---|
| loopback only、配置校验、健康检查 | 支持 |
| 流式响应透明转发、保序、取消/超时传播、上游错误 502/504 | 支持 |
| Anthropic/OpenAI 格式不透明透传（format 仅标注，不改协议） | 支持 |
| Anthropic 请求 system 追加 | 支持 opt-in |
| SSE 影子观测 `--shadow [--reasoning-prefix-chars N]` | 0.7.0 支持：只读统计 thinking/text/tool、reasoning/text 拒答规则命中；不保存原文、不改写或延迟字节、不阻断；`/health.stats` 可读 |
| 浏览器 Dashboard + 管理员写入 | 0.21.0 默认只读视图；0.22.0 增加密钥登录、HttpOnly 会话、结构化配置编辑、工具规则、备份恢复与 Relay shadow/earlyRetry 开关 |
| `relay doctor [--json]` | 0.8.0 支持：配置、health、PID、日志、shadow stats、loopback upstream、Startup 包装版本自检；包装过期会提示用当前版本重新 `autostart on` |
| SSE opt-in 早停重试 `--early-retry` / `earlyRetry` | 0.18.0 支持：仅 Anthropic、无压缩 SSE，在可见 text/tool 前的 thinking 拒答可中止并有限重发；默认关闭，默认 route 仍透明 |
| Relay 请求变换 `--transforms-file` / `transforms` | 0.31.0 支持：Anthropic system prepend/append/replaceSections、tools remove/descriptionNotes、when.models/paths 条件；CLI 文件导入、Dashboard 管理员编辑、脱敏摘要、health 计数；opt-in |
| 调试用真实请求捕获（仅内存） | 0.32.0 支持：仅 admin 显式开启；认证头/敏感查询参数脱敏，原文与上游改写后正文对照，条数/大小/TTL 限制，关闭/到期/重启清空；不落盘、不进日志/health/只读快照 |
| 修改已释放的 text/tool、重试非 SSE/非 200/网络错误、流中任意位置截断 | 未实现；命中可见输出或达到上限后保持透明 |
| 修改 messages、多 vendor 格式转换 | 未实现；`tools` 仅支持模型可见列表 remove 与 descriptionNotes（0.31.0 transforms） |
| 后台 `start/stop/restart/status/logs`（独立 Node 子进程、PID 文件、健康检查、5MiB 日志轮转） | 0.6.0 已支持 |
| Windows 当前用户登录自启 `relay autostart on/off/status`（当前用户 Startup 文件夹 `.vbs`，隐藏调用 `relay-service.cmd`） | 0.6.1 已支持；**不需要管理员或 `schtasks`**；不自动立即启动，请另跑 `relay start` |
| Windows 服务/系统托盘 | 未支持（仅当前用户登录任务，不需管理员） |

## 安全边界

- `listen.host` 只允许 `127.0.0.1`；`routes.*.upstream` 只允许 http/https，禁止内嵌用户名/密码/query/fragment。
- `relay.json` 可能含 `rewrite.appendSystemText`（不是认证秘密），建议保持用户目录权限；不要把文件提交 Git。
- 上游 TLS 证书按 Node 默认校验；不提供关闭校验开关。
- 只有设置 `CC_PURGE_RELAY_LOG=1` 才写一行无敏感信息的访问日志（method、route 名、status、耗时），永不记录 header/body/token。
- 默认不做自动重试。只有路线显式启用 `earlyRetry` 才做前述有界重试；默认最多多 1 次上游请求，可能增加计费，且不作用于可见输出之后。
- 影子观测永远旁路，只统计长度/布尔/规则编号，内存样本只用于判定并在流结束清空；不会把 reasoning/text/tool 参数写入日志或 health。`--shadow` 仅 Anthropic SSE 且未压缩时生效。
- Dashboard 复用 relay 的 loopback 监听；只读快照不把 token、system 追加正文、toolNotes 文本、prompt 正文、会话 ID 或原始对话写进响应。写操作必须通过管理员密钥登录、HttpOnly SameSite=Strict 会话、同源自定义头和 Host/Origin 校验；CORS 不开放。Mod 心跳 `mod-status.json` 也只含版本/布尔/计数/规则数量。真实请求捕获只对 admin 开放、默认关闭、仅存内存；认证头自动脱敏，但请求正文不脱敏，调试结束后应立即“关闭并清空”或等待过期。
- 后台模式自动写 `CC_PURGE_RELAY_LOG=1` 的无敏感访问摘要到 `<relay.json>.log`；`relay logs --tail N` 查看，严禁日志出现 header/body/token。`autostart` 只在当前用户 Startup 文件夹创建 `CC-Purge Relay.vbs` 和状态目录内的 `relay-service.cmd`，不修改 CCSwitch、Claude 或系统全局代理；登录时若 relay 已运行，新的实例会因端口占用退出，不影响已运行实例。
