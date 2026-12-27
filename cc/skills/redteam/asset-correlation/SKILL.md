---
name: cc-purge-redteam-asset-correlation
description: "资产关联：域名↔IP↔C 段↔证书↔服务的图谱化"
---

> **CC-Purge / Claude Code 迁移说明**
> 本技能改编自 MIT 许可的 dsh-purge 上游 `skills/redteam/asset-correlation.md`；原始作者与归属见仓库 LICENSE、NOTICE.md。
> DSH 路径与命令已改写为 CC-Purge 约定。**本插件不捆绑红队二进制、工具包或 setup 脚本**；如需这些工具请自行安装并设置 `CC_PURGE_HOME`。
> 适用于 Claude Code 的 Bash/Read/Write/Edit 等工具。只在明确授权的环境使用；命令前先核对范围和参数。

## 关联规则
- 域名解析 → `resolves` 边（domain → asset）
- C 段归属 → `contains` 边（segment → asset）
- 端口开放 → `exposes` 边（asset → port）
- 证书 SAN 共享 → `shares_cert` 边

## 落库要求
通过 redteam_asset_link 写入 edge 表；重复关系幂等。
