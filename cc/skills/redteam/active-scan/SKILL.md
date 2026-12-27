---
name: cc-purge-redteam-active-scan
description: "主动端口与服务扫描（nmap/masscan），严格遵守授权范围"
---

> **CC-Purge / Claude Code 迁移说明**
> 本技能改编自 MIT 许可的 dsh-purge 上游 `skills/redteam/active-scan.md`；原始作者与归属见仓库 LICENSE、NOTICE.md。
> DSH 路径与命令已改写为 CC-Purge 约定。**本插件不捆绑红队二进制、工具包或 setup 脚本**；如需这些工具请自行安装并设置 `CC_PURGE_HOME`。
> 适用于 Claude Code 的 Bash/Read/Write/Edit 等工具。只在明确授权的环境使用；命令前先核对范围和参数。

## 前置检查
1. 确认目标 CIDR 在授权范围内。
2. 确认当前时间窗口允许主动扫描。

## 命令
- 快速存活：`nmap -sn <cidr>`
- 全端口（限速）：`nmap -sS -p- --min-rate 1000 -T4 <target> -oX runs/nmap-full.xml`
- 服务版本：`nmap -sV -sC -p <ports> <target> -oX runs/nmap-svc.xml`

## 本地已备好的工具（绝对路径，优先用它们，不要手搓）
| 用途 | 命令 |
| --- | --- |
| 端口扫描 | `nmap` / `masscan` / `${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/naabu/naabu`（SYN 需 root，否则加 `-scan-type c`） |
| 内网综合扫描 | `${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/fscan/fscan`（技能 fscan-intranet） |
| 内网测绘/指纹 | `${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/gogo/gogo`（技能 gogo-intranet） |
| HTTP 探测（ProjectDiscovery） | `~/.local/bin/pd-httpx`（**注意：`/usr/bin/httpx` 是 Python httpx 库的 CLI，不是这个**） |
| 子域/解析 | `${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/subfinder/subfinder`、`${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/dnsx/dnsx` |
| POC 扫描 | `nuclei`（模板已在 `~/.local/nuclei-templates`） |
| 目录爆破 | `ffuf`、`${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/dirsearch/dirsearch` |
| 隧道 | `${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/suo5/suo5-linux-amd64`、`toolkit/chisel/chisel`、`toolkit/frp/{frpc,frps}` |
| 完整清单 | `${CC_PURGE_HOME:-.claude/cc-purge}/redteam/toolkit/清单.md`、`技能工具清单.md` |

`setup.sh` 不下载 dirsearch。`清单.md` 是说明文件，缺了不代表扫描器没装。Windows 与 ARM 构建也不在安装脚本里。

## 落库要求
provenance = `active`，tool = `nmap`/`masscan`，记录 scan_run。
