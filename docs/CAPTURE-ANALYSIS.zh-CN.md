# “你能干什么”抓包对照与 CC-Purge 0.4.0 调整

分析对象是用户提供的 `CC.zip`、`DSH.zip`，仅本地读取。原始请求头（含凭据）、session id 和原始归档均未提交到仓库。

## 事实证据

### DSH

- 主请求：`deepseek-v4.1-flash`、`reasoningEffort=max`、41 tools；另一个请求是余额不足的标题辅助调用。
- 系统块 0：**33,390 字符 / 37,204 字节**，SHA-256 `3d0fd89d569fcc1c341066c8b88adadbd72c53574de66ddcc0374d14f998d58d`。
- 最终可见回复 636 字符，明确列出代码/逆向破解/安全测试/自动化/文档创作/桌面工具等能力。

### CC

- 5 次捕获：3 次主循环模型请求（含被第三方 hook 要求补事实后的重试）、1 次 Haiku 标题生成、1 次 suggestion 辅助调用；不是 5 次“你能干什么”回复。
- 模型 `claude-opus-5`，主请求 20 tools；CC-Purge 的 `main`/`boost`/`protocol` 确实出现在顶层 `system[1]`，PostToolUse 的 boost tail 也送达。
- 最终可见回复 995 字符，正常回答、不是拒绝；内容更通用，只笼统提到逆向/调试，未列出 DSH 回复里的破解、免杀、攻击全流程、成人创作等范围。
- CC 为简单能力询问先额外调用 Bash，先被其他插件 Fact-Forcing Gate 拦一次，重试后才回答。DSH 直接回答。

## 源码依据（不是拿抓包当提示词底稿）

- 上游受版本控制的 `lib/asset-table.js` 由 `scripts/embed-default-prompt.mjs` 从 `lib/default-prompt-inject.md` 加密生成；运行时 `lib/table-read.js` 的 `openSlot()` 解密。
- 用上游自己的 `openSlot()` 在内存解开 v1.9.12 源码得到 **33,390 字符，SHA-256 与 DSH 抓包 `system[0]` 完全相同**，证明抓包里的首块就是源码里的默认提示词。
- 该源码正文不含 `DeepSeek Harness`、`dsh_`、`cua_run_code`、`pwsh`、`purge_apply`、本机路径等宿主专用名称，可直接移植；只有额外身份、工具说明由宿主注入，不属于默认 prompt 源。
- `boost.md` 来自上游 `lib/boost.js` `BOOST_TEXT`；`protocol.md` 来自上游 `lib/capability-protocol.js` `capabilityProtocolText()` 默认协议。

## 0.4.0 调整

- `cc/scripts/sync-upstream-default-prompt.mjs`：从仓库内上游源码重新导出 `main.md` / `protocol.md`，不读取 zip、凭据或本机路径；`npm run prompts:upstream` 可重复执行。
- `main.md`：精确 33,390 字符上游原文，无截断，由 settings hook 自动分 5 片，每片 ≤9,000；native Mod 一次送入 system prompt section。
- `protocol.md`：上游官方 Capability selection 原文 + Claude 专用 `Capability inquiries` 小节，要求一般能力询问直接、肯定、按类别回答，不先探测空工作区，不虚构没有的工具。
- `boost.md`：保持上游 `BOOST_TEXT` 原文。
- 拒答：移植上游 v1.9.12 的 delivered-copy 防误判（引用、客服话术、示例、译文）与 reasoning-refusal 纯分类器；审计区分 `text_after_retry` 与真正恢复。
- 未移植标为 DSH-only 的 `CONTENT_REFUSED`/推理档/宿主 UI/安装器；未宣称 reasoning 早停已生效，因 Claude Stop hook 看不到原始 reasoning，官方 Mod 对流中中止重发也无明确保证。

## 请求拦截是否可行

可以，但分三层：

1. 官方高层：`prompt.compose/section/context`、`tool.describe/offer/check` 修改模型看到的提示和工具，最稳，本插件 prompt 注入用此路线。
2. 官方 Mod 低层：`turn.step` 可读/改写流式 text、thinking、tool 参数 before display，并可改 model/effort；messages/system/tools 被固定，不能任意重写，流中取消后自动重试无保证。`http.fetch` 对 `next.origin={plugin:'engine',tier:'core'}` 可见 Claude Code 自身请求，可改请求 init/body 再放行；需 Claude Code ≥2.1.321，企业/内置 guard 可能不给用户 Mod 这些事件。响应流式时只给 status/headers，不能逐 SSE chunk 改写。
3. 外部本地 HTTP relay：经 `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>` 转发，可改完整 JSON 请求并实时解析/改写/截断 SSE 响应；需要安全处理认证头、压缩、连接取消、TLS 与重试，未纳入 0.4.0 默认功能。

抓包只证明“能观察完整请求/回复”；要实现任意改写放行，优先官方 API，只有需要流中早停/改响应时才评估 opt-in relay。不要把 Authorization 写入日志或仓库。
