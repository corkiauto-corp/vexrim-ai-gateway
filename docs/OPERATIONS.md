# 运行手册

## 端口与安全边界

| 监听 | 用途 | 暴露范围 |
|---|---|---|
| `127.0.0.1:18317` | Nginx 客户端入口，只代理 `/v1/*`、`/healthz` | 本机回环，由 Apache 反代 |
| `127.0.0.1:18318` | CPA 管理 API、插件 UI、调试 | 仅本机回环，由 Apache 或 SSH 隧道管理 |
| Apache `https://llm.vexrim.cn/v1/` | 公网推理入口 | 成员 API key |
| Apache `https://llm.vexrim.cn/admin/`、`/v0/`、`/v8/` | 管理员 UI 和管理 API | CPA management key |

- 不要将 CPA 的 `8317`、宿主机 `18317/18318` 直接开放到公网
- Nginx 不代理 `/v0/*`、`/v8/*`；Apache 将 `/admin/`、`/v0/`、`/v8/` 反代到 CPA 回环管理端口，API 由 CPA management key 保护
- `management.secret-key` 属于最高权限凭据，不要交给普通成员
- `config/config.yaml`、`auths/` 和命名卷 `gateway-state` 按敏感数据备份

## 文件所有权

CPA 容器以 UID 0 运行但丢弃了全部 Linux capabilities（`cap_drop: ALL`），只能读写属于 `root:root` 的挂载文件。宿主机 `config/`、`auths/` 里的文件若由普通部署用户（如 UID 1000）拥有，CPA 会报 `permission denied`。

```bash
chown -R 0:0 config auths
chmod 700 config auths
chmod 600 config/config.yaml
```

插件 `.so` 已打进镜像 `/CLIProxyAPI/plugins/cpa-key-billing.so`，不需要在宿主机安装或挂载。

CPA 在只读根文件系统下会把插件复制到 `/tmp/cliproxy-pluginhost/cache` 再加载，因此 `compose.yaml` 中 CPA 的 `/tmp` 必须是 `size=128m,exec`（Docker tmpfs 默认 `noexec` 会导致 `failed to map segment from shared object`，过小会导致 `no space left on device`）。

## 首次部署 / 升级镜像

1. 在 GitHub 仓库触发镜像构建（push `main` 或 `v*` tag，见 `.github/workflows/image.yml`）
2. 在服务器固定版本：

```bash
cd /opt/vexrim-ai-gateway/compose-current
cp .env.example .env
$EDITOR .env   # GATEWAY_IMAGE=ghcr.io/corkiauto-corp/vexrim-ai-gateway:<tag-or-digest>
docker pull "$(grep '^GATEWAY_IMAGE=' .env | cut -d= -f2-)"

# 首次部署才需要生成配置
cp config/config.example.yaml config/config.yaml
chmod 600 config/config.yaml
$EDITOR config/config.yaml
chown -R 0:0 config auths
chmod 700 config auths
chmod 600 config/config.yaml

# 升级前备份 gateway-state 和 config/auths
docker compose up -d
curl -fsS http://127.0.0.1:18317/healthz
```

升级镜像前先备份命名卷：

```bash
docker run --rm \
  -v vexrim-ai-gateway_gateway-state:/data:ro \
  -v /opt/vexrim-ai-gateway/backups:/backup \
  alpine:3.20 tar -czf /backup/gateway-state-$(date +%Y%m%d-%H%M%S).tgz -C /data .
```

确认新容器健康并验证插件状态后再清理旧镜像；不要在 05:00 数据更新或 20:30 归档窗口重启无关服务。

## 验证插件已加载

在服务器本机通过回环管理端口查看（不要把密钥写进命令历史）：

```bash
read -rsp 'management key: ' CPA_MANAGEMENT_KEY; echo
curl -fsS -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  http://127.0.0.1:18318/v8/management/plugins | head
unset CPA_MANAGEMENT_KEY
```

响应中应包含 `id: cpa-key-billing`、`registered: true`、`effective_enabled: true`。

## OAuth 账号登录

Codex OAuth 使用设备码登录，不需要在服务器输入 ChatGPT 密码：

```bash
cd /opt/vexrim-ai-gateway/compose-current
docker compose exec -T cpa \
  /CLIProxyAPI/CLIProxyAPI -config /config/config.yaml -codex-device-login -no-browser
```

把输出中的 URL 和一次性代码交给账号持有人在浏览器完成授权；成功后凭据写入 `auths/`（容器内 `/root/.cli-proxy-api`），CPA 文件监听会自动加载。凭据文件权限应为 `600 root:root`，不要放进 Git、聊天或普通备份日志。登录完成后确认 `/v1/models` 出现 `codex/<模型ID>`，再按 `docs/PLUGIN.md` 配置成员模型权限。

## 上游瞬时错误与凭据冷却

CPA 默认将 HTTP 408/500/502–504/520–526 视为瞬时上游错误，并让对应凭据冷却 60 秒。当前只有一个 Codex OAuth 凭据，冷却期间没有其他 Codex 凭据可切，`/v1/responses` 会在约一分钟内持续返回本地 `503 auth_unavailable`，放大一次偶发上游错误。

当前模板和线上配置都将 `routing.cooldown.transient-error-cooldown-seconds` 设为 `10`。修改通过 `/v8/management/config` 的 PATCH 及 `If-Match` 完成可保留其它配置；CPA 文件监听会热加载并在日志显示 `0 -> 10`，无需重启。`-1` 可完全关闭瞬时错误冷却，但单凭据时上游持续故障会被反复请求，不建议直接使用。更根本的容错是增加第二个 Codex 凭据，让 CPA 在凭据冷却时自动切换。

## 公网入口

- 域名：`llm.vexrim.cn`，A 记录指向 `47.251.16.233`
- 证书：`/etc/letsencrypt/live/llm.vexrim.cn/`（certbot webroot `/var/www/letsencrypt`）
- Apache vhost：`deploy/apache-vhost.example.conf` 安装为 `/etc/httpd/conf.d/08-vexrim-llm.conf`
- Apache 只反代 `/v1/` 和 `/healthz` 到 `127.0.0.1:18317`；`/admin/` 重定向到插件 UI，`/v0/`、`/v8/` 反代到 `127.0.0.1:18318`
- `/admin/` 静态页面无需认证即可加载，进入插件 UI 后在页面输入 CPA management key；所有管理/插件 API 由 CPA 验证 Bearer management key
- 不要把 Apache Basic Auth 加到 `/v0/`、`/v8/`：插件 UI 登录后会发送自己的 `Authorization: Bearer` 头，Basic Auth 会与它冲突
- 可选加固：在 Apache vhost 中启用已注释的 `Require ip` 限制管理路径只允许办公网/VPN 源 IP
- 更新证书或 vhost 后先 `httpd -t`，通过后再 reload
- 请求体上限三层保持一致：Apache `LimitRequestBody`、Nginx `client_max_body_size`、CPA `server.max-request-body-bytes` 设为 128MiB；Nginx `/tmp` tmpfs 扩到 512MiB 以暂存 compaction 大请求（实测自动压缩请求约 33–35MiB，旧 32MiB 上限会返回 nginx 413）。不要把 CPA 的 `/tmp:size=128m,exec` 改小，它用于拷贝并加载插件，与 Nginx 请求体缓冲是分开的

## 备份与恢复

需要备份：

- `config/config.yaml`（含管理密钥和上游密钥）
- `auths/`（OAuth 令牌文件）
- 命名卷 `vexrim-ai-gateway_gateway-state`（`/var/lib/vexrim-gateway/cpa-key-billing-state-v1.db` 及 WAL）

恢复时先停 CPA，再恢复以上内容，保持文件权限与路径不变；不要用旧版镜像回退覆盖已升级的状态数据库。
