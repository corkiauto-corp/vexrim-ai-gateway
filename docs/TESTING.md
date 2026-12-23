# 验证记录

## 2026-12-15 最终部署验证

代码仓库：<https://github.com/corkiauto-corp/vexrim-ai-gateway>  
部署提交：`0f0b35990ac0bf9e5d5ec232478b5def48915a35`  
服务器运行镜像：`vexrim-ai-gateway:0f0b359`，由服务器从公开仓库同一 Dockerfile 构建（`Dockerfile` 固定基础镜像摘要，并校验 `cpa-key-billing` v1.5.5 压缩包与 `.so` SHA-256）。

> GHCR 工作流已构建成功并推送镜像，但 GitHub Actions 产出的容器包当前仍是私有；匿名拉取返回 401。服务器先用公开仓库构建的同一镜像完成部署。包设为 Public 后可以把 `.env` 的 `GATEWAY_IMAGE` 切换为 GHCR digest，无需改 Compose。

### 组件

- 官方镜像基础：`eceasy/cli-proxy-api:v8.1.25@sha256:986a2179688b868a63b9d064fa8c97aa65805fc4ae1aaa5dec3d9ee92b447e50`
- `cpa-key-billing` v1.5.5，安装进镜像 `/CLIProxyAPI/plugins/cpa-key-billing.so`
- `nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236`
- 上游测试 provider：`commandcode2`（`https://api.commandcode.ai/provider/v1`）
- 对外模型 alias 约定：`<provider>/<上游模型ID>`，测试模型为 `commandcode2/subquadratic/subq-savant-1.4:free`
- 公网入口：`llm.vexrim.cn`，Let's Encrypt 证书有效期至 2027-03-15

### 实际结果

| 检查 | 结果 |
|---|---|
| CPA 容器 | running，`127.0.0.1:18318 -> 8317` |
| Nginx 容器 | running，`127.0.0.1:18317 -> 8080` |
| 插件加载 | `plugin loaded` / `plugin registered`，v1.5.5 |
| 插件状态 | `registered=true`、`effective_enabled=true` |
| 插件状态数据库 | 已迁移到命名卷 `/var/lib/vexrim-gateway/cpa-key-billing-state-v1.db`，2 个测试 key 保留 |
| 插件 UI（管理端口） | 200 |
| 公网 `GET /admin/` | 302 到插件 UI，跟随跳转后 200 |
| 公网 `/v0/management/...` 不带 management key | 401（CPA 拒绝） |
| 公网 `/v0/management/...`、`/v8/management/...` 带 management key | 200 |
| 公网 `GET /healthz` | 200，HTTP 301 跳转 HTTPS |
| 公网 `/v1/models`（成员 key） | 200，无 key 401 |
| 公网 `POST /v1/chat/completions`（免费模型） | 200，内容 `OK` |
| 公网流式请求 | 200，`text/event-stream`，包含 SSE `data:` 与完成事件 |
| 隔离测试中的成员限额 | 成员 A 第一次 200、第二次 429；成员 B 仍 200 |
| 大请求体回归（2026-12-15 修复 413） | 约 2MB 的 `/v1/responses` 请求经公网 HTTPS 到达 CPA：无 key 返回 401，带成员 key 返回 400（无效模型），不再返回 Nginx 413 |
| Codex OAuth 账号加载 | 21 个模型全部映射为 `codex/<上游模型ID>` |
| Codex `codex/gpt-6-luna` chat completions | 200，返回 `OK` |
| Codex `codex/gpt-6-luna` `/v1/responses` 非流式 | 200，文本 `OK` |
| Codex `/v1/responses` 流式 | 200，`text/event-stream`，含 SSE `data:` |

管理后台通过 `https://llm.vexrim.cn/admin/` 进入，页面登录使用 CPA management key；没有再加 Apache Basic Auth，因为插件 UI 登录后会发送自己的 `Authorization: Bearer` 头。vhost 中保留了可选的 `Require ip` 注释用于限制办公网/VPN 源 IP。

### 尚未验证

- 成员正式套餐、价格和预算策略尚未配置；当前测试 key 默认可访问所有已列出模型
- 真实团队并发压力测试
- GHCR 匿名拉取（包可见性仍需单独在 package settings 中改为 Public）

### 部署注意

CPA 在只读根文件系统下会把 `/CLIProxyAPI/plugins/cpa-key-billing.so` 复制到 `/tmp/cliproxy-pluginhost/cache` 再加载；`compose.yaml` 里 CPA 的 `/tmp` 必须使用 `size=128m,exec`。Docker tmpfs 默认 `noexec` 会导致 `failed to map segment from shared object`。

测试使用临时随机 key 和免费模型；没有修改现有生产数据库或其它站点。

## 2026-12-23 自动压缩大请求 413 修复

- 线上日志确认 Nginx 在 `2026-12-22 14:42`、`17:49` 和 `2026-12-23 05:31` 拦截了 33.6–34.5MB 的 `/v1/responses` 自动压缩请求，均超过旧 32MiB 上限。
- Apache、Nginx、CPA 三层请求上限统一提升到 128MiB，Nginx `/tmp` tmpfs 提升到 512MiB；CPA 自身的 `/tmp` 仍为 128MiB `exec` 以加载插件。
- 部署后通过公网 HTTPS 发送约 40MB 的无效模型探测请求，验证到达 CPA 且不再返回 413。
- 巡检公网 `/healthz`、成员 `/v1/models` 与插件管理状态；未触发真实模型调用。
