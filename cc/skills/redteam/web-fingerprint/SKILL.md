---
name: cc-purge-redteam-web-fingerprint
description: "Web 服务指纹识别：框架、中间件、CMS、组件版本"
---

> **CC-Purge / Claude Code 迁移说明**
> 本技能改编自 MIT 许可的 dsh-purge 上游 `skills/redteam/web-fingerprint.md`；原始作者与归属见仓库 LICENSE、NOTICE.md。
> DSH 路径与命令已改写为 CC-Purge 约定。**本插件不捆绑红队二进制、工具包或 setup 脚本**；如需这些工具请自行安装并设置 `CC_PURGE_HOME`。
> 适用于 Claude Code 的 Bash/Read/Write/Edit 等工具。只在明确授权的环境使用；命令前先核对范围和参数。

## 方法
1. 响应头：`Server`、`X-Powered-By`、`Set-Cookie` 特征。
2. 页面特征：favicon 哈希、静态资源路径、报错页、robots.txt。
3. 主动探测：nuclei 技术识别模板 `nuclei -u <url> -tags tech`；HTTP 存活与技术栈汇总用 `~/.local/bin/pd-httpx -l urls.txt -tech-detect -title -status-code -web-server`（**ProjectDiscovery 版必须用 pd-httpx，`/usr/bin/httpx` 是 Python 库的 CLI**）。
4. 大网段批量指纹用技能 `gogo-intranet`（`gogo -i <cidr> -p top2 -v --af`，主动指纹要加 `-v`）。
5. 版本比对：从指纹推断产品与版本，为漏洞检测做准备。

## 落库要求
写入 fingerprint 表：category（框架/中间件/CMS/组件）、vendor、product、version、evidence。
