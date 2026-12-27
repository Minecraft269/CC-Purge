---
name: cc-purge-redteam-passive-recon
description: "被动信息收集：不接触目标主机，仅使用公开数据源"
---

> **CC-Purge / Claude Code 迁移说明**
> 本技能改编自 MIT 许可的 dsh-purge 上游 `skills/redteam/passive-recon.md`；原始作者与归属见仓库 LICENSE、NOTICE.md。
> DSH 路径与命令已改写为 CC-Purge 约定。**本插件不捆绑红队二进制、工具包或 setup 脚本**；如需这些工具请自行安装并设置 `CC_PURGE_HOME`。
> 适用于 Claude Code 的 Bash/Read/Write/Edit 等工具。只在明确授权的环境使用；命令前先核对范围和参数。

## 数据源
- 证书透明日志（crt.sh）：`curl -s "https://crt.sh/?q=%25.<domain>&output=json" | jq -r '.[].name_value' | sort -u`
- DNS 记录：`dig +short <domain> A/AAAA/MX/TXT/NS`
- whois：注册人、网段、ASN
- 搜索引擎与代码托管平台：泄露的子域、密钥、内部地址
- 公开端口测绘数据（Shodan/Censys/FOFA 等，需授权 API）

## 落库要求
每条发现调用 redteam_asset_upsert，provenance 固定为 `passive`，tool 记录具体数据源。
