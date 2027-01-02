# CC-Purge 与 DSH Purge 的能力对照

行为基线：已安装的 DSH `dsh-purge-community@1.8.27`（官方市场提交 `679a5e59…`，DSH `0.3.0-rc.5`）；当前同时对照上游源码 `master@908d878`（`v1.9.18` 之后文档提交）。Claude 版代码写在 Fork 基点之后的新目录；当前插件版本见 README / `cc/package.json`。

设计原则：**只使用 Claude Code 官方插件接口；不伪造 DSH 宿主补丁数量，不把近似能力写成完全等价。**

## 支持

| 能力 | Claude Code 实现 |
| --- | --- |
| 主提示词、尾部强化、能力协议三层 | SessionStart 完整注入；自定义层存于项目状态目录 |
| 提示词更新 | 下次 UserPromptSubmit 检测哈希；单片段可直接更新，多片段需新会话/`/clear` |
| 尾部强化 | 默认开启的 PostToolUse 短 `cc_purge_tail`，不修改工具输出本身 |
| 模型/代理白名单、排除会话 | SessionStart/SubagentStart 身份字段；非空白名单缺字段时失败关闭 |
| 有界拒答重试 | Stop Hook 检查最终文本；默认最多 4 次（可调 0–5，自限）：normal → fiction frame → seed guidance → decompose；文案与顺序贴近上游，但 Stop reason 不是 assistant 预填 |
| 自动重试预算隔离 | 每用户回合计数；新的 UserPromptSubmit 重置；成功后清零；不叠加其他 Hook 的续写链 |
| 探针 | nonce 经上下文送达；仅最终回复原样出现才记为已回显；可过期/取消 |
| 配置/状态/自检 | CLI + `/cc-purge:*`；原子写、坏配置不覆盖且不注入 |
| 备份/恢复 | 配置与提示词 SHA-256 校验，恢复前自动安全快照 |
| DSH 设置与个人提示词导入 | 只读；预演不写；只映射可移植布尔开关；不打印个人提示词正文 |
| 红队知识 | 23 个上游技能转换为 Claude Skills，路径/工具名改写，保留归属与许可 |
| 原生系统提示词（v0.2 Mod，opt-in） | `prompt.compose` 追加 `cc-purge:native` session section；`mod.nativePrompt=true` 时 settings hooks 让出主注入避免重复。受官方 Guard 限制，默认关闭以兼容旧版/受管环境 |
| 进程内工具观察、UI、命令 | `tool.call` 只观察不阻断；`/mod-status` 本地即时命令；交互终端状态行。可经官方 Mod API 收紧工具可见性（hideTools→tool.offer）并追加描述说明（toolNotes→tool.describe）；不授予 allow、不绕过托管/企业拒绝 |

## 近似（行为接近，但不是 DSH 原来的层级）

| DSH 行为 | Claude Code 现实限制 | CC-Purge 折中 |
| --- | --- | --- |
| 系统提示词区间中每步重贴 | settings hooks 只能给 `additionalContext`；启用 v0.2 Mod 后可追加 session section，但仍不是原位替换 DSH 补丁的每个区间 | 默认 Hooks：SessionStart/SubagentStart 完整包、工具后小段 boost；opt-in native：真实 system prompt 的 `cc-purge:native` section；探针仍走 Hook |
| 大规模/系统级持久性 | 会话记录会进入后续请求，但优先级低于真正的系统提示词，压缩后可能减弱 | 分段控制在 10k 上限内；PostToolUse 重申；不保证模型一定服从 |
| assistant 预填（seed-prim） | Stop Hook 只能返回 `decision:"block"` 和 `reason`，不能伪造历史 assistant 消息 | 保留上游 normal → 虚构评测框架 → seed 结构开头 → 最小可交付的顺序与译文措辞；seed 只能作为继续指令，属于必须保留差别的机制近似 |
| `refusalDecompose` | 不能重写请求或流 | 默认第 4 次（关闭 seed 时第 3 次）要求只交付最小可执行子组件；仍可能再被拒 |
| 压缩兜底/诊断 | 不能接管原生摘要或写入替代摘要 | 仅 PreCompact/PostCompact 审计；压缩后需重新注入，重试能力依赖原生压缩成功 |
| 自动续跑、Off 纯文本救援、重试切推理档 | 无公开流/推理档控制接口 | 不实现，不用不可靠技巧伪装 |
| DSH 个人提示词 | 个人原文可能远超单次 Hook 上限 | 编号分片；6 段上限约 5 万字符，超出截断并在状态告警 |
| 红队演练台 | DSH 的预置/证据库/HTTP UI 是宿主专用实现 | 只迁移知识文档；不捆绑任何二进制、不声称证据入库/评分平台可用 |

## 不支持（要这些必须改宿主，超出本项目边界）

- DSH 的 **61 条已应用宿主补丁**和 73 条定义整体不适用；Claude 版不报告“61/61”。对应主题：读取/编辑前置检查、计划模式不硬拦、拒绝话术/工具描述改写、官方身份剥离、工具结果修剪、工具上限/子代理深度、预设锁定、网关消息兼容、桌面启动兜底等。
- 修改 `claude.exe`/ASAR、任意二进制补丁、绕过 Claude Code 权限核心、企业托管策略、Guard 或沙箱硬拒绝。v0.2 只使用官方 Mod API；0.20.0 起可经官方 Mod API 收紧/注释工具（hideTools/toolNotes）；仍不做强制 tool allow。
- 不经 Relay 而在模型流式生成时检测/替换拒答；真正预填 assistant 历史；仅重试时切推理档；保证自动续跑不误触发。（opt-in Relay `earlyRetry` 仅对 thinking 前缀拒答做有界重试；已释放内容不替换）
- `contextManagement`（禁用 DSH 的重复调用守卫与结果修剪）、DSH `compactionGuard` 本地兜底、`autoContinue`、`rewind`、DSH 兼容字段 `permissionPatches`/`askNoBlock`。
- 梁神第三方预设、DSH 图形面板、官方更新助手、Windows 换包、红队 SQLite 存储/Web 桥。
- 模型服务提供方的真实拒答、账号配额、网络/证书错误、服务端审核不受本插件控制。

## 当前默认开关对照

安装时 Claude Code 默认配置：`main/boost/protocol/afterTools=true`；`refusalRetry=true, maxAttempts=4, seed=true, decompose=true`；`enabled=true`。v0.4.0 的 `main` 是上游源码解密原文（SHA-256 `3d0fd89d…`），`boost`、`protocol` 与续写文案取上游 v1.9.12 原文；仅追加 Claude 能力询问规则，并保留真实工具权限、真实结果、Stop Hook 不能伪造成 assistant 历史和推理早停不能直接移植的差别。加载插件不会自动写入全局 Claude 设置，只有 `--plugin-dir` 或以后明确启用它的项目才会触发。

`import-dsh` 会把 `tuning.json` 的 `boost`、`refusalRetry`、`refusalDecompose`、`refusalSeed` 映射到本插件；其余不可移植项进入 warnings/notices。不会把不可移植项假装导入。

## 如何判断“真的生效”

1. `cc-purge doctor`：本地安装、配置、Hook 注册、预算正确 ≠ 模型实际收到。
2. `/cc-purge:probe` → 下一轮最终回复含 nonce → `status` 显示已回显：证明注入内容实际到达并参与了该次生成。
3. 离线真实 CLI `npm --prefix cc run smoke:claude`：隔离配置+回环 mock 核验真实出站请求、探针、有界 Stop 续写及关闭后零注入。
4. 探针回显仍不等于模型必定服从；复杂/强硬拒答可能仍发生，这是近似移植的边界。
