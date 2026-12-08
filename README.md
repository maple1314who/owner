# Quantumult X 个人规则、AI 纯净度优选脚本与 BoxJS 订阅

本仓库仅存放 **不含任何节点订阅与 MITM 私钥** 的个人分流规则、自动化脚本和 BoxJS 订阅，配合本地 Quantumult X 主配置使用。

## 目录结构

- `rules/custom-direct.list` — 个人直连域名 / IP
- `rules/custom-ai.list` — 个人 AI 补充规则（每行显式指定目标策略组）
- `rules/custom-proxy.list` — 个人代理 / Telegram / 流媒体补充规则
- `rules/custom-tiktok.list` — TikTok 防广告误杀与海外域名补充规则（绑定 `🎶 TikTok`，排在广告拦截前）
- `rules/custom-reject.list` — 个人自定义广告/跟踪拦截规则
- `scripts/ai-purity-select.js` — AI 节点纯净度自动优选脚本（优先纯净家宽，自动排除港/澳/中/俄等受限地区，家宽全挂自动降级机场备选池；支持 `event-interaction` 单节点点检）
- `boxjs/ai-purity.boxjs.json` — BoxJS 可视化参数面板与打分榜单订阅

## BoxJS 订阅地址

在 Safari 打开 `http://boxjs.com` →「订阅」→ `+`，粘贴：

```text
https://raw.githubusercontent.com/maple1314who/owner/main/boxjs/ai-purity.boxjs.json
```

## 后续维护

直接编辑对应 `rules/custom-*.list` 并推送到 `main` 分支，在 Quantumult X 中更新远程分流即可生效；改坏随时通过 Git 历史回滚。
