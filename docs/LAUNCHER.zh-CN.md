# CC-Purge 稳定启动器（0.23.0）

问题：Claude Code 把插件安装到带版本号的缓存目录，例如：

```text
C:\Users\<you>\.claude\plugins\cache\cc-purge\cc-purge\0.23.0\cc\bin\cc-purge.mjs
```

每次插件升级版本号都会变化，而且该目录通常不在 `PATH` 中。直接把这个路径写成环境变量或快捷方式，下次升级后就会失效。

## 一键安装稳定入口

在任意当前版本 CLI 可执行时运行一次：

```powershell
node "<当前插件目录>\cc\bin\cc-purge.mjs" launcher install
```

例如当前版本：

```powershell
node "C:\Users\<you>\.claude\plugins\cache\cc-purge\cc-purge\0.23.0\cc\bin\cc-purge.mjs" launcher install
```

安装器会在状态根目录（默认 `C:\Users\<you>\.claude\cc-purge`）的 `bin` 下写入：

```text
cc-purge-runner.mjs
plugin-locator.mjs
cc-purge.cmd
cc-purge.ps1
cc-purge
```

其中 `.cmd` / `.ps1` / shell 启动器只是调用固定位置的 `cc-purge-runner.mjs`。runner 每次执行时：

1. 读取 `~/.claude/plugins/installed_plugins.json` 中 `cc-purge@*` 的当前 `installPath` 与 `version`。
2. 验证 `cc\bin\cc-purge.mjs` 确实存在。
3. 如果元数据缺失或损坏，回退扫描 `~/.claude/plugins/cache/cc-purge/cc-purge/*` 并按 semver 选择最高版本。
4. 把其后的所有参数原样传给当前版本 CLI。

因此升级插件后，**不需要重新安装启动器**，也不写死版本号。

## 直接输入 `cc-purge`

安装器不会修改 `PATH` 或注册表。它只会在**已经存在于 PATH 且当前用户可写**的目录里放置一个引用固定 runner 的 shim：

- Windows：`%LOCALAPPDATA%\Microsoft\WindowsApps\cc-purge.cmd`
- POSIX：`$HOME/.local/bin/cc-purge` 或 `/usr/local/bin/cc-purge`（若在 PATH 且可写）

若找到一个可用的已有 PATH 目录，输出会显示类似：

```text
已无需改 PATH 的命令入口：C:\Users\<you>\AppData\Local\Microsoft\WindowsApps\cc-purge.cmd
```

之后直接运行：

```powershell
cc-purge version
cc-purge relay dashboard --show-token
```

如果找不到可写的 PATH 目录，仍可使用固定路径：

```powershell
C:\Users\<you>\.claude\cc-purge\bin\cc-purge.cmd version
```

## 状态与移除

```powershell
cc-purge launcher status
cc-purge launcher remove
```

- `status` 显示固定启动器是否存在、PATH shim 路径、当前解析到的插件版本和安装路径。
- `remove` 只移除带 `CC-PURGE MANAGED LAUNCHER` 标记的 shim 和状态目录 `bin` 内的固定启动器文件；不会递归删除其他文件，也不会修改 PATH。
- 不想自动安装 PATH shim 时用：

  ```powershell
  cc-purge launcher install --no-path
  ```

- 如果 PATH 目录内已有同名但非本工具管理的命令，默认拒绝覆盖；确认后可加 `--force`。

## 说明

- 当前版本升级后元数据会更新，runner 按元数据切换；如果元数据缺失，则退回到缓存中最高 semver，可能与“当前启用版本”不同。
- 启动器捕获安装时的 Node 可执行文件路径；如果 Node 安装位置改变，重新运行一次 `launcher install` 即可更新。
- 启动器本身不访问网络、不保存密钥；它只负责定位并启动当前 CC-Purge CLI。
- 该方案不依赖新增环境变量，也不修改系统或用户 PATH 配置。
