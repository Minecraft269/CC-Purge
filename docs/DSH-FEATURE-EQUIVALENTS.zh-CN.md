# DSH 专属功能与 CC-Purge 等价能力评估（截至 0.34.0）

上游 `dsh-purge` 的部分功能依赖 DSH 的宿主源码、桌面插件槽位、Web 服务或本地 SQLite。CC-Purge 运行在 Claude Code 的官方插件/Mod/Relay 边界内，不能也不会通过修改 Claude Code 安装目录或宿主源码来复刻这些能力。本文件逐项说明哪些已有等价、哪些只能部分等价、哪些暂不实现。

## 总览

| DSH 能力 | CC-Purge 现状 | 决策 |
|---|---|---|
| `main/boost/protocol` 提示词层注入 | 已等价：settings hooks 分片注入 + 可选 Mod `prompt.compose` native system prompt | 已实现 |
| 拒答重试/推理拒答规则 | Stop hook：有界重试 + 交付薄判断（delivered-copy 误判防护），不接触 reasoning；reasoning 拒答规则属 Relay `earlyRetry` 与 Mod `turn.step` 计数 | 已实现（归属拆分） |
| Compaction guard | 部分等价：`PreCompact`/`PostCompact` 审计，PostCompact 清空注入哈希；hooks 模式下次提示重载，单片提示词可直接重注，多片提示词仅提示用户 `/clear` 或新会话；native 模式每次请求重建 system prompt | 已实现为安全提示，不伪造中途完整替换 |
| 技能页面 | 插件自带技能只读展示；用户技能支持查看/新建/编辑/删除（`CLAUDE_CONFIG_DIR/skills`），编辑/删除前备份，符号链接只读；23 个 red-team 技能已迁移 | 0.30.0 完成用户技能管理；插件自带技能不改写，不实现在线安装第三方技能包 |
| Presets / 模型预设包含排除 | DSH 宿主模型与 preset 菜单机制，Claude Code 没有等价宿主 API；CC-Purge 仅提供配置与备份/恢复 | 不移植宿主 presets，使用配置备份/恢复 |
| Rewind / 会话回退 | Claude Code 自身提供 `/rewind` 等会话能力，插件不应重复实现 | 使用宿主能力，不新增后端 |
| Red-team 演练台 / Web + SQLite 后端 | 仅迁移了技能文档；未移植 Web/SQLite 服务、二进制工具包或演练台 | 不移植；避免在插件内引入第二套服务/数据库 |
| 宿主源码补丁 / shim / 安装器 | Claude Code 不允许用户插件修改宿主安装目录 | 明确不支持 |
| 身份分离 / minimal 人设清洗 / LiangShen 预置补丁 | 属于 DSH 二进制/提示词源码补丁，和 Claude Code 提示词来源及许可不同 | 不移植 |
| 社区更新 / 版本自检 / 维护面板 | CC-Purge 已有 `doctor`、`backup`、Relay doctor、Dashboard 自检与管理员维护；插件安装/更新走 Claude Code 官方 CLI 与 GitHub Fork PR | 以 CC-Purge 自有维护链路替代社区更新器 |
| 独立的本地浏览器界面 | 已实现自定义现代 Dashboard（非照搬原版），带角色权限、审计、配置/规则/备份/Relay 管理 | 已实现 |
| 界面本地化（i18n） | 上游仅在 DSH 面板 UI 内有 zh/en 字典（`locale.js`）；CC-Purge 自建更通用的翻译键内核：CLI、`relay` 子命令、DSH 导入报告与 Dashboard 全部走语义键（`help.*` / `status.*` / `relay.*` / `dash.*` 等），`cc/locales/*.json` 动态发现语言（不写死数量），`--lang` / `CC_PURGE_LANG` / 配置 `locale` / `?lang=` / `Accept-Language` 选语言 | 已等价并扩展 |

> 0.31.0 补充：Relay 现支持可配置请求变换（`system` 的 prepend/append/replaceSections、`tools` 的 remove/descriptionNotes、`when.models/paths` 条件）。这意味着 DSH 补丁里“纯提示词/模型可见工具描述”的一部分能力可以在请求层做等价实现，不需要修改宿主安装目录；但工具权限、审批、sandbox 执行、读取/深度上限、UI、rewind、安装器等客户端行为仍不能通过 Relay 复刻。

## Compaction guard 的具体边界

- `PreCompact` / `PostCompact` 会写入审计，并在 PostCompact 清空会话的 `injectedHash`。
- hooks 模式下，下一次 `UserPromptSubmit` 若检测到提示词包变化或从未注入，会在能单块容纳时重新注入；超过单块/多片段容量时不会把不完整或错误的片段拼进当前轮，而是输出 `cc_purge_notice`，提示启动新会话或 `/clear`，以防上下文损坏。
- native Mod 模式下，每次 `prompt.compose` 都会重新构建启用层，因此 compaction 后无需依赖旧会话状态。
- 因此它是“安全重载/明确提示”的等价，不是 DSH 那种可修改宿主上下文的完整恢复机制。

## 技能清单

`cc-purge skills [--json]` 读取 `.claude-plugin/plugin.json` 的 `skills` 声明和对应 `SKILL.md` 的 frontmatter，只输出：

- `name`
- `description`
- `path`
- `bytes`

Dashboard 插件卡片展示插件自带技能的只读元数据；管理员区则对**用户技能**提供完整查看/新建/编辑/删除，插件自带技能仍只读。用户技能操作需要 `writeSkills` 权限（admin/operator），viewer 只读；符号链接技能只读，编辑与删除前会备份到 CC-Purge 状态目录。CLI `cc-purge skills` 仍只读列出插件声明的技能元数据，不输出正文。

## 暂不实现的原因

1. **宿主边界**：Claude Code 没有 DSH 的补丁应用表、slots/locale、model preset 或宿主导航 API；在插件中修改宿主源码会越过沙箱边界。
2. **架构差异**：red-team Web/SQLite、rewind 后端、LiangShen 等需要独立服务/数据库或宿主内部状态；移植会引入第二套安全面，不等同于“界面移植”。
3. **许可与来源**：DSH 专属提示词补丁/第三方包和 Claude Code 提示词链路不同，不能直接搬用；现有 attributions 保持在 `NOTICE.md` 与 `NOTICE-CC-PURGE.md`。
4. **安全默认**：不为了让页面看起来完整而添加空壳标签页或未经验证的宿主修改。

## 后续可选方向

- 若 Claude Code 未来提供稳定的技能管理/上下文恢复 API，再重新评估原 DSH 功能。
- 可以继续完善 CC-Purge 自有的配置、Relay、备份、Dashboard 与权限能力。
- 任何新等价后端都必须经过 Fork PR、隔离测试和真机验证，并保留上游 MIT 归属声明。
