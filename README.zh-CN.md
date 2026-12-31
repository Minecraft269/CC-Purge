# CC-Purge（中文说明）

完整文档请看 [README.md](README.md)。核心信息：

- **定位**：基于 MIT 许可的 DSH Purge 移植的 Claude Code 原生插件，当前 `0.6.1`。v0.2 新增官方进程内 Mod 层（原生系统提示词 opt-in、tool.call 观察、`/mod-status`、状态行），默认仍由兼容的 settings hooks 注入。详见 README 的“混合 Mod（0.2.0 起）”。
- **不改宿主**：不修改 `claude.exe`、全局 `~/.claude/settings.json`、凭据或正在运行的会话。
- **可移植**：三层提示词注入、工具后强化、过滤、白名单、有界拒答重试、探针、状态、doctor、备份/恢复、只读 DSH 导入、23 个红队 Claude Skills。v0.4.0 `main` 精确采用上游源码解密出的完整 33,390 字符默认提示词；`boost`、`protocol` 与拒答文案来自上游 v1.9.12 公开源码，仅追加能力询问、实际工具/权限与 Stop Hook 机制必需的适配。续写顺序为 normal → frame → seed → decompose，默认最多 4 次。
- **不等价**：DSH 的 61 条宿主源码补丁、计划模式绕过、工具描述改写、内部上限、权限核心、服务端策略、DSH 更新器/桌面换包/控制台均不能通过官方插件接口移植。详见 [docs/PARITY.zh-CN.md](docs/PARITY.zh-CN.md)。
- **试用**：在仓库根目录执行 `claude --plugin-dir .`，或离线执行 `node cc\bin\cc-purge.mjs doctor`、`status`。
- **持久安装**：`claude plugin marketplace add Minecraft269/CC-Purge`，再 `claude plugin install cc-purge@cc-purge --scope user`；本地检出也可 `claude plugin install cc-purge@cc-purge --marketplace "<path-to-CC-Purge-checkout>" --scope user`。
- **状态位置**：项目 `.claude/cc-purge/`；测试只能用 `cc/.tmp/cc-purge-test-*` 沙箱。
- **上游更新**：保留 `upstream` 和基线记录，按 [docs/UPSTREAM-SYNC.zh-CN.md](docs/UPSTREAM-SYNC.zh-CN.md) 分类筛查、移植、验证，不直接合并 DSH 专用改动。
- **CI**：`CC-Purge checks` 运行插件全部 36 项测试；Fork 禁用了 8 个上游 DSH 专用工作流，保留 `Sync upstream`。
- **Relay（0.6.1）**：`cc-purge relay init --upstream ... --route ...` 生成 CCSwitch UI 要填的本地 Base URL；`relay start/stop/restart/status/logs/autostart` 支持后台常驻与当前用户 Startup 文件夹隐藏自启；不改被 CCSwitch 管理的 settings/DB，详见 [docs/RELAY.zh-CN.md](docs/RELAY.zh-CN.md)。
- **配置范围（0.3.1 起）**：项目本地 `config.json` 优先；没有项目配置时自动回退到用户级 `~/.claude/cc-purge/config.json`，无需依赖 Windows 用户环境变量被 Claude Code 进程继承。

开发前请读 [CLAUDE.md](CLAUDE.md) 中的路径安全硬规则。
