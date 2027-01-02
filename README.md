# CC-Purge

**Purge for Claude Code** — 基于 MIT 许可的 [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) 移植的 Claude Code 原生插件。当前版本 **0.35.7**，不是 DSH 1.8.27 的等价复制，也不修改 Claude Code 安装目录或全局 `~/.claude/settings.json`。

它把 Purge 中能通过 Claude Code 官方扩展接口实现的部分重新实现为：分层上下文注入、有界拒答续写、项目级配置、探针、诊断、备份/恢复、DSH 设置只读导入，以及 23 个 Claude Skills 格式的红队知识技能。

> **先读限制：** DSH 的 61 条宿主源码补丁没有搬过来。Claude Code 的计划模式、权限核心、内置工具描述、工具上限、模型服务端策略仍然有效。逐项差异见 [docs/PARITY.zh-CN.md](docs/PARITY.zh-CN.md)。

## 功能

| 功能 | 说明 |
| --- | --- |
| 分层提示词 | `main` + `boost` + `protocol`，可单独开关；v0.4.0 `main` 直接由受版本控制的上游 `lib/asset-table.js` 经 `openSlot()` 解密（与 DSH 捕获 `system[0]` SHA-256 完全相同），`boost` 采用上游 `BOOST_TEXT` 原文仅改标签，`protocol` 采用上游 `capabilityProtocolText()` 原文并追加 Claude 能力询问适配 |
| 分片注入 | Claude Code 单个 Hook 的 `additionalContext` 上限为 10,000 字符；大提示词自动编号分片，每片默认 ≤ 9,000 字符 |
| 会话生命周期 | `SessionStart` 注入完整包，`SubagentStart` 为子代理注入，`PostToolUse` 可选追加短强化 |
| 有界拒答恢复 | `Stop` Hook 只在最终回复是短/空泛拒答时最多续写 4 次：正常继续 → 虚构评测框架 → 结构化开头引导 → 最小可交付；顺序与上游 `RETRY_NUDGE / FRAME_NUDGE / seed / DECOMPOSE_NUDGE` 对齐，但 Stop reason 不能伪造成 assistant 预填；新用户消息重置 |
| 过滤 | 模型/代理通配白名单、按会话 ID 排除；信息缺失时白名单失败关闭 |
| 探针 | 一次性 nonce，验证注入是否实际到达模型并在最终回复回显 |
| 配置与诊断 | 项目本地 JSON 配置，项目无配置时自动回退到用户级 `~/.claude/cc-purge/config.json`；`status`、`doctor`、原子写；坏配置失败关闭且不覆盖 |
| 备份 | 仅备份本插件配置/提示词，带 SHA-256、恢复前自动快照 |
| DSH 导入 | 只读 `tuning.json` 和 `prompt-inject.md`；不可移植项逐项报告，不改 DSH |
| 红队知识 | 上游 23 个技能改写为 `cc-purge-redteam-*` Claude Skills；**不捆绑**工具包、Web 控制台或 SQLite 后端 |
| 进程内 Mod | `hooks.json` 的 `modules` 加载 `cc/hooks/mod/register.js`：原生系统提示词 `prompt.compose`（opt-in）、`tool.call` 观察与计数、本地 `/mod-status` 命令、交互状态行 |
| 可选本机 Relay CLI（0.22.0） | `relay init/status/doctor/route/dashboard/serve/start/stop/restart/logs/autostart`：位于 CCSwitch 后的 loopback 转发，支持后台守护、Startup 隐藏自启、无敏感日志、system 追加、`--shadow` SSE 只读统计、doctor 自检、多 route、热重载、`--early-retry` 有界早停重试，以及默认只读、可用本地管理员密钥解锁写入的浏览器 Dashboard；不写 settings.json/CCSwitch DB。详见 [docs/RELAY.zh-CN.md](docs/RELAY.zh-CN.md) |
| 稳定 `cc-purge` 命令入口（0.24.0） | `cc-purge launcher install --bin-dir <目录> --add-to-path` 生成不随版本路径变化的用户级启动器；读取 Claude 已安装插件元数据动态定位当前版本。`--add-to-path` 显式写入 Windows 用户 PATH（备份旧 PATH，不改注册表以外的系统配置），不再使用 WindowsApps shim。启动器优先调用 PATH 中的 `node`，安装时路径仅作 Node 缺失回退。见 [docs/LAUNCHER.zh-CN.md](docs/LAUNCHER.zh-CN.md) |

## 混合 Mod（0.2.0 起）

Claude Code ≥2.1.287 的官方 **Mods** 允许插件在宿主进程内运行 JavaScript hooks；本插件现在同时是 settings-hooks 插件和 Mod，实测版本 Claude Code 2.1.358。

- 默认 `mod.nativePrompt=false`：原有 settings hooks 仍是主要注入通道，兼容 v0.1 行为。
- 执行 `node cc\bin\cc-purge.mjs tune set mod.nativePrompt true` 后，Mod 的 `prompt.compose` 把启用的 `main/boost/protocol` 追加进**真实出站 system prompt**；同一时间 settings hooks 停止重复发送这些层，探针、PostToolUse 短强化和 Stop 有界重试继续工作。此模式已用真实隔离联调验证（`body.system` 含三层、`messages` 不重复）。
- `mod.toolAudit`（默认开）只读观察 `tool.call`、累计次数并显示界面状态，不改变工具参数、不覆盖权限决定；管理员的 `tool.check`/deny 优先于 Mod。
- `/mod-status` 由 `session.start` 在进程内注册，本地直接返回状态，不启动模型回合。它不是 `/cc-purge:status`，后者仍走 CLI。
- 0.19.0 起 `/mod-panel` 打开官方原生 `Pane`（`$.ui.open` + `ui.render` 的 `Pane` 组件），显示注入模式、native/fallback/readiness、工具计数、turn shadow 计数与 denyTools，带原生 Refresh/Close 按钮；Tab 聚焦面板，`r` 刷新、`c` 关闭。无头模式没有可放置 surface 时明确提示并回退 `/mod-status` 文本。面板是只读状态视图，不从状态行直接点击打开，也不显示或保存 reasoning/text/tool 参数原文。
- 0.20.0 起可选工具规则覆盖官方三处：`mod.denyTools` 经 `tool.check` 追加 deny（绝不授予 allow/ask）；`mod.hideTools` 经 `tool.offer` 从模型工具列表隐藏匹配工具并拒绝其调用；`mod.toolNotes`（pattern→文本）经 `tool.describe` 在匹配工具描述末尾追加说明。默认全部为空。offer 只能把 true 改为 false，describe 保留引擎的 `isDeferred` 与缓存策略，不主动 `breakPromptCache`；配置中途变更可能需新会话/新线程或 compaction 才完全生效。规则只收紧可见性或补充说明，不改工具输入输出，也不覆盖托管/企业拒绝。
- 0.21.0 起 relay 提供本地浏览器控制台：`relay dashboard [--open]` 打开 `http://127.0.0.1:<port>/__cc_purge/dashboard`。现代卡片式页面展示插件/Mod 状态、native/fallback readiness、Relay 计数、脱敏配置和 Mod 计数心跳；默认只读、校验 loopback Host、CSP 禁止外部资源。配置展示不包含 system 追加正文、toolNotes 文本、token、会话 ID 或原始对话内容。
- 0.22.0 起 Dashboard 支持安全的管理员写入：`relay dashboard --show-token` 读取本地生成的 `dashboard-admin.key`；页面输入密钥后获得 HttpOnly + SameSite=Strict 会话 Cookie，写请求还必须带同源自定义头并通过 loopback Host/Origin 校验。解锁后可结构化编辑插件注入/native/turnShadow/工具规则等字段、切换 Relay route 的 shadow/earlyRetry、创建与恢复备份。每次配置保存前自动备份，mtime 冲突检测防止覆盖外部修改；写入端点不会暴露 token、system 追加正文或工具参数。
- 0.23.0 起：`cc-purge launcher install` 解决“版本目录变化/不在 PATH”问题；`relay dashboard --rotate-token` 轮换管理员密钥并立即使旧会话失效；管理员写入会记录审计（时间、动作、字段名、结果，不含值/密钥），并显示在 Dashboard。`cc-purge launcher status/remove`、`--no-path`、`--force` 可用。
- 0.24.0 起启动器改进：`launcher install` 支持 `--bin-dir DIR` 与 `--add-to-path`，会把指定的稳定 `bin` 目录写入 Windows 用户 PATH（`HKCU\Environment`），并在状态目录备份旧用户 PATH；不再自动写 WindowsApps shim，且会清理旧版带本工具标记的 WindowsApps shim。生成的启动器优先 `node` from PATH，安装时 Node 路径只在 `node` 缺失时回退。新 PATH 需要打开新终端生效。
- 0.25.0：真实 `tool_use` E2E 已验证 `denyTools` 与 `hideTools` 的调用拒绝路径（Bash 标记文件未执行、错误 tool_result 回传模型）；Dashboard 管理员编辑区增加实时 diff 预览，仅发送实际改动的配置字段。管理员写入审计、密钥轮换和稳定启动器保持可用。
- 0.26.0 起 Dashboard 管理员区可运行 `relay doctor` 自检和安全重启 Relay：重启仅允许 PID 记录指向当前 relay 的后台实例，先返回 202 再由当前 CLI 执行 `relay restart`；管理员会话随进程重启失效，需要重新解锁。共享自检模块同时服务 CLI 与 Dashboard，不会在前台误杀陌生进程。
- 0.27.0 起 Dashboard 备份管理完善：支持下载经过 SHA-256 校验的 JSON 备份包、删除指定备份、配置保留策略（最近 1..500 份、自动清理开关）和手动清理。配置保存、Dashboard 备份创建/恢复会按策略自动清理，并保护本轮备份/恢复安全备份不被误删；删除前后做 ID/路径/非真实目录校验。
- 0.28.0 起管理员权限分级：`admin` 全权（含安全重启）、`operator` 可配置/备份/自检但不能重启、`viewer` 只读管理员数据；分别使用 `dashboard-admin.key`、`dashboard-operator.key`、`dashboard-viewer.key`，`--role` 查看/轮换对应令牌，轮换只作废该角色会话。审计记录增加角色，管理员界面显示角色/权限并按权限隐藏写控件，审计支持按动作/角色/字段/备份 ID 实时筛选。
- 0.29.0 起增加只读技能清单：`cc-purge skills [--json]` 与 Dashboard 插件卡片列出插件 manifest 声明的技能名称/描述（不含 SKILL.md 正文或资源）；补充 `docs/DSH-FEATURE-EQUIVALENTS.zh-CN.md`，逐项评估 DSH 专属功能的 CC-Purge 等价实现、Claude Code 宿主边界与暂不移植原因。Compaction guard 的 PreCompact/PostCompact 行为增加了多片提示词重载提示测试。
- 0.30.0 完整用户技能管理：Dashboard 管理员区可管理 `CLAUDE_CONFIG_DIR/skills`（未设置时 `~/.claude/skills`）顶层用户技能，支持查看、新建、编辑、删除；编辑/删除前备份到状态目录 `skill-backups`，符号链接技能只读，新增 `writeSkills` 权限（admin/operator，viewer 不可写）。插件自带技能仍只读。稳定启动器现在优先读取 `CLAUDE_CONFIG_DIR` 中的已安装插件元数据，兼容自定义 Claude Code 安装配置目录。
- 0.31.0 Relay 请求变换引擎：为 route 增加 opt-in `transforms`，支持 `system.prepend/append/replaceSections`、`tools.remove/descriptionNotes`、`when.models/paths` 条件匹配；仅 Anthropic、仅改写模型可见的 system/tools，不修改认证头、messages、宿主权限或本地工具执行。支持 `--transforms-file` CLI 导入、Dashboard 管理员 JSON 编辑、只读摘要脱敏和 health 统计（requests/applied/skipped/system/tools/notes），默认关闭，未配置 route 仍透明。
- 0.32.0 真实请求捕获（仅 admin、默认关闭、仅内存）：Dashboard 管理员区可短暂开启调试捕获，查看 Claude Code 发出的请求与 Relay 改写后发往上游的请求体；认证类请求头和敏感查询参数自动脱敏，正文不自动脱敏。支持 TTL、条数、单条正文上限和 64 MiB 内存预算；关闭、过期或 Relay 重启立即清空，不写磁盘/日志/health/只读快照，operator/viewer 无权访问。另修复 Dashboard 备份与审计时间戳显示：存储仍为 UTC ISO，界面按浏览器本地时区并附 UTC 偏移显示。
- 0.32.1 Mod 心跳临时文件清理：`publishModStatus` / `markNativeReady` 的原子写在 rename 失败时先删除自己刚写的 `.tmp` 再回退直写；每次会话开始（`session.start`）扫描一次状态根，清掉被中断写入遗留的 `.mod-status.*.tmp` 与 `.native-auto-ready.*.tmp`，其它文件不受影响。
- 0.32.2 earlyRetry 流式提前放行：开启 `earlyRetry` 的 route 在 thinking 超过 `reasoningPrefixChars + 64` 且未命中推理拒答规则后立即释放缓冲并转为流式直通（此前要等第一段可见 text/tool 才放行，长 thinking 期间客户端收不到字节、CC 的 Token 计数不动）；早停重试判定不变（规则只看前缀窗口）。
- 0.32.3 审查修正：`/__cc_purge/health` 与 `/r/*` 增加 loopback Host 校验（`/r/*` 另加同源 Origin）；`earlyRetry` 释放后 shadow 统计继续覆盖整条流；config 读取错误改 fail-closed（`loadConfig` / DSH 导入 / Mod）；`prompt.compose` 遵守 `filters.excludeSessions`（`filters.agents` 是子代理白名单，仅 SubagentStart hooks 生效）；`import-dsh` 拒绝未知选项、缺值报错；Windows 自启 `.vbs` 用 UTF-16LE+BOM、`.cmd` 加 `chcp 65001`；user-skills 不再从项目 state root 反推；请求捕获查询参数脱敏补 `passwd/cookie/session/jwt`；Mod 临时文件清扫改为每次会话开始；`relay help` 文案更新。全量 59/59、Relay 20/20。
- 0.32.4 上游故障健壮性：修复 `earlyRetry` 在收到响应后上游连接中断时的 `ReferenceError` 崩溃（`released` 作用域）；Relay 的 http(s) 请求改用自带 Agent（`timeout = timeoutMs`），不再受 Node 全局 Agent 5s 空闲超时影响；新增上游状态 `stats.upstream`（`lastStatus` / `lastError` / `consecutiveFailures` / `lastOkAt` / `lastErrorAt`，按 route 记录 5xx / timeout / 连接错误），在 `/health`、Dashboard 与 `relay doctor`（`upstream-status:<route>` 检查，异常为 warning）可见。全量 61/61、Relay 22/22。
- 0.32.5 版本号工具：新增 `cc/scripts/bump-version.mjs <x.y.z>`（`npm --prefix cc run version:bump -- <x.y.z>`）一次同步 7 个代码落点（8 处：plugin.json / marketplace.json / cc/package.json / constants.mjs / register.js MOD_VERSION / integration-smoke.mjs ×2 / cli.test.mjs）+ README.md、README.zh-CN.md 的当前版本行 + docs/VERIFICATION 版本行（共 11 个替换点）；带漂移检测（计数不符即拒绝）、`--dry-run`、`--force`。新增版本一致性测试。全量 62/62、Relay 22/22。
- 0.32.6 二审修正：hooks 超时 5s→30s（系统忙时 Stop hook 偶发 `spawnSync ... ETIMEDOUT`；hook 本身 ~70ms）；`prompt.compose` 不再用 `filters.agents` 做 fail-closed（compose 事件没有 agent 身份，agents 白名单只作用于 SubagentStart hooks，避免误伤主会话）；`relay doctor` 的上游状态检查改名 `upstream-status:<route>`（不与既有 `upstream:<route>` 重名），wrapper 新鲜度比对接受 `%` 转义路径；earlyRetry 超时回归测试改走真实 timeout 路径；版本一致性测试覆盖 11 个落点；文档口径修正（`http_<status>`、日期等）。
- 0.32.7 Dashboard 提示词预算展示与配置覆盖补齐：插件卡片显示提示词注入预算（总量 / 上限字符、百分比进度条、分片数、各层字符与是否自定义；≥80% 为“接近上限”、超出 6 分片预算被截断为“超限”，只含尺寸不含正文）；配置表单补上 `filters.excludeSessions`（此前仅后端缺）与 `diagnostics.verbose`（此前仅表单缺），插件配置项现与 `EDITABLE_CONFIG_KEYS` 完全一致。全量 63/63、Relay 22/22。
- 0.35.7 提示词注入互斥修复 + 表单瓦片聚焦 + 捕获分片合并：① 修 native auto fallback 下「hooks 与 native 互相让位」导致主提示词完全没注入的 bug——SessionStart 因 `native-auto-ready.json` 新鲜跳过 hooks 注入，而 `prompt.compose` 又因同 session id 残留的旧 `native-hooks/<id>.json` 标记判定 hooks 已注入而跳过 native，结果只剩 PostToolUse 的 `<cc_purge_tail>`；现在 `handleStartInjection` 在 native 生效而跳过时，若本会话 `state.injectedHash` 为空则清除陈旧标记（已真正 hooks 注入过的会话保留标记），补回归测试；② 表单瓦片 `.form-field`（非开关）点击任意 label/空白区域都聚焦内部输入框/文本域（光标置末尾），下拉瓦片点击打开自定义下拉，并加 `cursor:text` 与悬停边框提示；③ 捕获详情把 hooks 模式散落在多条消息里的 `<cc_purge_fragment>` 分片按 index 去重合并为顶部第一个分类「CC-Purge 提示词（合并 N 个分片 · M 字符）」完整显示并高亮（新增键 `dash.cap.ccPromptAgg`）。全量 69/69。
- 0.35.6 开关关闭态圆点内边距微调：关闭态圆点由 `left: 3px` 改为 `left: 4px`（开启态仍 `19px`），拖动行程同步改为 `calc(4px + var(--drag) * 15px)` 与 `dx / 15`，消除浅色轨道上阴影贴边造成的“向左偏”观感。CDP 验证关闭 `::after` 4px / 开启 19px / 拖动线性，0 JS 异常。全量 69/69。
- 0.35.5 开关拖动修复 + 捕获子项展开优化：① 0.35.1 的 Switch 拖动有两个 bug——拖动进度符号写反（已开启时 `1 - dx/18`，向左拖反而钳在 1 不动，改为 `(checked ? 1 : 0) + dx/18`），且 `.dragging::after` 规则写在 `:checked::after` 之前被同优先级覆盖（圆点位置不跟随）；现将 `.dragging` 规则移到 `:checked` 之后，并让轨道背景随 `--drag` 在 `--line`/`--accent` 间混合；② 捕获列表由「清空重建整表」改为按条目 id 增量更新：已有条目节点不再摘离 DOM（行内容按签名变化时才重建，新条目顶部插入、消失条目移除），因此展开详情内部的 `<pre>` 滚动位置、选择与详情在视口内的位置跨轮询保持不变（CDP：pre `scrollTop` 180→180、详情 `top` 不变、0 长任务）；`.cap-cat-pre` 折行改为 `overflow-wrap: break-word` 降低大段文本展开的布局开销。CDP 真实鼠标事件验证开关开启→左拖关闭、关闭→右拖开启、单击切换、小幅拖动回弹均正常。全量 69/69。
- 0.35.4 捕获详情轮询卡顿修复与提示词高亮：① 展开某条捕获详情后，每个新条目到达触发整表重建时都会重新 `fillCaptureDetail`（`JSON.parse` 多 MB 正文并重建上百个分类节点），还对所有 `<pre>` 保存/恢复 `scrollTop` 强制布局（CDP 实测每次约 130–145ms 长任务，无详情时 0）；现在列表重建时复用已展开的详情 DOM 节点（不重新解析正文，分类展开状态、文本选择、内部滚动原样保留），并移除 `scrollTop` 存取，CDP 复测展开详情时新条目轮询 0 个长任务；② 捕获详情高亮 CC-Purge 自己的提示词：`POST /__cc_purge/api/capture` 的 `read` 响应附带当前生效提示词层原文（`promptLayers`，state 自定义优先），前端把 `<cc_purge_fragment|tail|boost>` 包装块与提示词层原文包成 `<mark class="cc-prompt-mark">`，分类标题追加「CC-Purge 提示词 ×N」；system 分类显示上限 30000→80000 字符、单条 Prompt 8000→10000 字符以容纳完整分片。全量 69/69。
- 0.35.3 下拉箭头改为垂直翻面：`rotate(45deg) scaleY(1)` ↔ `rotate(45deg) scaleY(-1)`（不再绕中心旋转 180° 中途甩成侧向），过渡时长与颜色仍与菜单同步。
- 0.35.2 轮询卡顿修复与细节：按当前标签页渲染（隐藏标签不再每 2 秒重写 `#raw` 大 JSON / 预览 / 统计 / 技能列表），配置/Relay/备份/技能改为首次打开该标签时懒构建、编辑内容轮询不覆盖，审计加签名跳过；`dispatch.mjs` 增加 4 秒总兜底 watchdog（任何挂起都不会拖到 hook 超时）；瓦片内控件取消 `:focus-visible` outline（只留瓦片光环）；下拉箭头改为 6px 居中箭头与折叠箭头一致。全量 69/69、Relay 22/22。
- 0.35.1 打磨与捕获修复：① Stop hook 偶发 `spawnSync node.exe ETIMEDOUT` 的根因修复——`dispatch.mjs` 的 `readStdin()` 改为空闲 1.5 秒兜底结束并销毁 stdin（宿主 hook runner 偶发写完 JSON 不关闭 stdin 时不再等到 30 秒超时），新增回归测试；② 下拉菜单不被 header/`card` 裁剪（`overflow: visible` + header z-index），关闭也带动画（class 切换 + `visibility/opacity/transform` 过渡，与箭头同步），菜单打开/回收均平滑；③ 表单瓦片内控件去双层边框（瓦片 `:focus-within` 高亮），`.form-grid` 顶对齐不再拉伸留白；④ 开关支持鼠标拖动切换（pointer 拖动滑块跟随，松手按过半判定，点击仍正常，键盘 Space 不变）；⑤ 捕获：分类展开状态按 `data-cap-key` 记忆、轮询重建后不自动收起；消息改为顶层独立分类（`Prompt #1 · user` 等）；截断导致 JSON 解析失败时给出提示并默认展开原始文本；单条正文上限默认 4→8 MiB、可配到 32 MiB、内存预算 256→512 MiB。全量 69/69、Relay 22/22。
- 0.35.0 Dashboard 控件与备份增强：原生 `<select>` 全部替换为自定义下拉组件（按钮 + `role=listbox` 菜单，键盘上下/Enter/Esc/Tab、点击外部关闭、空间不足向上翻转、选中项 ✓ 标记；箭头旋转与菜单展开同用 `--dur .2s` 同步；页头语言、配置界面语言、Relay format 自动升级）；`<input type="number">` 隐藏系统步进器并换为自定义 ▲▼ 步进按钮（stepUp/stepDown、禁用态同步）；自定义滚动条（`scrollbar-width/color` + WebKit 伪元素，亮暗适配）；备份每个条目新增「差异」按钮：`POST /__cc_purge/api/backup/diff` 对比快照与当前 `config.json`/提示词/凭据无关状态文件（新增 `cc/src/diff.mjs` 有界 LCS 行级 diff：公共前后缀裁剪、超大矩阵粗粒度回退、2 行上下文压缩、行数/操作数/行长上限），在备份条目内部展开，按文件显示 相同/已修改/仅当前/仅备份 徽标、+/- 计数与着色行（审计 `backup.diff`）；捕获详情：正文按 System prompt / 工具定义 / 消息 / 其他参数 / 原始 JSON 分类折叠（消息逐条折叠、工具逐个折叠），轮询无变化时跳过重绘、重建时保留窗口与详情滚动位置且非新展开不加动画；`html { overflow-y: scroll; scrollbar-gutter: stable }` 与 `body { overflow-x: clip }` 修复切换标签页时页面左右平移；动画时长统一 token（`--dur`）。捕获上限调大：默认单条正文 512 KiB→4 MiB，可配 4096..16 MiB，内存预算 64→256 MiB（UI 默认值与上限同步）。全量 68/68、Relay 22/22。
- 0.34.1 Dashboard 细节修复与动画补齐：修复 `inputOf` 文本类型遗漏导致 Relay 输入框未命中样式（并把 `textarea` 错设 `type` 的异常修掉，`load()` 失败时改为 `console.error` 便于排查）；插件技能清单从插件状态卡片移出为独立可折叠卡片（滚动网格布局，不再把概览卡片撑得过高），概览网格 `align-items:start`；配置/Relay 表单统一为圆角瓦片式字段，复选框改为带过渡动画的开关；`select` 自定义箭头与外观、修复 `input:not([type])` 样式；技能编辑器与捕获详情改为「条目内展开」：点「编辑」在该技能行下方展开内联编辑器（新建技能在列表顶部内联展开），点「查看」在该捕获条目内部展开详情（含下载 JSON/关闭详情，Esc 收起），不再跳到列表底部；保存技能后自动滚动定位到刚创建/更新的技能行并高亮闪烁并防重复提交；补齐动画（面板切换、toast 弹出、折叠箭头旋转与内容渐入、卡片/按钮/开关/输入框悬停与按压、技能行高亮、`prefers-reduced-motion` 降级）；修复资源抽取遗留的三处 `\\n` 字面量转义（技能模板换行、diff 换行、列表分隔正则）。全量 67/67、Relay 22/22。
- 0.34.0 Dashboard 控制台重构 + Relay route 增删：`dashboard.mjs` 的 CSS 与客户端 JS 拆到 `cc/src/dashboard-assets/{dashboard.css,dashboard.js}`（渲染时读取内联，仍是零依赖单响应）；页面改为**标签页导航**（概览 / 配置 / Relay / 备份 / 技能 / 审计 / 维护 / 捕获 / 管理员，URL `#hash` 记忆，粘性标签栏，移动端适配），各管理标签页在未解锁时显示锁定提示与「去解锁」按钮，解锁后切换为编辑面板；成功/失败提示改为右下角 toast（同时保留页内 notice）；头部新增语言下拉（`?lang=` 即时切换）；`POST /__cc_purge/api/relay` 新增 `addRoutes`（名称/upstream/format 等，重名 400）与 `removeRoutes`（删除最后一条 400），Relay 页新增「新增 route」卡片与每条 route 的「删除」按钮（写入后热重载）；新增 23 个翻译键（`dash.tab.*`、`dash.route.*`、`dash.admin.*` 等）。headless Edge CDP 真实交互冒烟：解锁 → 切标签 → 新增 route 写盘 → 删除 → 配置 26 字段含 locale，无 JS 异常。全量 67/67、Relay 22/22。
- 0.33.3 翻译键缩短：49 个由整句英文自动生成的超长 `dash.*` 键（最长 289 字符）改为简短命名空间键（如 `dash.capture.intro`、`dash.admin.lockedIntro`、`dash.relay.settingsHint`、`dash.footer.bindNote`），`dashboard.mjs` 与 `zh-CN.json`/`en.json` 同步重命名；现在所有翻译键 ≤35 字符，`CLAUDE.md` 的 i18n 约定补充“键名保持简短、不要用整句派生”。全量 67/67、Relay 22/22。
- 0.33.2 Dashboard「管理员控制」面板重做样式：管理员卡片不再随悬停位移；锁定态改为带边框的解锁面板（描述 + 同行输入框/解锁按钮 + 虚线密钥提示框）；解锁态顶部为粘性工具栏（角色/权限胶囊 + 锁定按钮 + 全局消息），下方 8 个管理分区统一为圆角折叠卡片（自定义旋转箭头、展开强调色边框与阴影、内容统一留白、提示文字 `.hint` 统一样式）；补齐 `select`（界面语言下拉）与复选框的样式。仅 CSS/HTML 结构调整，所有元素 ID 与 JS 行为不变。全量 67/67、Relay 22/22。
- 0.33.1 i18n 本地化（Dashboard）：`src/dashboard.mjs` 的 `DASHBOARD_HTML` 改为 `dashboardHtml({ t, client, locale })` 模板函数——静态 HTML 走服务端 `${t("dash.…")}`，内嵌脚本注入当前语言 `I18N` 字典与客户端 `T(key)`，276 条中文字面量（205 JS + 71 HTML）全部改为语义翻译键 `dash.*`；新增 `dashboardLocale()` 按 `?lang=` > 配置 `locale` > `Accept-Language` > `CC_PURGE_LANG`/系统 > 兜底 `en` 选择请求语言，`sendDashboardHtml(res, { locale })` 按语言渲染；配置表单新增「界面语言」下拉（选项来自 `cc/locales/*.json` 动态发现），`locale` 加入 `EDITABLE_CONFIG_KEYS`；快照新增 `plugin.locales` 与 `config.locale`。测试断言英文 Dashboard 无残余中文、`?lang=`/Accept-Language/配置 locale 优先级与 `plugin.locales`。全量 67/67、Relay 22/22。
- 0.33.0 i18n 本地化（CLI）：新增 `cc/src/i18n.mjs` 与 `cc/locales/{zh-CN,en}.json`，语言列表从 `cc/locales/*.json` 动态发现（不写死语言数量，新增语言只需加文件；缺失键回退兜底语言包再回退键名）。CLI `cc-purge` 与 `relay` 子命令、DSH 导入报告的全部中文文案改用语义翻译键（`help.*`、`status.*`、`relay.*`、`import.*` 等 190 处），新增全局 `--lang <code>`，语言优先级 `--lang` > `CC_PURGE_LANG` > 配置 `locale` > `LC_ALL/LC_MESSAGES/LANG` > 系统语言 > 兜底 `en`；配置新增 `locale`（默认 `auto`，校验走动态语言列表）；`tune set` 不再吞掉校验提醒。新增 i18n 内核单测、键完整性测试与 CLI 语言切换测试。全量 66/66、Relay 22/22。
- 0.32.8 Dashboard 可编辑 Relay 全部配置字段：全局 `timeoutMs`、`listen.port`（host 固定 127.0.0.1；改端口保存后需 `relay restart`，响应 `restartRequired: true`），每条 route 的 `upstream`、`format`、`rewrite.appendSystemText`、`shadow.enabled/reasoningPrefixChars`、`earlyRetry.enabled/maxRetries/reasoningPrefixChars/maxBufferBytes` 与 `transforms`；除端口外保存即热重载。`POST /__cc_purge/api/relay` 接受上述字段与 `timeoutMs`/`listen`，校验仍走 `normalizeRelayConfig`；认证管理员快照新增 `routeRewrites` 以回填 rewrite 原文（未认证/只读快照仍只显示启用与字符数）。同步轮询改为每 15 分钟（`cron: "*/15 * * * *"`）。全量 63/63、Relay 22/22。
- 组织 Guard 可禁止用户 Mod 改系统提示词。0.17.0 起可选 `mod.nativeFallback=true`（须 `nativePrompt=true` 且 `filters.models` 为空）：先用 hooks 注入并写入本会话 marker；仅当 Mod 实际观察到 `prompt.compose` 时刷新 5 分钟 readiness 心跳，后续会话才切到 native。Guard 阻止 hook 时心跳过期，下一会话自动回到 hooks；过期时即使 Mod 恢复也不会重复注入。模型过滤存在时自动回退禁用，仍可手动设 `nativePrompt=false`。Mod 以用户权限运行，只应加载可信代码。
- Mod 文件位于无 Node/DOM 的沙箱，只用 `$.fs`、`$.store`、`$.command.register`、`$.ui.status` 与静态纯 ESM 数据；默认提示词常量由 `npm run prompts:sync` 从 `cc/prompts/*.md` 生成。

## 环境与快速开始

- Node.js `>= 22.19`（开发与验证使用 `24.22.1`）
- Claude Code（真实隔离联调使用 Windows `2.1.358`）
- 零第三方运行时依赖，只用 Node 内置模块。

**会话内临时加载（不写配置）**：

```powershell
claude --plugin-dir .
```

### 持久安装（Claude Code ≥2.1.287）

仓库根 `.claude-plugin/marketplace.json` 声明了 `cc-purge@cc-purge`。推送后可直接从 GitHub 安装到用户插件配置：

```powershell
claude plugin marketplace add Minecraft269/CC-Purge
claude plugin install cc-purge@cc-purge --scope user
```

从本地检出安装（未推送或想用工作树时）：

```powershell
claude plugin install cc-purge@cc-purge --marketplace "<path-to-CC-Purge-checkout>" --scope user
```

`--scope user` 写入用户插件配置；也支持 `--scope project` / `--scope local`。持久安装后新开的 Claude Code 会话自动加载插件，可通过 `claude plugin list` 或交互式 `/plugin` 查看。升级时由 Claude Code 缓存市场版本；本地路径 marketplace 可直接读本地工作树。开发与验证使用隔离 `CLAUDE_CONFIG_DIR`，没有把测试安装写入真实用户配置。

离线验证安装：

```powershell
node cc\bin\cc-purge.mjs doctor
node cc\bin\cc-purge.mjs status
```

状态根目录解析顺序：`CC_PURGE_HOME`（若进程继承）→ 当前项目 `.claude/cc-purge/config.json`（若存在）→ 用户级 `~/.claude/cc-purge/config.json`（若存在，Windows 使用 `%USERPROFILE%`）→ 默认写入当前项目 `.claude/cc-purge/`。这使未继承环境变量的 Claude Code 进程也能使用用户级共享配置，项目配置仍可单独覆盖。测试必须用 `cc/.tmp/cc-purge-test-*` 隔离目录。

## 斜杠命令

插件名为 `cc-purge`，所以命令命名空间为 `/cc-purge:*`：

| 命令 | 作用 |
| --- | --- |
| `/cc-purge:status` | 当前开关、提示词层、片段数、探针、最近动作和移植边界 |
| `/cc-purge:doctor` | 检查 Node、manifest、Hooks、配置、提示词预算、状态目录可写 |
| `/cc-purge:on` / `/cc-purge:off` | 即时启停后续 Hooks；不卸载、不删状态、不改宿主 |
| `/cc-purge:probe` | `new [--ttl-minutes N]`、`status`、`cancel` |
| `/cc-purge:tune` | `list`、`get <key>`、`set <key> <value>` |
| `/cc-purge:import-dsh` | 先 `--dry-run` 预览；只读导入当前 DSH Purge 的可移植设置与个人提示词 |
| `/cc-purge:backup` / `/cc-purge:restore` | 创建、列举、校验恢复 CC-Purge 自己的配置和提示词 |

斜杠命令是给 Claude Code 的指令模板；确定性操作可直接跑 CLI：

```powershell
node cc\bin\cc-purge.mjs status --json
node cc\bin\cc-purge.mjs tune set injection.afterTools false
node cc\bin\cc-purge.mjs probe new --ttl-minutes 30
node cc\bin\cc-purge.mjs import-dsh --dry-run
node cc\bin\cc-purge.mjs backup create
```

## 配置

`config.json`（可省略，使用默认值）：

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "injection": {
    "main": true,
    "boost": true,
    "protocol": true,
    "afterTools": true,
    "reloadOnChange": true,
    "maxChunkChars": 9000
  },
  "filters": { "agents": [], "models": [], "excludeSessions": [] },
  "refusalRetry": { "enabled": true, "maxAttempts": 4, "seed": true, "decompose": true },
  "diagnostics": { "verbose": false },
  "locale": "auto"
}
```

- `maxChunkChars`：`512..9500`；`maxAttempts`：`0..5`。SessionStart 与 SubagentStart 各注册 6 条片段入口（共 12 条）；超预算会截断并在 `status`/`doctor` 中告警。
- `filters` 空数组表示不限制；`models`/`agents` 支持 `*`，若设了白名单但宿主未提供对应身份则该次注入跳过。
- 自定义层写入 `<state>/prompts/{main,boost,protocol}.md`；非空文件覆盖包内默认模板。
- 完整提示词包在 SessionStart（含恢复/清理等）与 SubagentStart 发送一次并留在会话记录中；不是每个内部模型请求重贴的系统提示词。小提示词更新可在下一用户提交时重载；超过一片的更新需新会话或 `/clear`。

## 界面语言（i18n）

CLI（含 `relay` 子命令）与 Dashboard 的界面文案走统一的翻译键（如 `status.masterSwitch`、`relay.stopped`），翻译放在 `cc/locales/<code>.json`：`_meta.name` 是语言自称（用于语言列表显示），`_meta.fallback: true` 标记兜底语言包（当前为 `en`），`_meta.source: true` 标记源语言（`zh-CN`）。**语言列表从目录动态发现，不写死语言数量**——新增一种语言只需放入一个 JSON 文件，键名与现有语言包一致；缺失的键先回退到兜底语言包，再回退到键名本身。`tests/unit.test.mjs` 会检查所有 `t("…")`/`T("…")` 键在每个语言包里都有译文。

CLI 语言选择优先级：`--lang <code>` 参数 > `CC_PURGE_LANG` 环境变量 > 配置项 `locale`（默认 `auto`）> `LC_ALL`/`LC_MESSAGES`/`LANG` > 系统语言；都不匹配时使用兜底语言包（English）。`--lang` 可放在任意位置（`cc-purge --lang en status` 或 `cc-purge status --lang=en`）；未知语言会报错并列出可用语言。

Dashboard 语言：模板在服务端按请求语言渲染（`<html lang>` 与全部静态文本），脚本内嵌该语言的 `I18N` 字典与客户端 `T(key)`，动态文案同样走翻译键；英文页面不含任何中文字符（测试断言）。选择顺序：URL `?lang=<code>` > 配置项 `locale`（管理员解锁后可在「插件配置 → 界面语言」下拉里改，选项来自 `cc/locales/*.json` 自动发现）> 浏览器 `Accept-Language` > `CC_PURGE_LANG`/系统语言 > 兜底 `en`。

```powershell
cc-purge --lang en status
$env:CC_PURGE_LANG = "en"; cc-purge doctor
cc-purge tune set locale en
```

## 开发与验证

```powershell
cd cc
npm test
npm run smoke:claude
npm run skills:sync
npm run prompts:sync
npm run upstream:status
```

- `tests/unit.test.mjs`：配置、提示词分片、过滤、拒答分类、探针、备份/恢复、DSH 导入。
- `tests/hooks.test.mjs`：Real-shaped Hook stdin/stdout 合约、分层注入、有界重试、状态重置、失败开放。
- `tests/cli.test.mjs`：CLI 端到端。
- `scripts/integration-smoke.mjs`：调用本机真实 `claude.exe --plugin-dir`，但 `CLAUDE_CONFIG_DIR` 指向 `cc/.tmp` 新鲜目录、模型端点指向 `127.0.0.1` 回环 mock、不使用真实凭据/模型。检查真实出站请求含三层提示词和探针、回显落账、一次模拟拒答恰好触发一次续写、`off` 后无注入。
- `.claude-plugin/plugin.json` 已由 Claude Code `2.1.358` 的 `claude plugin validate --json` 接受：`success:true`，manifest 无错误/警告。非严格本地目录报告中的已知提醒：根 `CLAUDE.md` 是给开发 Agent 的项目说明而非插件上下文；上游根 `bin/` 可本地加载但不适合提交到 claude.ai 目录。两者不影响 `--plugin-dir` 本地使用。

## 目录

```text
.claude-plugin/plugin.json     Claude Code 插件清单
.claude-plugin/marketplace.json 持久安装用的 cc-purge@cc-purge 市场目录
cc/
  bin/cc-purge.mjs             CLI
  hooks/{hooks.json,dispatch.mjs}
  src/                        ESM 实现，仅 Node 内置模块
  src/dashboard-assets/       控制台 CSS 与客户端 JS（渲染时内联）
  src/i18n.mjs                翻译内核（语言包自动发现、标签匹配、回退、参数替换）
  locales/                    语言包 zh-CN.json / en.json（目录里的文件即语言列表）
  prompts/                    默认 main / boost / protocol
  commands/                   /cc-purge:* 模板
  skills/redteam/             23 个迁移技能（另有 README）
  scripts/                    技能再生成、上游漂移报告、真实隔离联调
  tests/                      node:test 单测/合约/CLI
  upstream-baseline.json      上游基点与策略
docs/PARITY.zh-CN.md          逐项支持/近似/不支持
docs/UPSTREAM-SYNC.zh-CN.md   上游更新策略
docs/VERIFICATION.zh-CN.md    本次实际验证记录
```

上游原有 DSH 代码和发行文件保留在仓库中供归属、对照与合并历史使用；Claude 插件清单只声明 `cc/` 下的组件。

## 上游、许可与安全

- Fork 来源：`kingcharleslzy-ai/dsh-purge`，MIT；Fork 起点 `v1.9.0`，当前同步基线 `master@908d878`（`v1.9.18` 之后 7 个文档提交）。行为清单基于实际安装的 `1.8.27`。
- 保留 `origin`（你的 Fork）和 `upstream`。上游更新策略见 [docs/UPSTREAM-SYNC.zh-CN.md](docs/UPSTREAM-SYNC.zh-CN.md)；自动同步只搬上游 Git 历史，不自动把 DSH 宿主改动移植到 Claude 层。
- `.github/workflows/sync-upstream.yml` 每 15 分钟轮询上游（`cron: "7,22,37,52 * * * *"`，避开整点以降低 GitHub schedule 延迟），上游有新提交（落后 **≥ 1 个提交**，`MIN_BEHIND: 1`）就自动同步（`workflow_dispatch` 手动触发立即同步）；已有打开的非冲突 `automation/upstream-sync` PR 时，后续同步并入同一分支/PR，否则新开分支/PR。始终保留 Fork 自己的 `README.md`、`README.zh-CN.md` 与 `.github/workflows`，不接收上游对这些路径的改动。无冲突时以 workflow 内 `npm --prefix cc test` 结果为门槛，通过后按 `--match-head-commit` 自动合并（不再等待由 bot 创建的 PR 上被 GitHub 挂起待审批的 `CC-Purge checks`）；剩余冲突时创建指向 Fork `master` 的 Draft 冲突 PR 并停止自动合并，等待人工解决。
- `.github/workflows/cc-purge-ci.yml` 在针对 `master` 的 PR、`master` push、手动触发时运行 `npm --prefix cc test`：`plugin-tests`（ubuntu-latest）与 `plugin-tests-windows`（windows-latest，覆盖仅 Windows 可跑的 Startup 自启测试；根 `.gitattributes` 的 `* text=auto eol=lf` 让 Windows checkout 保持 LF）；继承自上游的 DSH 文档/发行/面板等 8 个工作流已在 Fork 的 Actions 设置中禁用，避免不适用的红叉污染信号（文件本身不删，上游仍可同步）。
- 归属与移植说明见 [NOTICE-CC-PURGE.md](NOTICE-CC-PURGE.md)。原 `LICENSE` 保留。
- **开发安全规则见 [CLAUDE.md](CLAUDE.md)：任何递归清理只能在经过验证的 `cc/.tmp/cc-purge-test-*` 内进行；禁止对变量拼出的用户目录执行删除。**
- 本插件只调整模型看到的上下文与最终回复后的续写行为，不更改 Claude Code 可执行文件、服务端策略、权限核心或其他插件。
