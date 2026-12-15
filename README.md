# vexrim-ai-gateway

VEXRIM 团队的统一 GPT 路由入口：仓库构建的容器镜像内置官方 CLIProxyAPI（CPA）v8.1.25 和 `cpa-key-billing` v1.5.5 插件，Nginx 只暴露 `/v1/*`，Apache 负责公网 TLS。

```text
团队客户端 / Agent
        ↓
Apache TLS（llm.vexrim.cn）
        ↓
Nginx（只代理 /v1/*，127.0.0.1:18317）
        ↓
vexrim-ai-gateway 镜像（CPA 8317 + cpa-key-billing 插件）
        ↓
上游 provider（测试：commandcode2 / 生产：Codex OAuth 等）
```

## 仓库内容

- `Dockerfile`：基于固定摘要的 `eceasy/cli-proxy-api:v8.1.25`，校验 `cpa-key-billing` v1.5.5 源码、应用管理面板补丁后编译插件
- `deploy/key-billing/`：在原插件「分析」页顶部汇总上游剩余额度，详见 [插件说明](docs/PLUGIN.md#供应商剩余额度)
- `.github/workflows/image.yml`：推送到 `main` 或 `v*` tag 时构建并发布 `ghcr.io/corkiauto-corp/vexrim-ai-gateway`（linux/amd64）
- `compose.yaml`：服务器只拉取镜像运行 CPA + Nginx，不本地构建 CPA
- `config/config.example.yaml`：CPA、插件和测试 provider 配置模板
- `deploy/nginx.conf`：只代理 `/v1/*` 和 `/healthz`
- `deploy/apache-vhost.example.conf`：`llm.vexrim.cn` 的 HTTPS vhost

## 发布流程

```bash
# 本地
git push origin main
# 或发布固定版本
git tag v0.1.0 && git push origin v0.1.0
```

GitHub Actions 构建成功后，镜像在：

```text
ghcr.io/corkiauto-corp/vexrim-ai-gateway:<tag>
```

生产服务器必须把 `GATEWAY_IMAGE` 固定到一个 tag 或 digest，不用可变 `latest`。

> 当前 GHCR 包仍为私有，服务器匿名拉取返回 401。服务器现用公开仓库 `0f0b359` 的同一 Dockerfile 构建的本地镜像 `vexrim-ai-gateway:0f0b359` 运行；GitHub package settings 把 visibility 改为 Public 后，将 `.env` 的 `GATEWAY_IMAGE` 切到 GHCR digest 即可，无需改 Compose。

## 服务器部署

```bash
cd /opt/vexrim-ai-gateway/compose-current

# 1. 拉取仓库里的镜像
cp .env.example .env
$EDITOR .env          # 设置 GATEWAY_IMAGE=ghcr.io/corkiauto-corp/vexrim-ai-gateway:<tag>
docker pull "$(grep '^GATEWAY_IMAGE=' .env | cut -d= -f2-)"

# 2. 生成配置（不要提交 config/config.yaml）
cp config/config.example.yaml config/config.yaml
chmod 600 config/config.yaml
$EDITOR config/config.yaml

# 3. 配置和 OAuth 目录归 root；插件已在镜像里
chown -R 0:0 config auths
chmod 700 config auths
chmod 600 config/config.yaml

# 4. 启动
docker compose up -d
curl -fsS http://127.0.0.1:18317/healthz
```

`docker compose` 使用命名卷 `gateway-state` 保存 `/var/lib/vexrim-gateway/cpa-key-billing-state-v1.db`，不会因为容器重建丢失成员额度和用量数据。

## 当前部署

- 公网入口：`https://llm.vexrim.cn/v1`（Apache TLS → Nginx → CPA）
- 管理入口：`https://llm.vexrim.cn/admin/`（CPA management key 登录）
- 部署目录：`/opt/vexrim-ai-gateway/compose-current`
- 上游：Codex OAuth 账号已接入（模型名 `codex/<上游模型ID>`，如 `codex/gpt-6-luna`）；`commandcode2` 保留为测试 provider
- CPA management key、测试成员 key 保存在服务器 `/opt/vexrim-ai-gateway/credentials.json`（`600 root:root`）

## 管理入口

管理入口有两种方式：

1. 域名入口：<https://llm.vexrim.cn/admin/>，重定向到 `cpa-key-billing` 插件 UI，输入服务器 `/opt/vexrim-ai-gateway/credentials.json` 中的 `management_key` 登录。Apache 将 `/admin/`、`/v0/`、`/v8/` 反代到 CPA 管理端口；`/v1/` 不受影响。
2. SSH 隧道（备用）：

```bash
ssh -N \
  -L 18317:127.0.0.1:18317 \
  -L 18318:127.0.0.1:18318 \
  root@47.251.16.233
```

- 插件 UI：<https://llm.vexrim.cn/admin/> 或 SSH 隧道 <http://127.0.0.1:18318/v0/resource/plugins/cpa-key-billing/ui>
- 客户端入口（Apache TLS）：`https://llm.vexrim.cn/v1`

不要把 `18318`、CPA 的 `8317` 或管理凭据写入代码、日志或聊天。

## 模型命名约定

对外统一使用：

```text
<provider>/<上游模型ID>
```

例如：

- `commandcode2/deepseek/deepseek-v4.1-flash`
- `opencode-go/deepseek-v4.1-flash`

上游 provider 配置里的 `models[].name` 保持供应商实际要求的模型 ID，`models[].alias` 写对外名字。不同 provider 即使上游模型 ID 相同，也不会冲突；插件额度、计费、模型路由都按 alias 管理。

## 配置模板

`config/config.example.yaml` 需要替换：

- `management.secret-key`：管理 API 和插件 UI 密钥
- `access.api-keys`：成员原生 CPA key
- `api-keys.openai-compatibility[commandcode2].keys[0].api-key`：测试 provider 凭据；接入 Codex OAuth 后删除或禁用这个测试 provider

详细说明见：

- `docs/OPERATIONS.md`
- `docs/PLUGIN.md`
- `docs/TESTING.md`
