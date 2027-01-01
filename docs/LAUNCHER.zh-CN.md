# CC-Purge 稳定启动器（0.24.0）

问题：Claude Code 把插件安装到带版本号的缓存目录，例如：

```text
C:\Users\<you>\.claude\plugins\cache\cc-purge\cc-purge\0.24.0\cc\bin\cc-purge.mjs
```

每次插件升级版本号都会变化，而且该目录通常不在 `PATH` 中。直接把版本路径写成环境变量或快捷方式，下次升级后就会失效。

## 安装（指定稳定 bin 目录并写入用户 PATH）

当前版本 CLI 可执行时，运行一次：

```powershell
node "<当前插件目录>\cc\bin\cc-purge.mjs" launcher install `
  --bin-dir "D:\AGENTS\Claude Code\claude-code-config\cc-purge\bin" `
  --add-to-path
```

示例（当前 0.24.0）：

```powershell
node "C:\Users\<you>\.claude\plugins\cache\cc-purge\cc-purge\0.24.0\cc\bin\cc-purge.mjs" launcher install `
  --bin-dir "D:\AGENTS\Claude Code\claude-code-config\cc-purge\bin" `
  --add-to-path
```

`--bin-dir` 必须是实际路径；如果状态目录是指向别处的 junction，`launcher install` 默认会尝试用 `realpath` 解析真实目录。本机推荐直接指定 D: 下的真实目录。

安装器在 `bin` 目录写入：

```text
cc-purge-runner.mjs
plugin-locator.mjs
cc-purge.cmd
cc-purge.ps1
cc-purge
```

`--add-to-path` 会：

- 读取 Windows 当前用户 PATH（`HKCU\Environment`）；
- 若稳定 bin 目录尚未加入，则追加到**用户 PATH**；
- 写入前把原用户 PATH 备份到状态根目录的 `launcher-user-path-backup.txt`；
- 不修改系统 PATH，不需要管理员权限；
- 需要**打开新的终端**才能继承新的 PATH。

不指定 `--add-to-path` 时不会修改 PATH。`--no-path` 仍可用于显式禁止路径写入（兼容旧参数）。

## 升级后路径不变

启动器每次执行时：

1. 优先读取 `CLAUDE_CONFIG_DIR/plugins/installed_plugins.json`（未设置 `CLAUDE_CONFIG_DIR` 时使用 `~/.claude/plugins/installed_plugins.json`）中 `cc-purge@*` 的当前 `installPath` 与 `version`。
2. 验证当前版本 CLI 存在。
3. 元数据缺失或损坏时，回退扫描同一个 Claude 配置目录下的 `plugins/cache/cc-purge/cc-purge/*` 并按 semver 选择最高版本。
4. 将参数原样传给当前版本 CLI。

因此升级插件后无需重新安装启动器。测试中已在同一 runner 上模拟元数据从 0.22.0 切换到 0.23.0，成功解析到新版本。

## Node 路径策略

包装器优先使用 PATH 中的 `node`：

- `.cmd`：先 `where node`，找到则 `node <runner>`，找不到才回退安装时记录的 Node 路径。
- `.ps1`：`Get-Command node` 优先，缺失时回退。
- shell：`command -v node` 优先，缺失时回退。

安装时 Node 路径只作为回退，不是首选硬编码路径。如果未来 Node 安装位置改变且 PATH 中也没有 node，可重新执行一次 `launcher install` 更新回退路径。

## 使用

新终端中可以直接运行：

```powershell
cc-purge version
cc-purge launcher status
cc-purge relay dashboard --show-token
```

在 PATH 生效前，也可以直接使用稳定路径：

```powershell
"D:\AGENTS\Claude Code\claude-code-config\cc-purge\bin\cc-purge.cmd" version
```

## 旧 WindowsApps shim

0.23.0 之前安装器可能创建过：

```text
%LOCALAPPDATA%\Microsoft\WindowsApps\cc-purge.cmd
```

0.24.0 不再向 WindowsApps 安装 shim；执行新的 `launcher install` 时，如果发现该文件带 `CC-PURGE MANAGED LAUNCHER` 标记，会将其移除。非本工具管理的同名文件不会动。

## 状态与移除

```powershell
cc-purge launcher status
cc-purge launcher status --bin-dir "D:\AGENTS\Claude Code\claude-code-config\cc-purge\bin"
cc-purge launcher remove --bin-dir "D:\AGENTS\Claude Code\claude-code-config\cc-purge\bin"
```

- `status` 显示：稳定启动器是否存在、当前进程 PATH 是否包含、Windows 用户 PATH 是否包含、解析到的插件版本/安装路径。
- `remove` 只删除该 `bin` 目录内的固定启动器文件，不递归删除目录，也不自动修改 PATH。需要移除 PATH 条目时请手动从用户 PATH 删除对应 `bin` 路径。
- 不会修改注册表设置以外的环境配置；Windows 用户 PATH 更新使用 `HKCU\Environment` 对应的用户环境变量 API，不修改系统 PATH。

## 限制

- `--add-to-path` 自动更新用户 PATH 目前仅支持 Windows；POSIX 系统会自动安装固定文件，但需要用户自行把 `bin` 目录加入 PATH。
- 通过 Windows 用户 PATH 修改后，当前已经打开的终端不会自动更新，必须打开新终端或手动把目录加入当前进程 PATH。
- runner 按 `installed_plugins.json` 中的当前安装路径解析；如果元数据缺失，则返回 cache 中最高 semver，可能与“当前启用版本”不同。
- 启动器本身不访问网络、不保存密钥；它只负责定位并启动当前 CC-Purge CLI。
