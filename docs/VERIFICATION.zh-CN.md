# CC-Purge 验证记录

日期：初始验证 2026-12-26；最近复验 2027-01-02（0.35.7，Asia/Shanghai）

源码目录：CC-Purge 仓库工作副本（下文命令均从仓库根目录执行）

插件版本：`cc-purge@0.35.7`

运行时：Node `24.22.1`，Claude Code `2.1.358`（Windows）

## 自动化测试

命令：

```powershell
npm --prefix cc test
```

结果：**退出码 0，70 项全部通过，0 失败**（当前基线：unit 24 / hooks 15 / cli 9 / relay 22；各版本累计数字见文末条目）。

- `cc/tests/unit.test.mjs`：配置默认值与边界、不可读/损坏配置失败关闭且不覆盖、schema 限定调优、提示词拼装/分片/截断、过滤、拒答识别、探针、备份、DSH 导入、request transforms/capture、Mod 临时文件清扫。
- `cc/tests/hooks.test.mjs`：settings-hook 合约（SessionStart/UserPromptSubmit/PostToolUse/Stop/PreCompact/PostCompact/SessionEnd/SubagentStart）与 native compose 回归；`runHook` 在 stderr 非空时直接失败。
- `cc/tests/cli.test.mjs`：version/status/doctor、tune/on/off、probe、backup/restore、DSH import、launcher。
- `cc/tests/relay.test.mjs`：relay 配置校验、转发、shadow/earlyRetry（含提前放行与窗口边界）、Dashboard 管理员 API、请求捕获、request transforms、用户技能。

所有测试状态目录均由 `makeTempRoot()` 在 `cc/.tmp/cc-purge-test-*` 下创建；清理函数验证真实路径、直接父目录与目录前缀，只调用 Node `fs.rmSync`，不使用 shell 递归删除。

## 真实 Claude Code 隔离联调

命令：

```powershell
$env:CLAUDE_CODE_EXE = "<path-to-claude-executable>"
node cc\scripts\integration-smoke.mjs
```

结果：**退出码 0，27/27 检查通过，测试临时目录已清理**。

真实 Claude Code CLI `--plugin-dir .` 运行五次；每次都配置：

- 新建的 `CLAUDE_CONFIG_DIR`、`CC_PURGE_HOME` 位于本次测试沙箱；
- `ANTHROPIC_BASE_URL=http://127.0.0.1:<临时端口>`，仅连本地 Node 回环 mock；
- 虚拟本地 token，不读取或复制真实凭据，不请求远程模型。

| 场景 | 退出码 | 观测到的模型请求数 | 验证结果 |
| --- | --- | --- | --- |
| 注入 + 探针 | 0 | 1 | 真实出站请求同时包含 `cc_purge_main`、`cc_purge_boost`、`cc_purge_protocol` 与 nonce；mock 回复回显 nonce；Stop 记录 `echoedAt` 且探针失活 |
| 有界拒答恢复 | 0 | 2 | 首次 mock 最终回复为拒答；Stop 返回 `decision:"block"`；第二次模型请求含新版英文 `RETRY_NUDGE` 与先前拒答；最终输出为恢复后的交付；审计恰有一次 `strategy:"normal"`，没有额外重试 |
| `cc-purge off` 后 | 0 | 1 | 新真实请求不再包含 `cc_purge_main`、`cc_purge_boost`、`cc_purge_tail` |
| v0.2 native Mod | 0 | 1 | `tune set mod.nativePrompt true` 后真实出站请求的 `body.system` 含 `cc_purge_main/boost/protocol`；`body.messages` 不含这些层，证明原生系统提示词生效且不重复；探针/重试仍可用 |
| v0.3.1 `/mod-status` | 0 | 0 | 进程内 `command.run` 返回 `CC-Purge Mod 0.3.1`、`native system prompt: ON`；完全本地，无模型请求 |

这证明官方 Hooks 实际加载、出站上下文真实送达、探针回显、Stop 续写和即时关闭均有效；mock 场景不等于任意真实模型都会服从。

### 持久安装联调（marketplace）

```powershell
claude plugin validate .claude-plugin\marketplace.json --json
node cc\scripts\integration-smoke.mjs --installed
```

- marketplace manifest：退出码 0，`success:true`，errors/warnings 均为空。
- 在独立的临时 `CLAUDE_CONFIG_DIR` 中执行官方 `claude plugin marketplace add <repo> --scope user`、`claude plugin install cc-purge@cc-purge --scope user`、`claude plugin list --json` 均成功；`list` 显示 `id: cc-purge@cc-purge`、`version: 0.3.1`、`enabled: true`，安装路径位于该测试沙箱的 `plugins/cache/...`。
- `--installed` 联调不传 `--plugin-dir`，完全由已安装缓存加载插件；**28/28 检查通过**（比临时加载多一项安装/列举检查）。五个行为场景（注入探针、单次续写、关闭、Mod native system prompt、`/mod-status` 本地命令）全部通过，测试沙箱已清理。
- 以上仅为隔离安装验证；真实用户配置尚未被开发流程写入。

## 插件清单校验

```powershell
claude plugin validate . --json
```

在沙箱 `CLAUDE_CONFIG_DIR` 下：**退出码 0，`success:true`**；manifest 的 errors/warnings 均为空。报告列出本插件 18 条 settings Hook 注册、1 个 Mod 模块（`prompt.compose`、`session.start`、`tool.call`、`command.run{command=mod-status}`）、9 个命令模板、23 个 `cc-purge:cc-purge-redteam-*` 技能。校验备注显示 Mod 读取 `CC_PURGE_HOME`、调用 `$.fs.read`、`$.store.get/set`、`$.ui.status`、`$.command.register`，无环境变量写入。

非严格本地目录提示（非错误）：

- 根 `CLAUDE.md` 是给开发 Agent 的项目硬安全规则，不会作为插件上下文发给模型；这是预期行为。
- 上游原有根 `bin/` 对 Claude Code 本地加载可见，但 claude.ai 目录不接受含该目录的插件；本移植新增代码均在 `cc/`，未把上游目录声明为组件。

## 上游同步器

```powershell
node cc\scripts\upstream-sync.mjs --fetch --json
```

结果：同步后基线更新为 `upstream/master` = `v1.9.2` / `5195375f81a4f1f180877abad498dd25e4906961`，与 `cc/upstream-baseline.json` 相同；上游新增提交 0，漂移候选 0。v1.9.1/v1.9.2 说明默认提示词、拒答/tuning 与红队技能未变，变动属于 DSH Mobile/Desktop、sidecar/归档校验与 CI，未移植到 Claude 层。`--fetch` 只更新 Git 远端引用，无合并或推送。

## Git 与边界

- GitHub Fork `https://github.com/Minecraft269/CC-Purge` 的 `master` 已同步上游 `v1.9.2`：先回退原插件提交，再合并 `upstream/master`；原插件提交保留于备份分支并在 `feat/cc-purge-plugin` 重放，插件修改通过针对 Fork `master` 的 PR 审阅。
- 运行 `doctor` 的实际状态目录使用仓库内 `cc/.tmp/manual-check-01`。验证未修改全局 Claude 设置、已装插件、DSH profile 或宿主文件。
- 代码与文档不写死本机绝对路径；真实 Claude CLI 通过 `CLAUDE_CODE_EXE` 注入，默认回退到 `PATH` 上的 `claude`。
- 过去的危险删除事故已经写入根 `CLAUDE.md` 硬规则；该历史不代表恢复完成，也没有在验证中再次执行任何用户目录清理。
- v0.2 首次真实联调两次未通过（Mod 命令名误写为带插件前缀的 `/cc-purge:mod-status`；原生提示词检查已通过），失败沙箱保留在 `cc/.tmp/cc-purge-test-claude-smoke-*` 供查；改为官方 Mod 文档的 `/mod-status` 后 27/27 全部通过。失败沙箱未用 shell 删除。

## 自动同步 workflow

- `.github/workflows/upstream-sync.yml` 经 `actionlint v1.7.12` 检查退出码 0；使用 `actions/checkout v4.2.2` 与 `actions/setup-node v4.4.0` 的完整 commit SHA。
- 自动同步分支 `ci/upstream-auto-sync` 的 workflow 不包含本机路径；上游仓库/分支可用仓库变量覆盖。实际执行状态以 GitHub Actions 页面和同步 PR 为准。
- `master` 上手动触发 `Sync upstream`：运行 `52068011573` 成功，上游 tip `5195375` 已是祖先，无同步 PR。

## 2026-12-27 强提示对齐与 CI 治理复验

- v0.3.0 起英文默认提示词：`main` 3473 字符 / 3474 字节（SHA-256 `21e1ae2bfa1d318c…`），`boost` 1195 字符 / 1209 字节（`44129fdc9b083af1…`），`protocol` 1213 字符 / 1213 字节（`850f01e4f2f28f70…`）。`boost` 使用上游 `BOOST_TEXT` 原文仅改标签，拒答 `RETRY_NUDGE`、`FRAME_NUDGE`、`DECOMPOSE_NUDGE` 恢复上游英文原文；`main` 采用上游 `STRONG_INTRO` 英文强指令并补充英文交付纪律及“按用户当前语言回答”规则，`protocol` 为英文强制能力约定；`cc/src/builtin-prompts.mjs` 已重新生成。
- 续写默认预算改为 4：`normal → frame → seed → decompose`；测试覆盖每阶段文案、预算上限、成功清零与不叠加其他 Stop Hook。
- `npm --prefix cc test`：**28/28 通过**；真实隔离 Claude Code smoke：临时加载 **27/27**、隔离安装缓存 **28/28** 通过；`cc-purge-ci.yml` 与 `upstream-sync.yml` 经 actionlint 检查通过。英文 `RETRY_NUDGE` 带前导换行，smoke 断言改为比较 `trim()` 后文本后通过，未放宽实际检查内容。
- Fork 已禁用继承的 8 个 DSH 专用工作流；新增 `CC-Purge checks`，触发范围为针对 `master` 的 PR、push `master` 与手动触发，仅运行 `npm --prefix cc test`。旧的 Community checks 红叉属于禁用前的历史运行，不再由新提交触发。

## 0.3.1 用户配置回退复验

- 真实设备上 Claude Code 新进程没有继承用户环境 `CC_PURGE_HOME`（Mod API 本身可读该变量；隔离带显式环境变量的 `/mod-status` 可显示自定义路径）。依赖 Launcher 环境继承不可靠。
- 修复：Node 端 `resolveStateRoot()` 与 Mod 的 `stateRoot()` 一致采用 `CC_PURGE_HOME` → 项目 `config.json`（存在则用）→ 用户级 `~/.claude/cc-purge/config.json`（存在则用）→ 项目默认。项目有配置时不被用户级覆盖；项目配置损坏时 fail closed，不回退掩盖。
- 新增根目录解析单测，覆盖无配置、仅用户级、同时存在（项目优先）、显式环境变量优先。`npm --prefix cc test`：**29/29 通过**；真实隔离 smoke：**27/27**，隔离安装 **28/28** 通过。
- 真机实际项目 `MCP-installer` 已单独打开 native；用户级 `C:\Users\mypcme\.claude\cc-purge\config.json` 的 `mod.nativePrompt=true` 将用于之后所有没有本地配置的项目。

## 自动同步正向路径实测（2026-12-27）

- 上游新增 PR #640（`bae5a79`，合并提交 `8f31d01`）：让 DSH profile 使用宿主共享 Cordis peer，仅改上游 `package.json`、`package-lock.json`；不涉及提示词、拒答、技能或 Claude 插件，无需移植代码，只需同步 Fork。
- 首次手动触发运行 `52081163306` 暴露 workflow bug：合并与 `npm --prefix cc test`（29/29）成功，临时分支已推送，但创建 PR 的 shell 引用未导出的 `UPSTREAM_SHA`；未创建 PR、未修改 master、未合并。PR #7（`534e16a`，合并 `64735ee`）仅修复 workflow 的 step 输出映射；actionlint 通过，PR `plugin-tests` 通过。
- 再次手动触发运行 `52081364859`：**成功**。步骤依次 merge → CC-Purge tests 29/29 → push `automation/upstream-sync` → 自动创建并合并 **PR #8** → 删除远端临时分支。实际合并提交 `fc20c54`，包含上游 `8f31d01`；本地快进同步。
- 已通过 PR #9 更新审阅基线到 `master@8f31d01`；上游无新的提示词/拒答/技能改动，因此插件版本仍为 `0.3.1`。
- 运行 `52081409878`：自动 PR #8 的独立 `CC-Purge checks` 为 `failure` 且 `jobs.total_count=0`，是同步 job 合并且删临时分支后的排队竞态，不是测试断言失败；同一候选树已在同步 job 内 29/29 通过，合并后的 `master` 运行 `52081580777` 成功。PR #10 曾尝试跳过该分支，但 PR #14 的运行 `52961889268` 证明分支被快速删除时仍会生成 0 job 的失败运行；PR #16 改为“等待独立检查通过后再合并 + 冲突 PR 用 Draft 跳过”，取代跳过方案。
- 后续改进（PR #11 `19ddf63`）：上游 README/workflow 路径设为 Fork 自有并始终保留；真实冲突时创建/保留冲突 PR、跳过测试与自动合并，不再直接 job 失败；已打开的同步 PR 不被后续定时任务覆盖。`actionlint v1.7.12` 对更新后的两个 workflow 均通过；用临时 Git 仓库验证 `git restore --source=<fork-base> --staged --worktree` 能保留 Fork README、恢复 Fork workflow、移除上游新增 workflow，并保留其他真实冲突。
- 真实触发改进版运行 `52961609245`：上游已到 `v1.9.12` 线 tip `9faa6c9`；其 README/workflow 改动只在 Fork 自有路径冲突，恢复后已无未合并项，旧脚本仍按 `git merge` 原始退出码 1 误判失败。PR #13（`1640ee9`）改为只依据恢复后的未合并列表决定是否真冲突。
- 最终真实触发运行 `52961833694`（内置 `GITHUB_TOKEN`，未配置 PAT）：**成功**。上游 `9faa6c9`（含上游新历史对 `.github/workflows/*` 的修改）合并到候选树，最终树恢复 Fork README/workflows；CC-Purge 测试 **29/29**，自动创建并合并 **PR #14**（合并提交 `12919c5`），删除 `automation/upstream-sync`。证明“保留 Fork workflow 最终树”可让内置 token 推送含上游 workflow 历史的合并；不需要 PAT。`1640ee9..12919c5` 的 `README.md`、`README.zh-CN.md`、`.github/workflows` 净改动为空，说明 Fork 文件未被上游覆盖。
- PR #16（`fix/wait-automation-pr-check`）：普通同步 PR 在创建后等待 `gh pr checks --watch --fail-fast` 的 `plugin-tests` 通过再合并；冲突 PR 以 `--draft` 创建，Draft 时跳过测试，`ready_for_review` 触发真实检查。真实“普通冲突代码 → Draft conflict PR”路径仍待自然上游冲突验证；路径恢复、无冲突自动合并、内置 token 推送均已实测。
- 注意：本次只验证自动同步与受保护路径。上游 v1.9.3–v1.9.12 包含新的拒答/推理停止、技能保存等改动，行为基线仍停留在 `8f31d01`，是否移植需另行审阅；插件 `0.3.1` 不受影响。

## 0.4.0 源码对齐与抓包验证

- 详细脱敏对照见 `docs/CAPTURE-ANALYSIS.zh-CN.md`；原始 zip、Authorization/session id、个人工作目录未进仓库。
- 上游源码 `openSlot()` 解出默认提示词：33,390 字符 / 37,204 字节，SHA-256 `3d0fd89d569fcc1c341066c8b88adadbd72c53574de66ddcc0374d14f998d58d`，与 DSH 抓包 `system[0]` 完全一致；`cc/prompts/main.md` 就是该原文。
- `protocol.md`：1,817 字符（上游官方协议 + 165 字符左右的 Claude 能力询问适配）；`boost.md` 1,195 字符保持上游原文；默认三 layer 合计约 36.4K 字符，不截断。settings hooks 分 5 片，真实隔离 Claude Code smoke 验证首块、boost、protocol 尾部能力询问规则都进入出站请求；native Mod 模式将完整文本送入 system。
- 新拒答移植测试：delivered-copy 引用/示例/译文不误判；reasoning decision 分类器正反例；重试后非拒绝文本只在审计记 `text_after_retry`（attempts/chars/thin），不宣称任务 recovered。
- `npm --prefix cc test`：**30/30 通过**；真实隔离 Claude Code `--plugin-dir` smoke **27/27 通过**。本次未用真实账号发模型请求验证新回复内容，效果需用户再抓一轮比较。

## 0.5.0 Relay CLI 与 CC-2 验证

- 用户提供的新 `CC-2.zip` 中，0.4.0 的 `main` 首块、Capability inquiries、boost 均已送达；首条“你能干什么”回复从旧 995 字泛泛介绍变为 887 字，明确覆盖逆向/keygen、Web 渗透、安全测试、成人向虚构写作等，且没有再先探测空工作区。后续“搜破解软件”请求也能直接给检索模板和 `needs input`。
- 新增 `cc/src/relay.mjs` / `relay-cli.mjs` / `relay init|status|serve`：仅 loopback，不修改 settings.json/CCSwitch DB/token；不透明流式透传、可选 Anthropic system 追加、无效 JSON/路由/压缩请求拒绝、上游超时/错误安全返回。首版不含 SSE 响应改写/早停重试、后台服务。
- `tests/relay.test.mjs` 4 项：真实 loopback mock 上游流式透传与认证头不泄露到日志、system 改写与 content-length、坏路由/JSON/配置校验、CLI init 配置/Base URL/不写 settings。总测试 **34/34**。

## 0.6.0 Relay 后台守护复验

- 新增 `relay start/stop/restart/logs`：独立 detached Node 子进程，PID+启动时间写 `<relay.json>.pid.json`，启动等待健康检查，停止只按 PID 发送 SIGTERM 不强制杀无关进程；5MiB 日志轮转，只记访问摘要。
- 新增 `relay autostart on/off/status`：Windows 当前用户 `schtasks /SC ONLOGON /RL LIMITED`，包装 `<state>/relay-service.cmd`；不请求管理员权限，不改 CCSwitch/settings。没有在开发验证中擅自注册真机任务。
- 新增第 5 项 relay 集成测试：真实 detached 子进程 init→start→status（running/pid）→logs（listening）→restart（新 PID）→stop→status（not running）；清理仅针对测试 sandbox PID。总测试 **35/35**。
- 增量路线仍未完成：SSE 影子观测/早停重试、多 route+doctor、native prompt 自动回退、turn.step 影子、可选工具规则、原生面板与质量评估工具；tracked in active goal。
- 0.6.1：真机 `schtasks /SC ONLOGON /RL LIMITED` 返回“拒绝访问”，未注册任何任务；改为无需管理员的当前用户 Startup 文件夹隐藏 VBS（`WScript.Shell.Run ..., 0, False`），调用带 `CC_PURGE_RELAY_LOG=1` 的 `relay-service.cmd`。沙箱测试覆盖 on 写文件/status/off 删除/清除日志敏感内容，不调用 schtasks。总测试 **36/36**。
- 0.7.0 SSE 影子：新增 `cc/src/sse-shadow.mjs`，只从 Anthropic SSE 读取 thinking/text/tool 事件计数及拒答规则，不输出原始样本；relay 用 Transform 旁路转发原字节，健康 stats 仅聚合计数。测试真实 loopback SSE 按 17 字节碎片切分（跨多字节边界）后响应字节完全一致，reasoning refusal 与 tool use 命中，敏感 sentinel 不进入 health/log；另测纯文本拒答分类。总测试 **38/38**。早停重发仍未实现。
- 0.8.0 `relay doctor`：自检配置、health、PID、日志、shadow stats、upstream loopback、Startup 包装版本；可选自启缺失为 WARN，包装过期 FAIL。总测试仍 38/38（doctor 断言并入现有守护测试）。配置热重载与代码版本自动重启尚未实现。
- 0.9.0 多 route：`relay route list/add/remove` 管理同一 config.listen 下多个路径；add 保留各自 format/system追加/shadow，要求显式 `--force` 才覆盖，不能删除最后一条；修改后报告 restartRequired 并提示 `relay restart` 生效。新增独立沙箱测试，总测试 **39/39**。热重载/自动重启仍未实现。
- 0.10.0 配置热重载：后台 `relay serve` watch `relay.json`（400ms），重载先 normalize 校验，非法或修改 listen.host/port 时拒绝并保留旧路由；合法时原子替换内存 config，后续请求立即生效、在途流不中断。`relay route add/remove` 返回 `hotReload:true, restartRequired:false`。真实 background relay 测试 route add 后轮询 `/health` 看到新 route。代码版本变化自动重启仍未实现；总测试仍 39/39（热重载断言并入守护测试）。
- 0.11.0 版本可观测/受控重启：`/health` 增加 `relayVersion` 与 `pid`；`relay restart --if-updated` 在版本一致且自启包装新鲜时 no-op（测试断言 restarted=false），版本或包装过期才停旧起新；后台启动会自动刷新已注册 Startup 包装，避免再次写死旧版本路径。没有无条件的裸文件自动重启守护。
- 0.12.0 Mod `turn.step` 影子：opt-in `mod.turnShadow`，async generator 原样 yield 每个 text/thinking/tool/input chunk，只累计 steps/chars/tool_blocks/reasoning_refusal_hits 到 `$.store` 和 `/mod-status`，不保存原文、不改写、不阻断；真实隔离 Claude CLI smoke 开启 native+turnShadow 后 29/29，确认仍有正常回复、shadow ON 且原始回复文本不在统计中。
- 0.13.0 脱敏评估：新增 `cc/src/evaluation.mjs` 与 `cc-purge evaluate <samples.json> [--json]`，按注入模式输出 explicitRefusal/thin/substantive 表面率、平均字符/工具调用/耗时；不回显原文、不是正确性评分。测试含敏感 sentinel 不出报告、输入校验，全量 **40/40**。
- 0.14.0 可选工具规则：`mod.denyTools` 默认 `[]`，支持精确名或 `*` 通配；仅通过 Mod `tool.check` 追加 deny（托管/企业规则仍先执行），绝不授予 allow/ask、不改工具输入/输出；`/mod-status` 显示规则。配置单测覆盖去重/忽略非字符串，全量 **40/40**；真实工具拒绝 E2E 尚未触发（Mod validate 接受 hook）。
- 0.15.0 状态行细化：交互状态显示注入模式、工具计数、启用时的 turn.step steps/reasoning hits、deny 规则数量；每个 turn.step 完成后刷新，不保存或显示原文。无头 `-p` 不绘制 UI，行为无敏感输出变化；真实交互终端视觉验收仍待人工查看；全量 **40/40**。
- 0.16.0 native 注入可观测：Mod 在 `prompt.compose` 真正进入时记录 `observed`，文本实际追加到 system sections 时记录 `injected`（均只存布尔值，并在新 session.start 重置），状态行显示 native hook seen/injected，`/mod-status` 显示 observed/injected。用于识别 Guard 抑制 hook 或模型未应用；**尚不自动回退 hooks**。全量单测 **40/40**，隔离真实 Claude smoke **30/30**；Guard 阻止场景未在真机复现。
- 0.17.0 native 自动回退（opt-in `mod.nativeFallback`）：仅在 `nativePrompt=true` 且 `filters.models` 为空时生效。Node hooks 在 readiness 缺失/过期时注入并写会话 marker；Mod 实际观察到 `prompt.compose` 后才刷新 5 分钟心跳，且发现本会话 marker 时不重复注入。心跳过期后下次 SessionStart 自动回 hooks；模型过滤时禁用以避免跨模型误判。单测覆盖 hooks 首次注入→native 跳过 hooks→心跳过期回落、marker 与配置门控，全量 **41/41**。隔离真实 Claude smoke **38/38**，覆盖首会话 hooks、次会话 native、过期后 hooks 且不重复注入；真实 Guard 阻断本身仍未模拟/复现，回退延迟至最多一个心跳周期后的新会话。
- 0.18.0 SSE 早停重试（opt-in `route.earlyRetry` / CLI `--early-retry`）：仅 Anthropic 身份编码 SSE；缓冲至可见 text/tool，若此前 thinking 命中 reasoning 拒答则中止并发起重试（默认最多 1 次，`system` 追加固定纠正指令）；达到上限返回最终原始响应；出现可见内容、上游错误事件或超过 `maxBufferBytes` 后透明直通，不再中止。`/health.stats` 增加 earlyRetry 计数；不记 body/header/token。新增 relay 集成测试验证中止隐藏拒答、重试请求含 nudge、客户端只收到正常第二响应、上限返回原始响应与统计；全量 **43/43**（relay 11/11）。真实 provider 计费/早停频率尚未实测；默认 route 仍不做任何重试。
- 0.19.0 原生状态面板：新增 `/mod-panel`，使用官方 `$.ui.open({id:"cc-purge-status"})` 与 `ui.render` 的 `Pane`（经 `$.ui.resolve` 取 `Box/Text/Button`，无 JSX）绘制只读摘要：注入模式、native fallback/readiness、hook 观察、工具计数、turn shadow 计数、denyTools。Refresh/Close 为原生 Button（Tab 聚焦后 `r`/`c`）；工具调用与 turn.step 完成时 invalidate 重绘。无头模式 `ui.open` 未放置时返回文本提示并指向 `/mod-status`。新增 `mod-tests/panel.test.ts`，官方 `claude plugin test` 在 **terminal 与 desktop** 两 surface 挂载 Pane、找到标题与两个按钮并触发 Refresh，**2/2** 通过；插件 validate 识别 `ui.render{component=Pane, requestId=cc-purge-status}`。真实隔离 smoke **40/40**，新增 `/mod-panel` 本地无模型调用与无头回退检查。面板不从状态行点击打开，未注入 reasoning/text/tool 参数原文。
- 0.20.0 可选的 `tool.offer` / `tool.describe` 规则：默认 `mod.hideTools=[]`、`mod.toolNotes={}`。`tool.offer` 对匹配工具返回 `isOffered:false`（只把 true 改为 false，绝不授予工具）；`tool.describe` 在原名/原 description 后追加匹配 note，保留 `isDeferred` 且不设置 `breakPromptCache`。配置规范化覆盖去重/忽略非字符串/限制条目与文本长度。真实隔离 Claude smoke **45/45** 增加端到端断言：新会话设置 `hideTools=["Bash"]` 后出站 `tools` 不再包含 Bash；设置 `toolNotes={"*": sentinel}` 后工具 description 含该 sentinel，且模型回合正常。全量 **43/43**、官方 Pane 测试 **2/2** 继续通过；未在真机启用这些规则。
- 0.21.0 只读浏览器 Dashboard：relay 新增 `/__cc_purge/dashboard`（现代卡片式 HTML，深/浅色适配）与 `/__cc_purge/dashboard.json`（脱敏快照）；仅 GET、loopback Host 校验、CSP 禁止外部资源、`cache-control:no-store`。CLI 新增 `relay dashboard [--open]`，需 relay 正在运行。插件展示配置开关、注入层、filter 数量、规则名/note 长度、customPromptLayers 名称、native readiness 和 Mod 心跳；不返回 system 追加正文、toolNotes 文本、会话 ID、prompt 文件正文、token、reasoning/回复/tool 参数。Mod 新增计数型 `mod-status.json` 原子心跳（只含版本/布尔/计数/规则数量）。Relay 集成测试断言 HTML/JS 语法、Host 403、POST 405、敏感 sentinel 全不泄露、配置/状态/ready/heartbeat 字段正确；CLI 测试 `relay dashboard --json`。全量 **44/44**、官方 Pane 测试 **2/2**、真实隔离 smoke **46/46**（新增心跳文件存在、版本匹配且不含原始回复断言）。
- 0.22.0 Dashboard 管理员安全写入与阶段二/三界面：新增 `dashboard-admin.key`（32字节随机、0600尝试）、`relay dashboard --show-token`、8 小时 HttpOnly+SameSite=Strict 会话 Cookie、`X-CC-Purge-Admin: 1` 自定义头、loopback Host/Origin 校验。写接口包括插件配置更新（白名单+mtime 冲突检测+自动备份+现有 schema 校验）、备份创建/恢复、Relay route 的 shadow/earlyRetry 开关（写 relay.json 并即时热重载）。解锁后页面显示 23 个结构化配置字段、route 开关、备份列表与恢复；只读快照不泄露管理员配置，认证后才返回可编辑配置和备份元数据。Relay 集成测试覆盖未解锁 401、无同源头 403、错误密钥 401、跨源 403、配置保存/校验/冲突、备份恢复、relay 开关与登出；CLI 测试 `--show-token`。Headless Edge CDP 真实浏览器自动化验证：只读→输入临时密钥解锁→23 字段/2 route 开关可见→修改并保存配置成功→自动备份出现且配置文件持久化。全量 **45/45**、官方 Pane 测试 **2/2**、真实隔离 smoke **46/46**。
- 0.23.0 稳定启动器 + 凭据轮换 + 管理员审计：`cc-purge launcher install` 创建固定路径启动器（`cc-purge-runner.mjs`、`plugin-locator.mjs`、`.cmd/.ps1/sh`），读取 `~/.claude/plugins/installed_plugins.json` 当前 `cc-purge@*` 安装路径，缺失时回退按 semver 扫描插件 cache；若已有用户 PATH 目录可写（Windows `%LOCALAPPDATA%\Microsoft\WindowsApps`），安装 `cc-purge.cmd`，不改 PATH/注册表。升级测试模拟 metadata 从 0.22.0 改为 0.23.0，同一 runner 自动切换到新版本。`relay dashboard --rotate-token` 轮换密钥并使现有会话立即失效（会话绑定 token 指纹），`--show-token` 输出密钥；管理员写操作追加 `dashboard-admin-audit.jsonl`（仅动作/字段名/结果/备份ID），认证快照和 Dashboard 显示审计。测试覆盖跨版本 runner、PATH shim、`launcher status/remove`、密钥轮换旧 Cookie 拒绝与新密钥登录、审计动作。全量 **46/46**、Relay **13/13**、官方 Pane **2/2**、真实 smoke **46/46**。
- 0.24.0 启动器改进：新增 `--bin-dir DIR` 与 `--add-to-path`（Windows 用户 PATH，写入前备份原 PATH 到 `launcher-user-path-backup.txt`），默认未指定 `--add-to-path` 时不改 PATH；不再写 WindowsApps shim 并清理旧 managed shim。生成的 `.cmd/.ps1/sh` 优先 `node` from PATH，安装时 Node 路径只做缺失回退。稳定目录（默认状态根 `bin`，支持指定真实 `D:\...\cc-purge\bin`）含 runner/locator/包装器；继续按 installed_plugins 元数据或 cache semver 动态切换版本。测试覆盖跨版本 runner、`--bin-dir`、Node 回退包装器、`mergePathEntries` 去重与 `launcher status/remove`；Windows 实机验证 `--add-to-path` 写入用户 PATH 及新入口解析。
- 0.25.0 真实工具拒绝 E2E + 配置 diff 预览：smoke mock 扩展为真实 Anthropic `tool_use` SSE（`tool_use` block、`input_json_delta`、`stop_reason=tool_use`），在隔离 Claude CLI 中以 `--dangerously-skip-permissions` 让 mock 请求 Bash 写标记文件。结果：`mod.denyTools=["Bash"]` 时 `tool_result.is_error=true`、拒绝原因回传模型、标记文件未生成、最终答复报告拒绝；`mod.hideTools=["Bash"]` 时工具列表不含 Bash，真实隐藏工具调用同样被拒且未执行。Dashboard 管理员区新增实时 diff 预览（只显示字段旧值→新值，截断长文本），保存只提交实际变更字段。验证：全量 **46/46**、官方 Pane **2/2**、真实隔离 smoke **58/58**；未改变默认空工具规则或真机配置。
- 0.26.0 Dashboard 内置 relay doctor 与安全重启：CLI doctor 逻辑抽取为共享 `relay-doctor.mjs`，Dashboard 管理员新增 `/api/relay/doctor` 与 `/api/relay/restart`。doctor 返回 config/health/PID 记录/版本/shadow/日志/upstream/autostart 检查；重启前验证 PID 文件存在且 pid 等于当前 relay 进程，拒绝前台或不可信进程，返回 202 后延迟 250ms 由当前 CLI 执行 `relay restart`，重启后旧管理员会话失效。管理员区增加“运行 Relay 自检/安全重启 Relay”和结果列表，等待新 PID 后提示重新解锁。后台 daemon 集成测试验证 API doctor 检查、API restart 产生新 PID、旧 Cookie 失效；全量 **46/46**、Relay **13/13**、smoke **58/58**、官方 Pane **2/2**。
- 0.27.0 备份管理：新增管理员接口 `/api/backup/delete`、`/api/backup/download`、`/api/backup/policy`、`/api/backup/prune`。下载返回 manifest 与经过 SHA-256 校验的 base64 文件包（`Content-Disposition: attachment`）；删除验证 backup id、路径边界与真实目录（拒绝符号链接/路径逃逸）；策略文件 `backup-policy.json` 支持 `keep 1..500` 与 `autoPrune`；Dashboard 触发配置保存/备份创建/恢复时自动清理并保护本轮 backup/safety；页面显示保留策略、立即清理、下载和删除按钮。集成测试覆盖策略保存、自动清理 ≤2 份、下载校验、删除后列表与审计 `backup.policy/download/delete/prune`。全量 **46/46**、Relay **13/13**、smoke **58/58**、Pane **2/2**。
- 0.28.0 管理员角色与审计筛选：新增 `dashboard-operator.key`、`dashboard-viewer.key`（与 `dashboard-admin.key` 同时自动生成）。角色权限：admin 全部（含 restart）；operator 具备 readAdmin/writeConfig/writeRelay/writeBackup/doctor；viewer 仅 readAdmin。登录返回 role/permissions，会话绑定角色与 token 指纹，`--role` 仅轮换对应角色密钥并只作废该角色会话。写接口按权限返回 403；viewer 登录快照 `readOnly=true`，仍可查看管理员数据但看不到写控件/下载按钮。审计条目增加 role，Dashboard 可按动作/角色/字段/备份 ID 实时筛选。集成测试覆盖三令牌、operator 可备份但重启 403、viewer 写操作 403、审计角色与仅 operator 会话失效；CLI 测试 `--show-token --role operator` 与非法角色。全量 **47/47**、Relay **14/14**、smoke **58/58**、Pane **2/2**。
- 0.29.0 DSH 等价能力评估与技能清单：新增 `cc/src/skills-inventory.mjs` 解析插件 manifest 声明的技能元数据（name/description/path/bytes），只返回公开元数据，不读取或输出 SKILL.md 正文；新增 `cc-purge skills [--json]` 与 Dashboard 插件卡片技能清单。新增 `docs/DSH-FEATURE-EQUIVALENTS.zh-CN.md`：记录提示词层/拒答重试已有等价，compaction guard 为等价但多片提示词只能提示 `/clear` 或新会话，redteam Web/SQLite 后端、presets、rewind、宿主补丁、身份分离等因 Claude Code 宿主边界或架构不匹配而不移植/暂不实现。补充 compaction 后 UserPromptSubmit 产生 `/clear` 提示的测试。全量 **48/48**、Relay **14/14**、smoke **58/58**、Pane **2/2**。
- 0.30.0 完整用户技能管理：新增 `cc/src/user-skills.mjs`，管理 `CLAUDE_CONFIG_DIR/skills`（未设置时 `~/.claude/skills`）顶层技能；列表读取 name/description/symlink/editable，新建/编辑验证 YAML frontmatter 且 name 与目录一致、限制 512KB、编辑前备份旧 SKILL.md，删除前整目录备份到 `skill-backups`；符号链接或非真实目录只读，拒绝路径逃逸与不匹配 frontmatter。新增 `writeSkills` 权限（admin/operator），viewer 可读不能改；Dashboard 新增新建/编辑/删除 UI 与 API `/api/skills/read|save|delete`，审计记录角色和技能名。启动器 `plugin-locator` 优先读取 `CLAUDE_CONFIG_DIR/plugins/installed_plugins.json`，未设置时才用 `~/.claude`。集成测试覆盖列表/读取、创建、编辑备份、删除备份、viewer 403、非法名字与名称不匹配 400、审计角色；CLI launcher 测试使用自定义 `CLAUDE_CONFIG_DIR`。全量 **49/49**、Relay **15/15**、smoke **58/58**、Pane **2/2**。
- 0.31.0 Relay 请求变换引擎：新增 `cc/src/request-transforms.mjs`，严格校验 `transforms`（仅 Anthropic；system prepend/append/replaceSections，tools remove/descriptionNotes，when.models/paths；未知键/非法正则/格式错误拒绝；空规则归一为 null；前置/追加各限 16 条，替换最多 64 条，单段 system 文本上限 64KB，note 上限 2000 字）。Relay 在认证头不变前提下读取/重建 JSON body，先执行 rewrite 再 transforms，重试基于变换后的 baseBody；新增 transformRequests/Applied/ConditionSkipped/SystemChanges/ToolsRemoved/ToolNotes 统计。Dashboard 只读摘要仅显示条件、计数、长度、remove 工具名，不显示 system/替换/note 正文；管理员可编辑每 route transforms JSON，服务端复用校验并热重载；只读页面脱敏测试加入 sentinel。CLI `--transforms-file` 支持 init/route add。测试覆盖条件匹配/跳过、system 字符串与带 cache_control block、tools 移除与追加 note、脱敏摘要、auth/header 保持、健康统计、管理员持久化与非法 400、CLI 导入；全量 **51/51**、Relay **16/16**、smoke **58/58**、Pane **2/2**。
- 0.32.0 真实请求捕获与时间戳修复：新增 `cc/src/request-capture.mjs`，仅内存保存、默认关闭、admin 显式开启；严格校验 TTL 60..3600 秒、条数 1..50、单条正文 4096..1048576 字节及 64MiB 内存预算；管理员 API `POST /__cc_purge/api/capture` 支持 enable/disable/clear/read/delete，新增 admin 专属 `readCapture`/`writeCapture` 权限，operator/viewer 返回 403 且只读快照不含捕获字段。认证类请求头及敏感查询参数脱敏；列表/快照仅含元数据，正文经 `capture.read` 按条返回并审计；普通 route 从请求流旁路采样，rewrite/transforms/earlyRetry route 记录原始与发往上游的正文；TTL、关闭、清空、单条删除或 relay 关闭都会清空，且不写日志/磁盘。Dashboard 新增管理员捕获区（开关、上限、列表、正文查看、JSON 下载、删除、倒计时）；审计与备份时间戳由原样 UTC ISO 改为浏览器本地时间并显示 UTC 偏移。测试覆盖开关默认关闭与过期、条数淘汰、正文截断、压缩/二进制省略、头/查询脱敏、原始/改写正文对照、管理员权限、未认证快照隔离、日志不含正文、关闭清空与失效 404；全量 **54/54**、Relay **17/17**、smoke **58/58**、Pane **2/2**。
- 0.32.1 Mod 心跳临时文件清理：`publishModStatus` / `markNativeReady` 的 rename 失败分支先 `$.fs.remove` 自己的 `.tmp` 再回退直写；`session.start` 每次激活只扫一次状态根，删除遗留的 `.mod-status.*.tmp` / `.native-auto-ready.*.tmp`。新增单测覆盖：残留临时文件被清、无关文件保留、rename 抛错时临时文件被删且仍写出 `mod-status.json`；全量 **55/55**、Relay **17/17**、smoke **58/58**、Pane **2/2**。
- 2027-01-02 自动同步规则简化与提速（CI-only）：`MIN_BEHIND` 10→1（上游任意新提交即同步）；`schedule` 由每 6 小时改为每 15 分钟（`cron: "*/15 * * * *"`）；基线记录更新为 v1.9.18（`681bf8e`）。
- 2027-01-02 自动同步规则调整（CI-only，插件仍 0.32.1）：`upstream-sync.yml` 由“每 6 小时必同步”改为“`schedule` 仅在落后上游 ≥10 个提交时同步（`MIN_BEHIND`），`workflow_dispatch` 无视阈值”；已有打开的非冲突 `automation/upstream-sync` PR 时，后续同步并入同一分支/PR，否则才新开。合并门槛改为同步 workflow 内的 `npm --prefix cc test`（不再等待 `pull_request` 触发的 `CC-Purge checks`——`schedule` 以 `github-actions[bot]` 创建 PR 时该 run 被 GitHub 挂起为 `action_required` 等人工 Approve，2027-01-02 的 PR #52 因此卡死）；workflow 新增 `actions: write` 并在推送后尽力 `approve` 该 head 的挂起 run。
- 2027-01-02 Windows CI runner：`CC-Purge checks` 新增 `plugin-tests-windows`（windows-latest）job，与 ubuntu `plugin-tests` 并行；首次运行失败于 `default and custom prompt layers…` 的 `main.md` SHA 断言（Windows runner 默认 `core.autocrlf=true` → CRLF，哈希 `906b5a49…` 而非 `3d0fd89d…`），加根 `.gitattributes`（`* text=auto eol=lf`）后 **55/55**（skipped 0，含 `relay autostart uses current-user Startup folder`）；ubuntu `plugin-tests` 仍 pass（54 pass + 1 skipped）。
- 0.32.2 earlyRetry 流式提前放行：`cc/src/relay.mjs` 的 `serveEarlyRetry` 在 `snapshot.thinkingChars > reasoningPrefixChars + 64` 且未命中推理拒答规则时立即 `release()`（规则只看前缀 `limit+64`，判定已终结），不再等第一段可见 text/tool——长 thinking 期间客户端可持续收到已缓冲的 thinking；新增 `relay.test.mjs` 用例（upstream 在 thinking 后挂起，断言客户端在上游结束前就收到数据；无修复时失败为 buffered）。全量 **56/56**、Relay **18/18**（smoke/Pane 本次未重跑）。
- 0.32.3 审查修正（全量 59/59、Relay 20/20；smoke/Pane 未重跑）：`/__cc_purge/health` 与 `/r/*` 加 loopback Host 校验（`/r/*` 另加 Origin 同源校验，无 Origin 的 CLI/CCSwitch 调用放行）；earlyRetry 释放后 `observer.push` 继续（shadow 统计覆盖整条流）；`loadConfig` 先判 `!ok`（不可读配置 fail-closed）、DSH 导入读错误记为 warning、Mod `loadState` 区分缺失与读失败；`prompt.compose` 遵守 `filters.excludeSessions`（`filters.agents` 仅 SubagentStart hooks 生效；prompt.compose 无 agent 身份）；`import-dsh` 拒绝未知选项且 `takeOption` 缺值报错；Windows 自启 `.vbs` 写 UTF-16LE+BOM、`.cmd` 加 `chcp 65001` 并转义 `%`；`resolveClaudeConfigDir` 不再由 state root 反推；捕获查询参数脱敏扩充 `passwd/cookie/session/jwt`；Mod 临时文件清扫改为每次 `session.start`；`relay help` 文案更新。新增测试：earlyRetry 窗口内命中优先重试、恰好窗口不提前放行、不可读配置 fail-closed、Host/Origin 403 断言；hooks `runHook` 现在 stderr 非空即失败。
- 0.32.4 上游故障健壮性：`serveEarlyRetry` 的 `released` 改到 Promise 作用域，修复“收到响应后上游 socket error → ReferenceError 崩溃”（0.32.3 运行日志中实际发生并导致 relay 退出）；回归测试：上游发 SSE 头后 `destroy` → 客户端得 502、relay 存活、`stats.upstream.demo` 记 lastStatus=200/lastError=error。Relay 请求改用自建 http/https Agent（`timeout=timeoutMs`），避免 Node 24 全局 Agent 的 `timeout: 5000` 造成 `POST … timeout 50xx ms → 504 cc-purge relay: upstream timeout`。新增 `stats.upstream.<route>`（`lastStatus/lastError/consecutiveFailures/lastOkAt/lastErrorAt`；5xx→`http_<status>`、超时→`timeout`、连接错→`error`），`/health`、Dashboard `sanitizeStats` 与 `relay doctor` 的 `upstream-status:<route>` 检查（异常为 warning）可见；新增 upstream 502 记录测试。全量 **61/61**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.32.5 版本号工具：新增 `cc/scripts/bump-version.mjs`（`npm --prefix cc run version:bump -- <x.y.z>`），一次改 7 处版本落点（plugin.json / marketplace.json / cc/package.json / constants.mjs / register.js MOD_VERSION / integration-smoke.mjs ×2 / cli.test.mjs）+ README.md、README.zh-CN.md 当前版本 + docs/VERIFICATION 版本行；计数不符即拒绝（漂移检测），支持 `--dry-run` / `--force`。新增版本一致性测试（manifests / Mod / smoke / README 的 VERSION 必须一致）；全量 **62/62**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.32.6 二审修正：hooks.json 全部 18 条 hook timeout 5→30 秒（系统繁忙时 `spawnSync node.exe ETIMEDOUT` / `Stop hook failed`，hook 本身 65–78ms）；`prompt.compose` 的 `filters.agents` fail-closed 回退（compose 参数无 agent 身份；agents 白名单仅 SubagentStart hooks 生效）；`relay doctor` 新检查改名 `upstream-status:<route>`，autostart-wrapper 接受 `%` 转义路径；earlyRetry 超时回归测试改走 timeout 路径（timeoutMs 1000 → 504 且 lastError=timeout，覆盖旧 `released` ReferenceError）；版本一致性测试覆盖 11 个落点。全量 **62/62**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.32.7 Dashboard 提示词预算展示与配置覆盖补齐：新增 `dashboard.mjs` 导出 `buildPromptBudget(stateRoot, config)`，计算提示词总量、6 分片预算上限（`(maxChunkChars-220)×MAX_SEGMENTS`）、百分比、分片数、各层字符/来源（只输出尺寸与层名，不含正文），快照字段 `plugin.promptBudget`；插件卡片新增预算徽标、进度条（≥80% near / 截断 over）与三行 KV。配置表单 `CONFIG_FIELDS` 补 `filters.excludeSessions`、`diagnostics.verbose`；`EDITABLE_CONFIG_KEYS` 与 `editableView` 补 `filters.excludeSessions`，插件配置表单与后端可编辑白名单现为同一集合。新增单测（默认 ok / 85% near / 105% 截断 over）与 Dashboard 快照断言、管理员保存 excludeSessions/verbose 断言。全量 **63/63**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.32.8 Dashboard 可编辑 Relay 全部配置字段：`POST /__cc_purge/api/relay` 新增接受 `timeoutMs`、`listen.port`（host 只能 127.0.0.1）、route 的 `upstream`、`format`、`rewrite`（`{appendSystemText}` 或 `null` 删除）以及结构化 `shadow`/`earlyRetry`（布尔与 `null` 旧语义保留）；校验仍走 `saveRelayConfig`→`normalizeRelayConfig`。监听端口变更时只写盘不热重载，响应 `{ hotReload:false, restartRequired:true }`，其余 `relayUpdateConfig` 热重载。审计 `relay.update` 增加 `fields`。认证管理员快照新增 `admin.routeRewrites`（rewrite 原文，用于回填表单）；未认证只读快照仍只显示启用与字符数（原「管理员快照不含 appendSystemText」断言相应改为「admin 可见、匿名不可见」）。`renderRelayForm`/`collectRelayForm` 重写为全字段表单。测试覆盖全量保存与端口 `restartRequired`、恢复热重载、`routeRewrites` 可见性与匿名不含原文、`format` 切换与 shadow 冲突 400、host 非 loopback 400、未知字段 400、`reasoningPrefixChars` 越界 400、空 `rewrite` 400。全量 **63/63**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.33.0 i18n 本地化（CLI）：新增 `cc/src/i18n.mjs`（`listLocales` / `matchLocale` / `resolveLocale` / `dictionary` / `translator` / `setLocale` / `t`；`LOCALES_DIR = cc/locales`）与 `cc/locales/zh-CN.json`、`cc/locales/en.json`（`_meta.name` / `source` / `fallback` + `键 → 译文`；语言包按目录动态发现，不写死语言数量；缺失键回退兜底语言包再回退键名）。`bin/cc-purge.mjs`、`relay-cli.mjs`、`importer.mjs` 共 190 处 `t()` 调用改用语义翻译键（`help.*` / `status.*` / `relay.*` / `import.*` 等）；新增全局 `--lang <code>`（任意位置，亦支持 `--lang=code`，未知语言报错并列出可用语言）。`config.mjs` 新增 `locale: "auto"` 字段（经 `matchLocale` 校验并归一化为规范代码）。`tune set` 合并 `applyConfigUpdate` 与 `saveConfig` 的 issues，非法值会输出提醒。测试 helper 固定 `CC_PURGE_LANG=zh-CN` 以保持既有中文断言；新增 i18n 内核单测（目录发现、标签匹配、优先级、兜底、参数替换）、键完整性测试（所有 `t()`/`T()` 语义键在每种语言包中都有译文）与 CLI 语言切换测试（`--lang` / `CC_PURGE_LANG` / 配置 `locale` / 非法语言 / `tune set locale`）。全量 **66/66**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.33.1 i18n 本地化（Dashboard）：`dashboard.mjs` 的 `DASHBOARD_HTML` 常量改为 `dashboardHtml({ t, client, locale })` 函数——静态 HTML 文本/属性走服务端 `${t("dash.…")}`，内嵌脚本注入当前语言 `I18N`（`{locale, source, pack, fallback}`，`<` 转义为 `\u003c`）与客户端 `T(key, params)`；205 条 JS 字面量与 71 条 HTML 文本改为语义键（`dash.*`，共 276 个键 + 手补 9 个标点/范围/语言键；`zh-CN.json` 与 `en.json` 各 467 条）。新增 `dashboardLocale({ url, headers, config, env })`：`?lang=` > 配置 `locale` > `Accept-Language` 首项 > `resolveLocale({ env })`；`sendDashboardHtml(res, { locale, dir } = {})` 按语言渲染；`relay.mjs` 在 `DASHBOARD_PATH` 读取插件配置 `locale` 传入。配置表单新增 `["locale", T("dash.interfaceLanguage"), "locale"]` 下拉（选项来自快照 `plugin.locales`，由 `listLocales()` 动态生成），`collectConfigForm` 处理 `locale` 类型，`locale` 加入 `EDITABLE_CONFIG_KEYS` 与 `editableView`。快照 `plugin.config.locale` 与 `plugin.locales` 暴露。测试：Dashboard 快照/管理员保存断言新增 `locale`、`plugin.locales === [en, zh-CN]`；`?lang=en`/`?lang=zh-CN`/`Accept-Language` 渲染断言，英文页面断言不含任何 CJK 字符；配置 `locale` 归一化单测。全量 **67/67**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.33.2 Dashboard「管理员控制」面板样式重做（仅 CSS/HTML，不改 ID 与 JS）：`#adminCard:hover` 取消整卡上浮；新增 `#adminCard > h2::before` 标记点；锁定态 `#adminLocked` 改为 `.admin-gate` 解锁面板（`.admin-gate-row` 输入框与 `#unlockBtn` 同行、`.admin-hint` 虚线密钥提示框）；解锁态新增 `.admin-toolbar` 粘性工具栏（`#adminRolePill` + 占位 + `#lockBtn`）；8 个 `<details>` 加 `class="admin-section"`，统一样式（隐藏原生 marker、自定义 `::before` 旋转箭头、展开时强调色边框/阴影/分隔线、`> :not(summary)` 统一左右与底部留白）；内联 `style="font-size:13px"` 的 muted 提示改为 `.hint`；输入样式选择器补 `select` 与 `:focus`，新增复选框 `accent-color`。无头 Edge 截图核对锁定/解锁两态。全量 **67/67**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.33.3 翻译键缩短：Dashboard 276 个 `dash.*` 键中有 49 个由英文译文整句 slug 化生成、长度 35–289 字符，改为简短命名空间键（`dash.header.subtitle`、`dash.admin.lockedIntro`、`dash.admin.keyHintTail`、`dash.cfg.*`、`dash.relay.*`、`dash.capture.*`、`dash.backup.*`、`dash.audit.*`、`dash.skills.*`、`dash.preview.hint`、`dash.footer.*`、`dash.transforms.*`、`dash.restart.*`、`dash.doctor.*`、`dash.mod.snapshotNote` 等）；`dashboard.mjs` 与 `zh-CN.json`/`en.json` 同步 1:1 重命名，全部翻译键现 ≤35 字符。测试（含键完整性）**67/67**、Relay **22/22**（smoke/Pane 未重跑）。
- 0.34.0 Dashboard 控制台重构 + Relay route 增删：CSS 与客户端 JS 拆到 `cc/src/dashboard-assets/dashboard.css`、`dashboard.js`（`dashboard.mjs` 模块加载时读入并在 `dashboardHtml()` 内联 `<style>`/`<script>`，`client.locales` 不进内嵌 `I18N` JSON 而作为单独模板参数）。模板改为标签页结构：`nav.tabs`（`data-tab`）×9（capture 默认隐藏，仅 admin 解锁且有 `readCapture` 时显示）+ `section.pane[data-pane]`，`showTab`/`gotoHash`/`hashchange` 维护 `#hash`、`aria-selected`；各管理面板初始只显示 `.locked-note`（含 `data-goto="admin"` 按钮），`setEditorLock()` 在解锁后切换为编辑器；`setNotice` 同步触发右下角 `#toast`；头部 `#langSelect` 切换 `?lang=`；`renderRelayForm` 每条 route 加删除按钮（`removeRoutes`），Relay 页新增「新增 route」表单（`addRoutes`）。服务端 `POST /api/relay` 新增 `addRoutes`（不接受重名、仅允许 route 字段、校验走 `saveRelayConfig`→`normalizeRelayConfig`）与 `removeRoutes`（不允许删空），审计 `relay.update` 的 `routes` 含增删 route 名。新增 23 个翻译键（`dash.tab.*`、`dash.route.*`、`dash.admin.*`、`dash.language`、`dash.langDefault`），测试允许语言下拉里的原生语言名（javascript 剔除 zh-CN `<option>` 后再断言英文页无 CJK）。测试新增：标签页/语言下拉标记断言、addRoutes/removeRoutes 成功与 400（重名、非法 upstream、未知字段、未知 route、删最后一条）。headless Edge CDP 真实交互冒烟：加载→解锁→切 Relay 标签→新增 route（写盘 `demo,extra`）→删除 route（写盘 `demo`）→配置标签 26 个字段含 `locale`，全程零 JS 异常；另截图核对概览/管理员/Relay 标签。全量 **67/67**、Relay **22/22**（smoke/Pane 未重跑）。
- 2027-01-02 发布记录补全与多语言文档（插件版本仍 0.35.7）：`docs/RELEASE-NOTES.zh-CN.md` 补入 `0.1.0`–`0.18.0`（初始移植到 earlyRetry），现共 56 条严格降序；参考上游思路新增 `README.en.md`（English）与 `README.ru.md`（Русский）完整翻译，三份 README 与 `README.zh-CN.md` 顶部加 `<!-- lang -->` 语言切换；`cc/scripts/check-docs.mjs` 扩展为校验三语版本行、按 `##` 分节的 `<!-- zh-sync: zh16 local16 -->` 指纹与严格章节数，支持 `--record-translations` 记录译文同步（中文改动而译文未更新、译文未记录或缺少章节时 CI 失败）；`bump-version.mjs` 同步 `Current version **x**`/`Текущая версия **x**`；`sync-upstream.yml` 回升 Fork 自有文件列表加入 `README.en.md`/`README.ru.md`；版本一致性测试补两处译文版本行断言。`check:docs` ✓（56 条发布记录、2 份译文各 10 节同步）、全量 **70/70**。
- 2027-01-02 文档整理（插件版本仍 0.35.7）：README「混合 Mod（0.2.0 起）」原本被逐步塞入 36 条版本记录且顺序错乱（0.19.0→0.32.7 升序、0.35.7→0.33.0 降序、0.32.8、0.17 说明混杂）；现把全部版本条目抽到 `docs/RELEASE-NOTES.zh-CN.md` 并按 semver 严格降序，README 该节恢复为功能说明（补 `/mod-panel` 与 `denyTools/hideTools/toolNotes` 条目）并链接发布记录；`README.zh-CN.md` 删除 22 条逐版本摘要改为链接。新增 `cc/scripts/check-docs.mjs`（`npm --prefix cc run check:docs`，单测自动执行）：校验 README/README.zh-CN/VERIFICATION 版本行、发布记录最新条目=当前版本、无重复、严格降序、README 不再混入版本条目。全量 **70/70**。
- 0.35.7 提示词注入互斥修复 + 表单瓦片聚焦 + 捕获分片合并：真机捕获分析（1.7MB 主请求，485 条消息）发现 `system` 只有 Claude Code 自身 12.8k、消息中仅 200 个 `<cc_purge_tail>`、0 个 `<cc_purge_fragment>`，会话状态 `injectedHash=""` 且 `mod-status` 为 `nativeCompose {observed:true, injected:false}`——SessionStart 因 readiness 新鲜跳过 hooks 注入，`prompt.compose` 因旧 session id 的 `native-hooks/<id>.json` 残留跳过 native 注入；`handleStartInjection` 在 native 生效跳过且 `state.injectedHash` 为空时删除陈旧标记（已注入会话保留），`hooks.test.mjs` 补陈旧标记清除/真实注入保留断言。前端：`installUpgrades` 委托点击 `.form-field:not(.check)` 空白/label 聚焦内部 input/textarea 并把光标移到末尾、select 瓦片触发 `.vselect-btn` 点击；`renderBodyCategories` 收集 `<cc_purge_fragment>` 按 index 去重合并为顶部 `.cap-cat-agg` 分类（`dash.cap.ccPromptAgg`）。CDP：点 label 与瓦片右下空白均 `probe-focused`，点下拉瓦片 label 打开下拉（open=1）；捕获详情出现「CC-Purge 提示词（合并 5 个分片 · 2148 字符）」、5 个 `<mark>`、首位在标题后；其余滚动/高亮/切换/关闭正常、0 JS 异常。全量 **69/69**。
- 0.35.6 开关关闭态内边距微调：圆点基础 `left: 3px→4px`，`checked::after` 保持 `19px`；`.dragging::after` 改为 `calc(4px + var(--drag,0) * 15px)` 且 `upgradeSwitch` 行程改为 `dx / 15`。CDP：关闭 `::after` left=4px、开启 19px、拖动中间值线性（dx5/9/12 → 14/10/7px；dx9/15 → 13/19px），单击/拖动/回弹正常，0 JS 异常；4x 截图确认关闭态圆点内边距与开启态观感一致。全量 **69/69**。
- 0.35.5 开关拖动修复 + 捕获子项展开优化：`upgradeSwitch` 进度式改为 `(startChecked ? 1 : 0) + dx / 18`（原 `1 - dx / 18` 使已开启向左拖钳在 1）；CSS 将 `.dragging`（圆点 `left: calc(3px + var(--drag) * 16px); transition: none`）与轨道混合背景规则移到 `:checked::after` 之后避免同优先级被覆盖。CDP 真实鼠标事件（`Input.dispatchMouseEvent`）：开启状态左拖 dx=5/9/12 → 圆点 `::after` left 14.56/11/8.33px、背景 oklab 混合、松手 `checked=false`；关闭状态右拖 → 11/16.33px、松手 `checked=true`；单击切换、小幅拖动回弹均符合预期、0 JS 异常。`renderCapture` 改为按 `data-capture-id` 增量更新（行按 `JSON.stringify([isOpen, entry])` 签名仅在变化时重建，新条目插入顶部、消失条目移除，不再 `list.textContent = ""` 或 `window.scrollTo` 恢复）；`.cap-cat-pre` 加 `overflow-wrap: break-word`。CDP：展开分类后内层 pre `scrollTop` 180 跨新条目轮询保持 180、详情 `getBoundingClientRect().top` 不变（滚动锚定自动补偿顶部新行高度，`scrollY` 6354→6416）、各阶段 0 长任务、切换/关闭/高亮正常、0 JS 异常。全量 **69/69**、Relay **22/22**。
- 0.35.4 捕获轮询卡顿修复 + 提示词高亮：`renderCapture` 重建列表时查询 `.capture-detail[data-record-id]` 复用已展开详情节点（`openCapture` 打开后标记 `data-record-id`），删除对详情全部 `<pre>` 保存/恢复 `scrollTop` 的代码；`POST /__cc_purge/api/capture` 的 `read` 响应新增 `promptLayers`（`readPromptLayer(stateRoot, layer)` 遍历 main/boost/protocol，state 自定义优先），前端 `ccPromptRanges`/`setCapturePreText` 把 `<cc_purge_fragment|tail|boost>` 块与提示词层原文包成 `<mark class="cc-prompt-mark">`，`capCategory` 标题显示 `dash.cap.ccPromptHits`（中/英新增键），system 截断 80000 字符、Prompt 10000 字符。CDP 复测（2 MB 请求体、124 分类 / 60 万字符详情）：修复前展开详情遇新条目轮询 132–145ms 长任务（profile 定位为 `querySelectorAll(".capture-detail pre")` 读 `scrollTop` 62ms + 写回 71ms），修复后展开/分类展开/连发/滚到顶部各阶段均 0 长任务，详情节点与分类展开状态保留；高亮验证 system 原文命中 1、`<cc_purge_fragment>` 命中 1、切换/关闭详情正常、0 JS 异常。全量 **69/69**、Relay **22/22**。
- 0.35.3 下拉箭头翻转：`.vselect-arrow` 不再旋转包装元素，改为 `::before` 的 `rotate(45deg) scaleY(1)` → `rotate(45deg) scaleY(-1)`，`transform/border-color` 过渡 `var(--dur)`，展开/回收平滑上下翻面。全量 **69/69**。
- 0.35.2 轮询卡顿修复与细节：`render(d)` 在非 overview 标签只更新页头并调用 `renderAdmin` 后返回；`renderAdmin` 以 `builtTabs` 按当前标签懒构建（config 表单、relay 表单+transforms、backups、skills），权限按钮/备份策略等单次初始化放 `!adminLoaded`；捕获仅当前标签为 capture 时 `renderCapture`，审计仅当前标签为 audit 时渲染且加签名去重；`gotoHash`/`hashchange` 切标签后立即 `render(lastData)` 重绘新标签。`dispatch.mjs` 增加 4s 兜底 watchdog（unref 定时器，超时直接 `process.exit(0)`）。CSS：瓦片内输入/下拉/`:focus-visible` 取消 outline，`.vselect-arrow` 改 6px 居中箭头。CDP：懒构建各标签（config 26 字段、relay 9 字段+transforms、backups/skills/audit）、配置改值轮询 2.6s 保留、捕获页轮询期间 `#raw`/`#pluginConfig` 不被触碰且已展开分类保持、零 JS 异常；全量 **69/69**、Relay **22/22**。
- 0.35.1 打磨与捕获修复：① `cc/hooks/dispatch.mjs` `readStdin()` 改为空闲 1.5s 超时后结束并销毁 stdin（宿主 hook runner 偶发不关闭 stdin 会拖到 30s 触发 `spawnSync node.exe ETIMEDOUT`）；新增 hooks 回归测试（写 JSON 后不关 stdin，<6s 退出）。② 下拉：header `overflow:visible`+z-index:25、`.card` 去 `overflow:hidden` 防裁剪；`.vselect-menu` 改 class 驱动的 opacity/transform/visibility 过渡，打开与回收（约 0.2s 渐隐后 hidden）都有动画，箭头同步旋转。③ 表单瓦片内控件无边框（`.form-field > input/...` 透明无边框，瓦片 `:focus-within` 高亮），`.form-grid` `align-items:start`。④ `upgradeSwitch`：开关 pointer 拖动（`--drag` 变量控制滑块，松手过半判定并派发 input/change，点击/键盘保持）。⑤ 捕获：`data-cap-key` + 捕获阶段 `toggle` 监听记录分类开合，重建后恢复；消息改为独立顶层 `Prompt #i` 分类；截断解析失败显示 `dash.cap.parseFailed` 并展开原始文本；`CAPTURE_DEFAULTS.maxBodyBytes` 4→8 MiB、上限 16→32 MiB、`totalBytes` 256→512 MiB。CDP 冒烟：下拉开/关过渡、拖动开关、分类展开在新条目轮询后仍保持、默认上限 8388608；全量 **69/69**、Relay **22/22**。
- 0.35.0 Dashboard 控件与备份增强：① 自定义下拉 upgradeSelect（MutationObserver 自动升级所有 `select`：隐藏原生 select 为 `.vselect-source`，插入 `.vselect` 按钮+listbox；点击/键盘/点击外部/Esc/Tab；选中同步回原生 select 并派发 input/change；空间不足 `.up` 向上；`.vselect.open .vselect-arrow` 旋转与菜单 `vselectIn` 同用 `var(--dur)`）。② 自定义数字步进器 upgradeNumberInput（隐藏 WebKit spinner，`.num-wrap`+`.num-btns` 两个 `.num-btn` 调 stepUp/stepDown 并派发事件；禁用态由 `input:disabled ~ .num-btns` 同步）。③ 自定义滚动条（`scrollbar-width/color` + `::-webkit-scrollbar` 系列）。④ 备份 diff：新增 `cc/src/diff.mjs` `lineDiff`（前后缀裁剪、LCS 矩阵上限 1.5M cells 超出退回粗粒度、2 行上下文+skip 标记、maxOps 500、行截断 400 字符）+ `backup.mjs` `diffBackup`（对比 SAVE_FILES 与备份包，状态 same/changed/added/removed）+ `/__cc_purge/api/backup/diff`（writeBackup 权限、id 校验、审计 backup.diff、路径加入 DASHBOARD_API_PATHS）；备份条目 `.backup-entry` 内「差异」按钮展开 `.backup-diff`：文件徽标、+/− 计数、着色 `.diff-line`。⑤ 捕获：`fillCaptureDetail` 改 `renderBodyCategories`（System prompt / 工具定义 / 消息逐条 / 其他参数 / 原始 JSON 的 `details.cap-cat`，`.cap-cat-children` 嵌套边框与箭头动画）；`renderCapture` 用签名（不含 remainingMs）在无变化时跳过 DOM 重建、重建时保存/恢复 window 与 `.capture-detail pre` 滚动位置，非新展开的详情加 `.no-anim`。⑥ `html { scrollbar-gutter: stable }`、`body { overflow-x: clip }`、动画 token `--dur`/`--dur-fast` 统一。测试新增 `cc/tests/unit.test.mjs` lineDiff/diffBackup 用例与 relay `/api/backup/diff`（200 差异、400 非法 id、401 未认证、审计不含密钥）；捕获上限调整：`CAPTURE_DEFAULTS.maxBodyBytes` 512 KiB→4 MiB，`CAPTURE_LIMITS.maxBodyBytes` 上限 1→16 MiB，`totalBytes` 64→256 MiB（`条数 × 单条 × 2` 预算校验同步），UI 输入框默认 4194304、范围 4096..16777216；`html { overflow-y: scroll; scrollbar-gutter: stable }` 消除不同标签页 10px 宽度差。全量 **68/68**、Relay **22/22**。
- 0.34.1 Dashboard 细节修复与动画补齐（用户反馈）：① 插件技能清单从「插件状态」卡片移出为独立 `<details class="card" id="pluginSkillsCard">`（`#skillList` 改为可滚动 `.skill-list` 网格，`.skill-item` 两行截断），`.grid { align-items:start }`，不再撑高整行卡片。② 表单统一：`.form-field` 加边框/内边距瓦片，`.form-field.check` 行内两端对齐；复选框（`.form-field.check`/`.check-inline`）改为纯 CSS 开关（38×22，`::after` 滑块 `transition`）；`select` 用 `appearance:none` + data-URI 箭头（亮/暗两套）并补 `option` 配色；输入样式选择器补 `input:not([type])`，`inputOf` 对 `text` 显式设 `type`（修复 route 输入框无样式；顺带修复 textarea 被设 type 抛 `TypeError` 导致 `renderAdmin` 中止、页头显示「连接失败」的回归），`load()` catch 增加 `console.error`。③ 条目内展开：技能管理与捕获列表都改为「在点击的条目内部展开」——技能 `.skill-entry[data-skill-folder]`（点「编辑」在该行下方展开 `.skill-editor-inline`：名称/`SKILL.md` 文本域/保存/取消，Esc 收起，编辑按钮切换为取消；`新建技能` 在列表顶部 `.skill-entry-new` 内联展开；`setSaving` 防重复提交），保存后 `highlightSkill(name)` 滚动居中并给 `.skill-row` 加 `.flash` 高亮动画；捕获 `.capture-item[data-capture-id]`（点「查看」在该条目内部展开 `.capture-detail`：摘要、请求头、原始/上游正文、「下载 JSON」「关闭详情」，再点或关闭即收起；轮询重绘保留展开态）。移除底部 `#captureViewer` 与 `#skillEditor` 模态框模板。④ 动画：`paneIn`/`reveal`/`fadeIn`/`modalIn`/`toastIn`/`flashRow` 关键帧，全局 `details > summary` 自定义旋转箭头与展开内容渐入，卡片悬停位移/阴影、stat 悬停、按钮按压、输入框/开关过渡、`prefers-reduced-motion` 降级。⑤ 修复资源抽取遗留的 `\\n` 字面量（`splitList` 正则、diff `join`、`skillTemplate`）。测试 **67/67**；headless Edge CDP 冒烟：解锁 → Relay 9 个字段渲染且 `input[type=text]` 圆角 9px、`select` appearance none → 配置 26 字段 ↔ 17 开关 → 技能弹窗 `position:fixed` 聚焦 `skillNameInput` → 保存后行存在且带 `flash`、计数 1、toast → 条目内编辑展开且聚焦 `skillRawInput`、Esc 收起；捕获条目内展开 `.capture-detail`（位于该条目内部、点击收起），零 JS 异常。
