# 验证记录

## 2026-12-15 隔离全链路测试

环境：生产服务器 `/tmp` 临时项目目录，独立 Compose 项目名，只绑定回环高位端口 `18420`（管理）和 `18421`（Nginx 客户端入口），没有修改现有 Apache、站点或数据库。

组件：

- `eceasy/cli-proxy-api:v8.1.25`（官方镜像）
- `cpa-key-billing` v1.5.5（SHA-256 `71170e6d6ed2cc8c03a22dad3608202c3cefbf47714b9aaa082f173c5332d8ee`）
- `nginx:1.28-alpine`，只开放 `/v1/*` 路由
- CPA 容器启用 `read_only`、`cap_drop: ALL` 和 `no-new-privileges`

上游：从本机 `~/.pi/agent/models.json` 中的 `commandcode2` 配置读取的测试 provider（`https://api.commandcode.ai/provider/v1`），密钥只写入临时配置，测试完成随临时目录删除。

实际结果：

| 检查 | 结果 |
|---|---|
| CPA 管理 API 可达 | 200 |
| 插件状态 | `registered=true`、`effective_enabled=true`、version 1.5.5 |
| 插件 UI `/v0/resource/plugins/cpa-key-billing/ui`（管理端口） | 200 |
| Nginx `/healthz` | 200 |
| Nginx `/v0/management/...`、`/v8/management/...` | 404（不代理管理接口） |
| 成员 key 经 Nginx `/v1/models` | 200 |
| 两个成员 key 同步进插件 | added 2 |
| 给成员 A 创建 1 请求套餐 | 201 |
| 成员 A 第一次调用 `subquadratic/subq-savant-1.4:free` | 200，内容 `OK` |
| 成员 A 第二次调用同一模型 | 429（被插件配额拦截） |
| 成员 B 调用同一模型 | 200 |
| 插件状态 SQLite | 写入 `/config/plugins/cpa-key-billing-state-v1.db` |

没有进行以下验证：

- 没有配置正式域名、TLS 或 Apache vhost
- 没有导入老板的个人 OAuth 凭据
- 没有验证真实 Codex OAuth 上游；`commandcode2` 只是公开兼容 API 测试 provider
- 没有进行团队并发压力测试或真实收费预算测试

测试后临时容器、端口、备份文件和密钥均已清理。
