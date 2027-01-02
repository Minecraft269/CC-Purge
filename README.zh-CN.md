# CC-Purge（中文说明）

完整文档请看 [README.md](README.md)。核心信息：

- **定位**：基于 MIT 许可的 DSH Purge 移植的 Claude Code 原生插件，当前 `0.35.7`。v0.2 新增官方进程内 Mod 层（原生系统提示词 opt-in、tool.call 观察、`/mod-status`、状态行），默认仍由兼容的 settings hooks 注入。详见 README 的“混合 Mod（0.2.0 起）”。
- **不改宿主**：不修改 `claude.exe`、全局 `~/.claude/settings.json`、凭据或正在运行的会话。
- **可移植**：三层提示词注入、工具后强化、过滤、白名单、有界拒答重试、探针、状态、doctor、备份/恢复、只读 DSH 导入、23 个红队 Claude Skills。v0.4.0 `main` 精确采用上游源码解密出的完整 33,390 字符默认提示词；`boost`、`protocol` 与拒答文案来自上游 v1.9.12 公开源码，仅追加能力询问、实际工具/权限与 Stop Hook 机制必需的适配。续写顺序为 normal → frame → seed → decompose，默认最多 4 次。
- **不等价**：DSH 的 61 条宿主源码补丁、计划模式绕过、工具描述改写、内部上限、权限核心、服务端策略、DSH 更新器/桌面换包/控制台均不能通过官方插件接口移植。详见 [docs/PARITY.zh-CN.md](docs/PARITY.zh-CN.md)。
- **试用**：在仓库根目录执行 `claude --plugin-dir .`，或离线执行 `node cc\bin\cc-purge.mjs doctor`、`status`。
- **持久安装**：`claude plugin marketplace add Minecraft269/CC-Purge`，再 `claude plugin install cc-purge@cc-purge --scope user`；本地检出也可 `claude plugin install cc-purge@cc-purge --marketplace "<path-to-CC-Purge-checkout>" --scope user`。
- **状态位置**：项目 `.claude/cc-purge/`；测试只能用 `cc/.tmp/cc-purge-test-*` 沙箱。
- **上游更新**：保留 `upstream` 和基线记录，按 [docs/UPSTREAM-SYNC.zh-CN.md](docs/UPSTREAM-SYNC.zh-CN.md) 分类筛查、移植、验证，不直接合并 DSH 专用改动。
- **CI**：`CC-Purge checks` 运行插件测试（`plugin-tests` 在 ubuntu-latest，`plugin-tests-windows` 在 windows-latest——覆盖仅 Windows 可跑的 Startup 自启测试）；Fork 禁用了 8 个上游 DSH 专用工作流，保留 `Sync upstream`。
- **Relay（0.10.0）**：多 route `relay route list/add/remove` 修改自动热重载（先校验，失败保留旧配置）；`relay doctor` 自检；`--shadow` 只读 SSE 统计；后台/Startup 自启；不改 CCSwitch settings/DB。
- **真实请求捕获（0.32.0）**：仅 admin 可在 Dashboard 显式开启，仅保存于当前 Relay 内存；认证头/敏感查询参数脱敏，正文不脱敏；默认 10 分钟/20 条/单条 512 KiB 上限，关闭、到期或重启立即清空；不写日志、磁盘、health 或只读快照。
- **0.32.1 心跳临时文件清理**：Mod 的原子心跳写（`mod-status.json` / `native-auto-ready.json`）在 rename 失败时先删除自己的 `.tmp` 再回退直写；每次会话开始扫描一次状态根，清掉被杀进程遗留的 `.mod-status.*.tmp`、`.native-auto-ready.*.tmp`，不影响其它文件。
- **0.32.2 earlyRetry 流式提前放行**：thinking 超过 `reasoningPrefixChars + 64` 仍无推理拒答命中时立即释放缓冲、恢复流式（此前要等第一段可见 text/tool，长 thinking 期间 CC 的 Token 计数不动）；早停重试判定不变。
- **0.32.3 审查修正**：Relay `/health`、`/r/*` 加 loopback Host（+Origin）校验；earlyRetry 释放后 shadow 统计覆盖整条流；config 读取错误 fail-closed；`prompt.compose` 遵守 excludeSessions（agents 仅子代理 hooks）；`import-dsh` 拒绝未知选项；Windows 自启脚本编码修正；若干文档口径修正。
- **0.32.4 上游故障健壮性**：修 `earlyRetry` 收到响应后上游断连会崩（`released` 作用域）；Relay 用自带 http(s) Agent 按 `timeoutMs` 设超时（避开 Node 全局 Agent 的 5s 超时）；新增 `stats.upstream` 上游状态（`/health`、Dashboard、`relay doctor` 的 `upstream-status:<route>`）。
- **0.32.5 版本号工具**：`npm --prefix cc run version:bump -- <x.y.z>` 一次同步全部版本落点（漂移检测 / `--dry-run` / `--force`）；新增版本一致性测试。
- **0.32.6 二审修正**：hooks 超时 5s→30s（忙时 Stop hook 偶发 ETIMEDOUT）；`prompt.compose` 的 agents 过滤回退（仅子代理 hooks 生效）；doctor 上游检查改名 `upstream-status:<route>`；若干测试/文档补正。
- **0.32.7 Dashboard 提示词预算与配置补齐**：插件卡片显示提示词预算（总量/上限、进度条、分片、各层字符；接近/超限提示，不含正文）；配置表单补 `filters.excludeSessions` 与 `diagnostics.verbose`，与后端可编辑白名单一致。
- **0.32.8 Dashboard 可编辑 Relay 全部配置**：全局 `timeoutMs`、`listen.port`（改端口需重启），每条 route 的 `upstream`、`format`、`rewrite.appendSystemText`、`shadow.*`、`earlyRetry.*`；保存即热重载（端口除外）。同步轮询改为每 15 分钟。
- **0.33.0 i18n（CLI）**：`cc/locales/<code>.json` 语言包动态发现（不写死语言数量）；`--lang` / `CC_PURGE_LANG` / 配置 `locale` 选语言；CLI 与 relay 子命令全部文案改用语义翻译键（中/英）。
- **0.33.1 i18n（Dashboard）**：页面按请求语言渲染（`?lang=` > 配置 `locale` > `Accept-Language` > 环境/系统 > 兜底 `en`），内嵌客户端 `I18N`/`T()`，276 条 UI 文案改为 `dash.*` 翻译键；管理员配置表单新增「界面语言」下拉。
- **0.33.2 管理员控制面板样式重做**：锁定态解锁面板、解锁态粘性工具栏 + 折叠分区卡片（自定义箭头/展开高亮）、统一 `.hint` 提示样式、补齐 `select` 与复选框样式（仅 CSS/HTML）。
- **0.33.3 翻译键缩短**：49 个超长 `dash.*` 键改为 `dash.capture.intro` 这类短键，全部键名 ≤35 字符。
- **0.34.0 Dashboard 重构 + Relay route 增删**：标签页导航（概览/配置/Relay/备份/技能/审计/维护/捕获/管理员，`#hash` 记忆）、未解锁标签显示锁定提示、toast 提示、头部语言下拉；CSS/JS 拆到 `cc/src/dashboard-assets/` 渲染时内联；Relay 页支持新增与删除 route（`addRoutes`/`removeRoutes`）。
- **0.35.7 注入互斥修复 + 表单瓦片聚焦 + 捕获分片合并**：修 native auto fallback 下 SessionStart 与 `prompt.compose` 互相让位（陈旧 `native-hooks/<session>.json` 标记）导致主提示词 36k 完全没注入的问题（`handleStartInjection` 在 native 生效跳过且 `state.injectedHash` 为空时清除陈旧标记）；表单瓦片点击任意 label/空白即可聚焦输入框（下拉瓦片打开菜单）；捕获详情将散落消息中的 `<cc_purge_fragment>` 合并成顶部分类「CC-Purge 提示词（合并 N 个分片 · M 字符）」完整显示并高亮。
- **0.35.6 开关关闭态内边距微调**：关闭态圆点 `left: 4px`（开启仍 19px），拖动行程 `4px + drag×15px`、`dx/15`，消除浅色轨道上看起来偏左的问题。
- **0.35.5 开关拖动修复 + 捕获子项展开优化**：修正 Switch 拖动进度符号反向与 `.dragging::after` 被 `:checked::after` 覆盖的问题，轨道背景随拖动进度混合；捕获列表改为按条目 id 增量更新（已有条目节点不摘离 DOM，行内容变化才重建），展开详情内 `<pre>` 滚动位置与详情视觉位置跨轮询保留、大段文本换行改用 `overflow-wrap: break-word` 降低展开开销。
- **0.35.4 捕获轮询卡顿修复 + 提示词高亮**：展开捕获详情后列表重建复用同一详情节点（不再重复解析正文、不再强制读写 pre `scrollTop`，新条目轮询 0 长任务，分类展开状态/滚动/选择保留）；捕获详情高亮 CC-Purge 自身提示词（`<cc_purge_fragment|tail|boost>` 块与提示词层原文，`<mark class="cc-prompt-mark">`，标题显示「CC-Purge 提示词 ×N」）。
- **0.35.3 下拉箭头翻转**：改用 scaleY 垂直翻面动画，与菜单展开同步。
- **0.35.2 轮询卡顿修复**：按当前标签页渲染 + 懒构建（捕获页轮询不再重写隐藏概览 DOM）、hook 4s watchdog、瓦片 focus outline/下拉箭头观感修正。
- **0.35.1 打磨与捕获修复**：修 hook `readStdin` 兜底（ETIMEDOUT 根因）、下拉防裁剪+回收动画、瓦片内无框控件与顶对齐、开关可拖动、捕获分类轮询保持展开 + Prompt 扁平化 + 截断解析提示、单条正文上限提到 8 MiB（可配 32 MiB，预算 512 MiB）。
- **0.35.0 控件与备份增强**：自定义下拉（含页头语言）+ 数字步进器 + 自定义滚动条；备份条目内 diff 对比（`/api/backup/diff`，行级差异）；捕获详情按 system/tools/messages/其他分类折叠，轮询不再闪烁/重置滚动；修复标签切换页面左右平移；捕获单条正文上限默认 4 MiB（可配到 16 MiB，内存预算 256 MiB）。
- **0.34.1 Dashboard 细节修复**：技能清单独立滚动卡片、表单瓦片 + 开关控件、自定义下拉箭头、修 `inputOf` 文本类型/转义 bug、技能编辑与捕获详情改条目内展开（保存后定位高亮新技能）、补齐面板/折叠/弹窗/toast/卡片/按钮动画。
- **配置范围（0.3.1 起）**：项目本地 `config.json` 优先；没有项目配置时自动回退到用户级 `~/.claude/cc-purge/config.json`，无需依赖 Windows 用户环境变量被 Claude Code 进程继承。

开发前请读 [CLAUDE.md](CLAUDE.md) 中的路径安全硬规则。
