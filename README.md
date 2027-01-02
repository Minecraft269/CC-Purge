# CC-Purge

<!-- lang -->**简体中文** · [English](README.en.md) · [Русский](README.ru.md)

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
- `/mod-panel` 在宿主支持的交互界面打开原生 Pane 状态面板（只读），无头环境回退 `/mod-status` 文本。
- 可选工具规则：`mod.denyTools`（经 `tool.check` 追加 deny）、`mod.hideTools`（经 `tool.offer` 从模型工具列表隐藏并拒绝调用）、`mod.toolNotes`（经 `tool.describe` 在匹配工具描述末尾追加说明）；只能收紧可见性或补充说明，不授予权限，也不覆盖托管/企业拒绝。
- 组织 Guard 可禁止用户 Mod 改系统提示词。0.17.0 起可选 `mod.nativeFallback=true`（须 `nativePrompt=true` 且 `filters.models` 为空）：先用 hooks 注入并写入本会话 marker；仅当 Mod 实际观察到 `prompt.compose` 时刷新 5 分钟 readiness 心跳，后续会话才切到 native。Guard 阻止 hook 时心跳过期，下一会话自动回到 hooks；过期时即使 Mod 恢复也不会重复注入。模型过滤存在时自动回退禁用，仍可手动设 `nativePrompt=false`。Mod 以用户权限运行，只应加载可信代码。
- Mod 文件位于无 Node/DOM 的沙箱，只用 `$.fs`、`$.store`、`$.command.register`、`$.ui.status` 与静态纯 ESM 数据；默认提示词常量由 `npm run prompts:sync` 从 `cc/prompts/*.md` 生成。
- 各版本详细变更见 [docs/RELEASE-NOTES.zh-CN.md](docs/RELEASE-NOTES.zh-CN.md)。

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
npm run check:docs
npm run smoke:claude
npm run skills:sync
npm run prompts:sync
npm run upstream:status
```

- `tests/unit.test.mjs`：配置、提示词分片、过滤、拒答分类、探针、备份/恢复、DSH 导入。
- `scripts/check-docs.mjs`（`npm run check:docs`）：校验 README / README.zh-CN / README.en / README.ru / VERIFICATION 的版本行、发布记录的版本条目与严格降序、以及译文的章节同步指纹（`<!-- zh-sync: zh16 local16 -->`；改完中文对应章节后同步修改译文并运行 `node cc/scripts/check-docs.mjs --record-translations` 记录），防止版本记录再次混入 README、乱序或译文过期；`npm test` 会自动运行它。
- `tests/hooks.test.mjs`：Real-shaped Hook stdin/stdout 合约、分层注入、有界重试、状态重置、失败开放。
- `tests/cli.test.mjs`：CLI 端到端。
- `scripts/integration-smoke.mjs`：调用本机真实 `claude.exe --plugin-dir`，但 `CLAUDE_CONFIG_DIR` 指向 `cc/.tmp` 新鲜目录、模型端点指向 `127.0.0.1` 回环 mock、不使用真实凭据/模型。检查真实出站请求含三层提示词和探针、回显落账、一次模拟拒答恰好触发一次续写、`off` 后无注入。
- `.claude-plugin/plugin.json` 已由 Claude Code `2.1.358` 的 `claude plugin validate --json` 接受：`success:true`，manifest 无错误/警告。非严格本地目录报告中的已知提醒：根 `CLAUDE.md` 是给开发 Agent 的项目说明而非插件上下文；上游根 `bin/` 可本地加载但不适合提交到 claude.ai 目录。两者不影响 `--plugin-dir` 本地使用。

## 目录

```text
README.md                     主文档（简体中文）
README.zh-CN.md               中文快速说明
README.en.md                  English README
README.ru.md                  Русский README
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
docs/RELEASE-NOTES.zh-CN.md   各版本变更记录（按版本号从新到旧）
docs/UPSTREAM-SYNC.zh-CN.md   上游更新策略
docs/VERIFICATION.zh-CN.md    本次实际验证记录
```

上游原有 DSH 代码和发行文件保留在仓库中供归属、对照与合并历史使用；Claude 插件清单只声明 `cc/` 下的组件。

## 上游、许可与安全

- Fork 来源：`kingcharleslzy-ai/dsh-purge`，MIT；Fork 起点 `v1.9.0`，当前同步基线 `master@908d878`（`v1.9.18` 之后 7 个文档提交）。行为清单基于实际安装的 `1.8.27`。
- 保留 `origin`（你的 Fork）和 `upstream`。上游更新策略见 [docs/UPSTREAM-SYNC.zh-CN.md](docs/UPSTREAM-SYNC.zh-CN.md)；自动同步只搬上游 Git 历史，不自动把 DSH 宿主改动移植到 Claude 层。
- `.github/workflows/sync-upstream.yml` 每 15 分钟轮询上游（`cron: "7,22,37,52 * * * *"`，避开整点以降低 GitHub schedule 延迟），上游有新提交（落后 **≥ 1 个提交**，`MIN_BEHIND: 1`）就自动同步（`workflow_dispatch` 手动触发立即同步）；已有打开的非冲突 `automation/upstream-sync` PR 时，后续同步并入同一分支/PR，否则新开分支/PR。始终保留 Fork 自己的 `README.md`、`README.zh-CN.md`、`README.en.md`、`README.ru.md` 与 `.github/workflows`，不接收上游对这些路径的改动。无冲突时以 workflow 内 `npm --prefix cc test` 结果为门槛，通过后按 `--match-head-commit` 自动合并（不再等待由 bot 创建的 PR 上被 GitHub 挂起待审批的 `CC-Purge checks`）；剩余冲突时创建指向 Fork `master` 的 Draft 冲突 PR 并停止自动合并，等待人工解决。
- `.github/workflows/cc-purge-ci.yml` 在针对 `master` 的 PR、`master` push、手动触发时运行 `npm --prefix cc test`：`plugin-tests`（ubuntu-latest）与 `plugin-tests-windows`（windows-latest，覆盖仅 Windows 可跑的 Startup 自启测试；根 `.gitattributes` 的 `* text=auto eol=lf` 让 Windows checkout 保持 LF）；继承自上游的 DSH 文档/发行/面板等 8 个工作流已在 Fork 的 Actions 设置中禁用，避免不适用的红叉污染信号（文件本身不删，上游仍可同步）。
- 归属与移植说明见 [NOTICE-CC-PURGE.md](NOTICE-CC-PURGE.md)。原 `LICENSE` 保留。
- **开发安全规则见 [CLAUDE.md](CLAUDE.md)：任何递归清理只能在经过验证的 `cc/.tmp/cc-purge-test-*` 内进行；禁止对变量拼出的用户目录执行删除。**
- 本插件只调整模型看到的上下文与最终回复后的续写行为，不更改 Claude Code 可执行文件、服务端策略、权限核心或其他插件。
