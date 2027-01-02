# CC-Purge 发布记录

按版本号从新到旧排列；当前版本与功能概览见仓库根 [README.md](../README.md)。`npm --prefix cc run check:docs` 会校验这里的版本顺序、当前版本条目与各文档版本行一致。

## 0.35.7

0.35.7 提示词注入互斥修复 + 表单瓦片聚焦 + 捕获分片合并：① 修 native auto fallback 下「hooks 与 native 互相让位」导致主提示词完全没注入的 bug——SessionStart 因 `native-auto-ready.json` 新鲜跳过 hooks 注入，而 `prompt.compose` 又因同 session id 残留的旧 `native-hooks/<id>.json` 标记判定 hooks 已注入而跳过 native，结果只剩 PostToolUse 的 `<cc_purge_tail>`；现在 `handleStartInjection` 在 native 生效而跳过时，若本会话 `state.injectedHash` 为空则清除陈旧标记（已真正 hooks 注入过的会话保留标记），补回归测试；② 表单瓦片 `.form-field`（非开关）点击任意 label/空白区域都聚焦内部输入框/文本域（光标置末尾），下拉瓦片点击打开自定义下拉，并加 `cursor:text` 与悬停边框提示；③ 捕获详情把 hooks 模式散落在多条消息里的 `<cc_purge_fragment>` 分片按 index 去重合并为顶部第一个分类「CC-Purge 提示词（合并 N 个分片 · M 字符）」完整显示并高亮（新增键 `dash.cap.ccPromptAgg`）。全量 69/69。

## 0.35.6

0.35.6 开关关闭态圆点内边距微调：关闭态圆点由 `left: 3px` 改为 `left: 4px`（开启态仍 `19px`），拖动行程同步改为 `calc(4px + var(--drag) * 15px)` 与 `dx / 15`，消除浅色轨道上阴影贴边造成的“向左偏”观感。CDP 验证关闭 `::after` 4px / 开启 19px / 拖动线性，0 JS 异常。全量 69/69。

## 0.35.5

0.35.5 开关拖动修复 + 捕获子项展开优化：① 0.35.1 的 Switch 拖动有两个 bug——拖动进度符号写反（已开启时 `1 - dx/18`，向左拖反而钳在 1 不动，改为 `(checked ? 1 : 0) + dx/18`），且 `.dragging::after` 规则写在 `:checked::after` 之前被同优先级覆盖（圆点位置不跟随）；现将 `.dragging` 规则移到 `:checked` 之后，并让轨道背景随 `--drag` 在 `--line`/`--accent` 间混合；② 捕获列表由「清空重建整表」改为按条目 id 增量更新：已有条目节点不再摘离 DOM（行内容按签名变化时才重建，新条目顶部插入、消失条目移除），因此展开详情内部的 `<pre>` 滚动位置、选择与详情在视口内的位置跨轮询保持不变（CDP：pre `scrollTop` 180→180、详情 `top` 不变、0 长任务）；`.cap-cat-pre` 折行改为 `overflow-wrap: break-word` 降低大段文本展开的布局开销。CDP 真实鼠标事件验证开关开启→左拖关闭、关闭→右拖开启、单击切换、小幅拖动回弹均正常。全量 69/69。

## 0.35.4

0.35.4 捕获详情轮询卡顿修复与提示词高亮：① 展开某条捕获详情后，每个新条目到达触发整表重建时都会重新 `fillCaptureDetail`（`JSON.parse` 多 MB 正文并重建上百个分类节点），还对所有 `<pre>` 保存/恢复 `scrollTop` 强制布局（CDP 实测每次约 130–145ms 长任务，无详情时 0）；现在列表重建时复用已展开的详情 DOM 节点（不重新解析正文，分类展开状态、文本选择、内部滚动原样保留），并移除 `scrollTop` 存取，CDP 复测展开详情时新条目轮询 0 个长任务；② 捕获详情高亮 CC-Purge 自己的提示词：`POST /__cc_purge/api/capture` 的 `read` 响应附带当前生效提示词层原文（`promptLayers`，state 自定义优先），前端把 `<cc_purge_fragment|tail|boost>` 包装块与提示词层原文包成 `<mark class="cc-prompt-mark">`，分类标题追加「CC-Purge 提示词 ×N」；system 分类显示上限 30000→80000 字符、单条 Prompt 8000→10000 字符以容纳完整分片。全量 69/69。

## 0.35.3

0.35.3 下拉箭头改为垂直翻面：`rotate(45deg) scaleY(1)` ↔ `rotate(45deg) scaleY(-1)`（不再绕中心旋转 180° 中途甩成侧向），过渡时长与颜色仍与菜单同步。

## 0.35.2

0.35.2 轮询卡顿修复与细节：按当前标签页渲染（隐藏标签不再每 2 秒重写 `#raw` 大 JSON / 预览 / 统计 / 技能列表），配置/Relay/备份/技能改为首次打开该标签时懒构建、编辑内容轮询不覆盖，审计加签名跳过；`dispatch.mjs` 增加 4 秒总兜底 watchdog（任何挂起都不会拖到 hook 超时）；瓦片内控件取消 `:focus-visible` outline（只留瓦片光环）；下拉箭头改为 6px 居中箭头与折叠箭头一致。全量 69/69、Relay 22/22。

## 0.35.1

0.35.1 打磨与捕获修复：① Stop hook 偶发 `spawnSync node.exe ETIMEDOUT` 的根因修复——`dispatch.mjs` 的 `readStdin()` 改为空闲 1.5 秒兜底结束并销毁 stdin（宿主 hook runner 偶发写完 JSON 不关闭 stdin 时不再等到 30 秒超时），新增回归测试；② 下拉菜单不被 header/`card` 裁剪（`overflow: visible` + header z-index），关闭也带动画（class 切换 + `visibility/opacity/transform` 过渡，与箭头同步），菜单打开/回收均平滑；③ 表单瓦片内控件去双层边框（瓦片 `:focus-within` 高亮），`.form-grid` 顶对齐不再拉伸留白；④ 开关支持鼠标拖动切换（pointer 拖动滑块跟随，松手按过半判定，点击仍正常，键盘 Space 不变）；⑤ 捕获：分类展开状态按 `data-cap-key` 记忆、轮询重建后不自动收起；消息改为顶层独立分类（`Prompt #1 · user` 等）；截断导致 JSON 解析失败时给出提示并默认展开原始文本；单条正文上限默认 4→8 MiB、可配到 32 MiB、内存预算 256→512 MiB。全量 69/69、Relay 22/22。

## 0.35.0

0.35.0 Dashboard 控件与备份增强：原生 `<select>` 全部替换为自定义下拉组件（按钮 + `role=listbox` 菜单，键盘上下/Enter/Esc/Tab、点击外部关闭、空间不足向上翻转、选中项 ✓ 标记；箭头旋转与菜单展开同用 `--dur .2s` 同步；页头语言、配置界面语言、Relay format 自动升级）；`<input type="number">` 隐藏系统步进器并换为自定义 ▲▼ 步进按钮（stepUp/stepDown、禁用态同步）；自定义滚动条（`scrollbar-width/color` + WebKit 伪元素，亮暗适配）；备份每个条目新增「差异」按钮：`POST /__cc_purge/api/backup/diff` 对比快照与当前 `config.json`/提示词/凭据无关状态文件（新增 `cc/src/diff.mjs` 有界 LCS 行级 diff：公共前后缀裁剪、超大矩阵粗粒度回退、2 行上下文压缩、行数/操作数/行长上限），在备份条目内部展开，按文件显示 相同/已修改/仅当前/仅备份 徽标、+/- 计数与着色行（审计 `backup.diff`）；捕获详情：正文按 System prompt / 工具定义 / 消息 / 其他参数 / 原始 JSON 分类折叠（消息逐条折叠、工具逐个折叠），轮询无变化时跳过重绘、重建时保留窗口与详情滚动位置且非新展开不加动画；`html { overflow-y: scroll; scrollbar-gutter: stable }` 与 `body { overflow-x: clip }` 修复切换标签页时页面左右平移；动画时长统一 token（`--dur`）。捕获上限调大：默认单条正文 512 KiB→4 MiB，可配 4096..16 MiB，内存预算 64→256 MiB（UI 默认值与上限同步）。全量 68/68、Relay 22/22。

## 0.34.1

0.34.1 Dashboard 细节修复与动画补齐：修复 `inputOf` 文本类型遗漏导致 Relay 输入框未命中样式（并把 `textarea` 错设 `type` 的异常修掉，`load()` 失败时改为 `console.error` 便于排查）；插件技能清单从插件状态卡片移出为独立可折叠卡片（滚动网格布局，不再把概览卡片撑得过高），概览网格 `align-items:start`；配置/Relay 表单统一为圆角瓦片式字段，复选框改为带过渡动画的开关；`select` 自定义箭头与外观、修复 `input:not([type])` 样式；技能编辑器与捕获详情改为「条目内展开」：点「编辑」在该技能行下方展开内联编辑器（新建技能在列表顶部内联展开），点「查看」在该捕获条目内部展开详情（含下载 JSON/关闭详情，Esc 收起），不再跳到列表底部；保存技能后自动滚动定位到刚创建/更新的技能行并高亮闪烁并防重复提交；补齐动画（面板切换、toast 弹出、折叠箭头旋转与内容渐入、卡片/按钮/开关/输入框悬停与按压、技能行高亮、`prefers-reduced-motion` 降级）；修复资源抽取遗留的三处 `\\n` 字面量转义（技能模板换行、diff 换行、列表分隔正则）。全量 67/67、Relay 22/22。

## 0.34.0

0.34.0 Dashboard 控制台重构 + Relay route 增删：`dashboard.mjs` 的 CSS 与客户端 JS 拆到 `cc/src/dashboard-assets/{dashboard.css,dashboard.js}`（渲染时读取内联，仍是零依赖单响应）；页面改为**标签页导航**（概览 / 配置 / Relay / 备份 / 技能 / 审计 / 维护 / 捕获 / 管理员，URL `#hash` 记忆，粘性标签栏，移动端适配），各管理标签页在未解锁时显示锁定提示与「去解锁」按钮，解锁后切换为编辑面板；成功/失败提示改为右下角 toast（同时保留页内 notice）；头部新增语言下拉（`?lang=` 即时切换）；`POST /__cc_purge/api/relay` 新增 `addRoutes`（名称/upstream/format 等，重名 400）与 `removeRoutes`（删除最后一条 400），Relay 页新增「新增 route」卡片与每条 route 的「删除」按钮（写入后热重载）；新增 23 个翻译键（`dash.tab.*`、`dash.route.*`、`dash.admin.*` 等）。headless Edge CDP 真实交互冒烟：解锁 → 切标签 → 新增 route 写盘 → 删除 → 配置 26 字段含 locale，无 JS 异常。全量 67/67、Relay 22/22。

## 0.33.3

0.33.3 翻译键缩短：49 个由整句英文自动生成的超长 `dash.*` 键（最长 289 字符）改为简短命名空间键（如 `dash.capture.intro`、`dash.admin.lockedIntro`、`dash.relay.settingsHint`、`dash.footer.bindNote`），`dashboard.mjs` 与 `zh-CN.json`/`en.json` 同步重命名；现在所有翻译键 ≤35 字符，`CLAUDE.md` 的 i18n 约定补充“键名保持简短、不要用整句派生”。全量 67/67、Relay 22/22。

## 0.33.2

0.33.2 Dashboard「管理员控制」面板重做样式：管理员卡片不再随悬停位移；锁定态改为带边框的解锁面板（描述 + 同行输入框/解锁按钮 + 虚线密钥提示框）；解锁态顶部为粘性工具栏（角色/权限胶囊 + 锁定按钮 + 全局消息），下方 8 个管理分区统一为圆角折叠卡片（自定义旋转箭头、展开强调色边框与阴影、内容统一留白、提示文字 `.hint` 统一样式）；补齐 `select`（界面语言下拉）与复选框的样式。仅 CSS/HTML 结构调整，所有元素 ID 与 JS 行为不变。全量 67/67、Relay 22/22。

## 0.33.1

0.33.1 i18n 本地化（Dashboard）：`src/dashboard.mjs` 的 `DASHBOARD_HTML` 改为 `dashboardHtml({ t, client, locale })` 模板函数——静态 HTML 走服务端 `${t("dash.…")}`，内嵌脚本注入当前语言 `I18N` 字典与客户端 `T(key)`，276 条中文字面量（205 JS + 71 HTML）全部改为语义翻译键 `dash.*`；新增 `dashboardLocale()` 按 `?lang=` > 配置 `locale` > `Accept-Language` > `CC_PURGE_LANG`/系统 > 兜底 `en` 选择请求语言，`sendDashboardHtml(res, { locale })` 按语言渲染；配置表单新增「界面语言」下拉（选项来自 `cc/locales/*.json` 动态发现），`locale` 加入 `EDITABLE_CONFIG_KEYS`；快照新增 `plugin.locales` 与 `config.locale`。测试断言英文 Dashboard 无残余中文、`?lang=`/Accept-Language/配置 locale 优先级与 `plugin.locales`。全量 67/67、Relay 22/22。

## 0.33.0

0.33.0 i18n 本地化（CLI）：新增 `cc/src/i18n.mjs` 与 `cc/locales/{zh-CN,en}.json`，语言列表从 `cc/locales/*.json` 动态发现（不写死语言数量，新增语言只需加文件；缺失键回退兜底语言包再回退键名）。CLI `cc-purge` 与 `relay` 子命令、DSH 导入报告的全部中文文案改用语义翻译键（`help.*`、`status.*`、`relay.*`、`import.*` 等 190 处），新增全局 `--lang <code>`，语言优先级 `--lang` > `CC_PURGE_LANG` > 配置 `locale` > `LC_ALL/LC_MESSAGES/LANG` > 系统语言 > 兜底 `en`；配置新增 `locale`（默认 `auto`，校验走动态语言列表）；`tune set` 不再吞掉校验提醒。新增 i18n 内核单测、键完整性测试与 CLI 语言切换测试。全量 66/66、Relay 22/22。

## 0.32.8

0.32.8 Dashboard 可编辑 Relay 全部配置字段：全局 `timeoutMs`、`listen.port`（host 固定 127.0.0.1；改端口保存后需 `relay restart`，响应 `restartRequired: true`），每条 route 的 `upstream`、`format`、`rewrite.appendSystemText`、`shadow.enabled/reasoningPrefixChars`、`earlyRetry.enabled/maxRetries/reasoningPrefixChars/maxBufferBytes` 与 `transforms`；除端口外保存即热重载。`POST /__cc_purge/api/relay` 接受上述字段与 `timeoutMs`/`listen`，校验仍走 `normalizeRelayConfig`；认证管理员快照新增 `routeRewrites` 以回填 rewrite 原文（未认证/只读快照仍只显示启用与字符数）。同步轮询改为每 15 分钟（`cron: "*/15 * * * *"`）。全量 63/63、Relay 22/22。

## 0.32.7

0.32.7 Dashboard 提示词预算展示与配置覆盖补齐：插件卡片显示提示词注入预算（总量 / 上限字符、百分比进度条、分片数、各层字符与是否自定义；≥80% 为“接近上限”、超出 6 分片预算被截断为“超限”，只含尺寸不含正文）；配置表单补上 `filters.excludeSessions`（此前仅后端缺）与 `diagnostics.verbose`（此前仅表单缺），插件配置项现与 `EDITABLE_CONFIG_KEYS` 完全一致。全量 63/63、Relay 22/22。

## 0.32.6

0.32.6 二审修正：hooks 超时 5s→30s（系统忙时 Stop hook 偶发 `spawnSync ... ETIMEDOUT`；hook 本身 ~70ms）；`prompt.compose` 不再用 `filters.agents` 做 fail-closed（compose 事件没有 agent 身份，agents 白名单只作用于 SubagentStart hooks，避免误伤主会话）；`relay doctor` 的上游状态检查改名 `upstream-status:<route>`（不与既有 `upstream:<route>` 重名），wrapper 新鲜度比对接受 `%` 转义路径；earlyRetry 超时回归测试改走真实 timeout 路径；版本一致性测试覆盖 11 个落点；文档口径修正（`http_<status>`、日期等）。

## 0.32.5

0.32.5 版本号工具：新增 `cc/scripts/bump-version.mjs <x.y.z>`（`npm --prefix cc run version:bump -- <x.y.z>`）一次同步 7 个代码落点（8 处：plugin.json / marketplace.json / cc/package.json / constants.mjs / register.js MOD_VERSION / integration-smoke.mjs ×2 / cli.test.mjs）+ README.md、README.zh-CN.md 的当前版本行 + docs/VERIFICATION 版本行（共 11 个替换点）；带漂移检测（计数不符即拒绝）、`--dry-run`、`--force`。新增版本一致性测试。全量 62/62、Relay 22/22。

## 0.32.4

0.32.4 上游故障健壮性：修复 `earlyRetry` 在收到响应后上游连接中断时的 `ReferenceError` 崩溃（`released` 作用域）；Relay 的 http(s) 请求改用自带 Agent（`timeout = timeoutMs`），不再受 Node 全局 Agent 5s 空闲超时影响；新增上游状态 `stats.upstream`（`lastStatus` / `lastError` / `consecutiveFailures` / `lastOkAt` / `lastErrorAt`，按 route 记录 5xx / timeout / 连接错误），在 `/health`、Dashboard 与 `relay doctor`（`upstream-status:<route>` 检查，异常为 warning）可见。全量 61/61、Relay 22/22。

## 0.32.3

0.32.3 审查修正：`/__cc_purge/health` 与 `/r/*` 增加 loopback Host 校验（`/r/*` 另加同源 Origin）；`earlyRetry` 释放后 shadow 统计继续覆盖整条流；config 读取错误改 fail-closed（`loadConfig` / DSH 导入 / Mod）；`prompt.compose` 遵守 `filters.excludeSessions`（`filters.agents` 是子代理白名单，仅 SubagentStart hooks 生效）；`import-dsh` 拒绝未知选项、缺值报错；Windows 自启 `.vbs` 用 UTF-16LE+BOM、`.cmd` 加 `chcp 65001`；user-skills 不再从项目 state root 反推；请求捕获查询参数脱敏补 `passwd/cookie/session/jwt`；Mod 临时文件清扫改为每次会话开始；`relay help` 文案更新。全量 59/59、Relay 20/20。

## 0.32.2

0.32.2 earlyRetry 流式提前放行：开启 `earlyRetry` 的 route 在 thinking 超过 `reasoningPrefixChars + 64` 且未命中推理拒答规则后立即释放缓冲并转为流式直通（此前要等第一段可见 text/tool 才放行，长 thinking 期间客户端收不到字节、CC 的 Token 计数不动）；早停重试判定不变（规则只看前缀窗口）。

## 0.32.1

0.32.1 Mod 心跳临时文件清理：`publishModStatus` / `markNativeReady` 的原子写在 rename 失败时先删除自己刚写的 `.tmp` 再回退直写；每次会话开始（`session.start`）扫描一次状态根，清掉被中断写入遗留的 `.mod-status.*.tmp` 与 `.native-auto-ready.*.tmp`，其它文件不受影响。

## 0.32.0

0.32.0 真实请求捕获（仅 admin、默认关闭、仅内存）：Dashboard 管理员区可短暂开启调试捕获，查看 Claude Code 发出的请求与 Relay 改写后发往上游的请求体；认证类请求头和敏感查询参数自动脱敏，正文不自动脱敏。支持 TTL、条数、单条正文上限和 64 MiB 内存预算；关闭、过期或 Relay 重启立即清空，不写磁盘/日志/health/只读快照，operator/viewer 无权访问。另修复 Dashboard 备份与审计时间戳显示：存储仍为 UTC ISO，界面按浏览器本地时区并附 UTC 偏移显示。

## 0.31.0

0.31.0 Relay 请求变换引擎：为 route 增加 opt-in `transforms`，支持 `system.prepend/append/replaceSections`、`tools.remove/descriptionNotes`、`when.models/paths` 条件匹配；仅 Anthropic、仅改写模型可见的 system/tools，不修改认证头、messages、宿主权限或本地工具执行。支持 `--transforms-file` CLI 导入、Dashboard 管理员 JSON 编辑、只读摘要脱敏和 health 统计（requests/applied/skipped/system/tools/notes），默认关闭，未配置 route 仍透明。

## 0.30.0

0.30.0 完整用户技能管理：Dashboard 管理员区可管理 `CLAUDE_CONFIG_DIR/skills`（未设置时 `~/.claude/skills`）顶层用户技能，支持查看、新建、编辑、删除；编辑/删除前备份到状态目录 `skill-backups`，符号链接技能只读，新增 `writeSkills` 权限（admin/operator，viewer 不可写）。插件自带技能仍只读。稳定启动器现在优先读取 `CLAUDE_CONFIG_DIR` 中的已安装插件元数据，兼容自定义 Claude Code 安装配置目录。

## 0.29.0

0.29.0 起增加只读技能清单：`cc-purge skills [--json]` 与 Dashboard 插件卡片列出插件 manifest 声明的技能名称/描述（不含 SKILL.md 正文或资源）；补充 `docs/DSH-FEATURE-EQUIVALENTS.zh-CN.md`，逐项评估 DSH 专属功能的 CC-Purge 等价实现、Claude Code 宿主边界与暂不移植原因。Compaction guard 的 PreCompact/PostCompact 行为增加了多片提示词重载提示测试。

## 0.28.0

0.28.0 起管理员权限分级：`admin` 全权（含安全重启）、`operator` 可配置/备份/自检但不能重启、`viewer` 只读管理员数据；分别使用 `dashboard-admin.key`、`dashboard-operator.key`、`dashboard-viewer.key`，`--role` 查看/轮换对应令牌，轮换只作废该角色会话。审计记录增加角色，管理员界面显示角色/权限并按权限隐藏写控件，审计支持按动作/角色/字段/备份 ID 实时筛选。

## 0.27.0

0.27.0 起 Dashboard 备份管理完善：支持下载经过 SHA-256 校验的 JSON 备份包、删除指定备份、配置保留策略（最近 1..500 份、自动清理开关）和手动清理。配置保存、Dashboard 备份创建/恢复会按策略自动清理，并保护本轮备份/恢复安全备份不被误删；删除前后做 ID/路径/非真实目录校验。

## 0.26.0

0.26.0 起 Dashboard 管理员区可运行 `relay doctor` 自检和安全重启 Relay：重启仅允许 PID 记录指向当前 relay 的后台实例，先返回 202 再由当前 CLI 执行 `relay restart`；管理员会话随进程重启失效，需要重新解锁。共享自检模块同时服务 CLI 与 Dashboard，不会在前台误杀陌生进程。

## 0.25.0

0.25.0：真实 `tool_use` E2E 已验证 `denyTools` 与 `hideTools` 的调用拒绝路径（Bash 标记文件未执行、错误 tool_result 回传模型）；Dashboard 管理员编辑区增加实时 diff 预览，仅发送实际改动的配置字段。管理员写入审计、密钥轮换和稳定启动器保持可用。

## 0.24.0

0.24.0 起启动器改进：`launcher install` 支持 `--bin-dir DIR` 与 `--add-to-path`，会把指定的稳定 `bin` 目录写入 Windows 用户 PATH（`HKCU\Environment`），并在状态目录备份旧用户 PATH；不再自动写 WindowsApps shim，且会清理旧版带本工具标记的 WindowsApps shim。生成的启动器优先 `node` from PATH，安装时 Node 路径只在 `node` 缺失时回退。新 PATH 需要打开新终端生效。

## 0.23.0

0.23.0 起：`cc-purge launcher install` 解决“版本目录变化/不在 PATH”问题；`relay dashboard --rotate-token` 轮换管理员密钥并立即使旧会话失效；管理员写入会记录审计（时间、动作、字段名、结果，不含值/密钥），并显示在 Dashboard。`cc-purge launcher status/remove`、`--no-path`、`--force` 可用。

## 0.22.0

0.22.0 起 Dashboard 支持安全的管理员写入：`relay dashboard --show-token` 读取本地生成的 `dashboard-admin.key`；页面输入密钥后获得 HttpOnly + SameSite=Strict 会话 Cookie，写请求还必须带同源自定义头并通过 loopback Host/Origin 校验。解锁后可结构化编辑插件注入/native/turnShadow/工具规则等字段、切换 Relay route 的 shadow/earlyRetry、创建与恢复备份。每次配置保存前自动备份，mtime 冲突检测防止覆盖外部修改；写入端点不会暴露 token、system 追加正文或工具参数。

## 0.21.0

0.21.0 起 relay 提供本地浏览器控制台：`relay dashboard [--open]` 打开 `http://127.0.0.1:<port>/__cc_purge/dashboard`。现代卡片式页面展示插件/Mod 状态、native/fallback readiness、Relay 计数、脱敏配置和 Mod 计数心跳；默认只读、校验 loopback Host、CSP 禁止外部资源。配置展示不包含 system 追加正文、toolNotes 文本、token、会话 ID 或原始对话内容。

## 0.20.0

0.20.0 起可选工具规则覆盖官方三处：`mod.denyTools` 经 `tool.check` 追加 deny（绝不授予 allow/ask）；`mod.hideTools` 经 `tool.offer` 从模型工具列表隐藏匹配工具并拒绝其调用；`mod.toolNotes`（pattern→文本）经 `tool.describe` 在匹配工具描述末尾追加说明。默认全部为空。offer 只能把 true 改为 false，describe 保留引擎的 `isDeferred` 与缓存策略，不主动 `breakPromptCache`；配置中途变更可能需新会话/新线程或 compaction 才完全生效。规则只收紧可见性或补充说明，不改工具输入输出，也不覆盖托管/企业拒绝。

## 0.19.0

0.19.0 起 `/mod-panel` 打开官方原生 `Pane`（`$.ui.open` + `ui.render` 的 `Pane` 组件），显示注入模式、native/fallback/readiness、工具计数、turn shadow 计数与 denyTools，带原生 Refresh/Close 按钮；Tab 聚焦面板，`r` 刷新、`c` 关闭。无头模式没有可放置 surface 时明确提示并回退 `/mod-status` 文本。面板是只读状态视图，不从状态行直接点击打开，也不显示或保存 reasoning/text/tool 参数原文。

## 0.18.0

0.18.0 SSE 早停重试（opt-in `route.earlyRetry` / CLI `--early-retry`）：仅处理 Anthropic 编码 SSE；缓冲至可见 text/tool 出现，若此前 thinking 命中 reasoning 拒答规则则中止并重试（默认最多 1 次，`system` 追加固定纠正指令），达到上限返回最终原始响应；出现可见内容、上游错误事件或超过 `maxBufferBytes` 后透明直通、不再中止。`/health.stats` 增加 earlyRetry 计数；不记录 body/header/token。测试 43/43。

## 0.17.0

0.17.0 native 自动回退（opt-in `mod.nativeFallback`）：仅在 `nativePrompt=true` 且 `filters.models` 为空时生效。Node hooks 在 readiness 缺失/过期时注入并写会话 marker；Mod 实际观察到 `prompt.compose` 后才刷新 5 分钟 readiness 心跳，后续会话才切到 native，且发现本会话 marker 时不重复注入。心跳过期后下次 SessionStart 自动回到 hooks；模型过滤存在时自动禁用回退。单测 41/41、隔离真实 Claude smoke 38/38。

## 0.16.0

0.16.0 native 注入可观测：Mod 在 `prompt.compose` 真正进入时记录 `observed`，文本实际追加到 system sections 时记录 `injected`（只存布尔值，新 `session.start` 重置），状态行与 `/mod-status` 显示 observed/injected，用于识别 Guard 抑制 hook 或模型未应用；此时尚无自动回退。单测 40/40、隔离 smoke 30/30。

## 0.15.0

0.15.0 状态行细化：交互状态显示注入模式、工具计数、启用时的 `turn.step` steps/reasoning hits、deny 规则数量；每个 `turn.step` 完成后刷新，不保存或显示原文；无头 `-p` 不绘制 UI。单测 40/40。

## 0.14.0

0.14.0 可选工具规则 `mod.denyTools`：默认 `[]`，支持精确名与 `*` 通配；仅通过 Mod `tool.check` 追加 deny（托管/企业规则仍先执行），绝不授予 allow/ask、不改工具输入/输出；`/mod-status` 显示规则。单测 40/40。

## 0.13.0

0.13.0 脱敏评估：新增 `cc/src/evaluation.mjs` 与 `cc-purge evaluate <samples.json> [--json]`，按注入模式汇报 explicitRefusal/thin/substantive 表面率、平均字符数/工具调用数/耗时；不回显原文，也不是正确性评分。单测 40/40。

## 0.12.0

0.12.0 Mod `turn.step` 影子：opt-in `mod.turnShadow`，异步生成器原样 yield 每个 text/thinking/tool/input chunk，只把 steps/chars/tool blocks/reasoning refusal hits 累计到 `$.store` 与 `/mod-status`，不保存原文、不改写、不阻断；隔离真实 Claude CLI smoke 29/29。

## 0.11.0

0.11.0 版本可观测与受控重启：`/health` 增加 `relayVersion` 与 `pid`；`relay restart --if-updated` 在版本一致且自启包装新鲜时 no-op，版本或包装过期才停旧起新；后台启动自动刷新已注册的 Startup 包装，避免写死旧版本路径。没有无条件的文件监控自动重启。

## 0.10.0

0.10.0 Relay 配置热重载：后台 `relay serve` 监听 `relay.json`（400ms），重载前先经 `normalizeRelayConfig` 校验；非法配置或修改 `listen.host/port` 时拒绝并保留旧路由；合法时原子替换内存配置，后续请求立即生效、在途流不中断。`relay route add/remove` 返回 `hotReload:true`、`restartRequired:false`。

## 0.9.0

0.9.0 多 route：`relay route list/add/remove` 管理同一 `config.listen` 下的多个转发路径；`add` 保留各自 format/system 追加/shadow，需显式 `--force` 才覆盖；不能删除最后一条 route；修改后报告 `restartRequired`。测试 39/39。

## 0.8.0

0.8.0 `relay doctor` 自检：检查配置、health、PID、日志可写、shadow stats、upstream loopback 与 Startup 包装版本；可选自启缺失为 WARN，包装过期 FAIL。测试 38/38。

## 0.7.0

0.7.0 被动 SSE 影子观测：新增 `cc/src/sse-shadow.mjs`，通过 Transform 旁路读取 Anthropic SSE 并原字节转发；只统计 thinking/text/tool 事件与拒答规则命中，health stats 仅聚合计数；测试覆盖跨 UTF-8 多字节边界切分、推理拒答与 tool use 命中、敏感 sentinel 不进入 health/log。测试 38/38。

## 0.6.1

0.6.1 自启位置修正：改用当前用户 Startup 文件夹而非全机位置。

## 0.6.0

0.6.0 后台 Relay 守护与登录自启：新增后台 `relay serve` 守护、PID 记录与日志文件、Startup 隐藏启动包装（`.cmd`/`.vbs`），以及对应的 `relay` 子命令。

## 0.5.0

0.5.0 Relay CLI（opt-in）：loopback-only HTTP relay，提供 `relay init/status/serve`、Anthropic system 追加改写、透明流式透传、`/health` 端点、不记录凭据日志；CLI 输出应填进 CCSwitch 的 provider Base URL，不改 `settings.json` 或 CCSwitch DB。首版不含 SSE 响应改写与早停重试；新增 4 个 relay 测试。

## 0.4.0

0.4.0 源码对齐与默认提示词移植：从受版本控制的上游 `lib/asset-table.js` 经 `openSlot()` 导出默认 `main`/`protocol`（与 DSH 抓包 `system[0]` 一致），`boost` 采用上游 `BOOST_TEXT` 原文仅改标签；移植上游 v1.9.12 的 delivered-copy/reasoning 拒答分类器与 `text_after_retry` 审计；settings hook 提示词包扩为 5 个分片；新增 `cc/scripts/sync-upstream-default-prompt.mjs`。

## 0.3.1

0.3.1 用户级配置回退：状态根解析顺序改为 `CC_PURGE_HOME` → 存在的项目 `.claude/cc-purge/config.json` → 存在的用户级 `~/.claude/cc-purge/config.json` → 项目默认；Mod 侧镜像同一逻辑；项目配置损坏时 fail-closed，不静默回退到用户级配置。

## 0.3.0

0.3.0 切换为上游英文提示词：`boost` 使用上游 `BOOST_TEXT` 原文仅改标签，拒答 `RETRY_NUDGE`/`FRAME_NUDGE`/`DECOMPOSE_NUDGE` 恢复上游英文原文；`main` 采用上游 `STRONG_INTRO` 英文强指令并补充英文交付纪律及「按用户当前语言回答」规则；`protocol` 为英文能力约定；重新生成 `cc/src/builtin-prompts.mjs`。

## 0.2.0

0.2.0 混合 Mod（插件首个仓库提交，2026-12-27）：新增官方进程内 Mod `cc/hooks/mod/register.js`，由 `hooks.json` 的 `modules` 加载；`prompt.compose` 原生系统提示词注入（opt-in `mod.nativePrompt`，默认仍走 settings hooks）、`tool.call` 被动观察与计数、本地 `/mod-status` 命令（不启动模型回合）、交互状态行；加入持久安装用的 `.claude-plugin/marketplace.json`；隔离真实 Claude Code 联调 27/27。

## 0.1.0

0.1.0 初始移植（2026-12-26，0.2.0 之前的首个里程碑）：基于 MIT 许可把 DSH Purge 的可移植能力实现为 Claude Code 原生 settings-hooks 插件——分层提示词注入 `main`/`boost`/`protocol`（可单独开关、支持个人提示词覆盖）、自动编号分片注入（每片 ≤ 9,000 字符，低于 Claude Code 单 Hook `additionalContext` 10,000 字符上限）、`SessionStart`/`SubagentStart`/`PostToolUse` 会话生命周期、`Stop` Hook 有界拒答续写（当时最多 3 次：正常继续 → 引导式续写 → 最小可交付）、模型/代理通配过滤、一次性探针、项目本地 JSON 配置与 `status`/`doctor`（原子写、坏配置失败关闭）、带 SHA-256 的备份/恢复、只读 DSH 设置导入、23 个红队 Claude Skills 与 `/cc-purge:*` 斜杠命令模板；零第三方运行时依赖，不修改宿主。
