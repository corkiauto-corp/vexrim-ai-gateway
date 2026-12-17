# 成员 key、额度与模型权限

`cpa-key-billing` 只给 CPA 原生 `access.api-keys` 增加限额/路由规则，不另外保存一套明文 key。流程是：

1. 在 `config/config.yaml` 的 `access.api-keys` 中增加成员 key（可多把），重启 CPA
2. 在插件 UI 或管理 API 中把 key 同步进插件
3. 创建订阅套餐（金额 / Token / 请求次数 / 并发）并绑定到 key
4. 创建路由规则限制 key 可用模型和上游凭证（可选）

## 管理页面

公网管理员入口：<https://llm.vexrim.cn/admin/>，页面会重定向到插件 UI，输入服务器 `/opt/vexrim-ai-gateway/credentials.json` 中的 `management_key`（与 `config/config.yaml` 的 `management.secret-key` 相同）登录。

SSH 隧道管理员入口：<http://127.0.0.1:18318/v0/resource/plugins/cpa-key-billing/ui>。

管理 API 和 UI 不通过客户端 `/v1/*` 入口暴露；`/admin/`、`/v0/`、`/v8/` 由 Apache 反代到 CPA 管理端口，访问插件管理接口仍需 CPA management key。

## 管理 API

先设置管理端口和管理密钥（不要写进 Git 或聊天）：

```bash
export CPA_ADMIN=http://127.0.0.1:18318
export CPA_MANAGEMENT_KEY='...'
```

查看插件状态：

```bash
curl -fsS -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  "$CPA_ADMIN/v8/management/plugins" | head
```

同步 CPA 原生 key 到插件：

```bash
# 请求体是 CPA 配置中的成员 key 数组，建议用权限 600 的临时文件：
# {"keys":["sk-...","sk-..."]}
curl -fsS -X POST \
  -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @/tmp/cpa-keys-sync.json \
  "$CPA_ADMIN/v0/management/plugins/cpa-key-billing/keys/sync"
```

查看 key 及其 `scope`：

```bash
curl -fsS -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  "$CPA_ADMIN/v0/management/plugins/cpa-key-billing/keys"
```

插件把 key 的 `scope` 作为本地归属标识；UI 会自动读取 CPA 原生 key 并完成同步，手工调用 API 时用返回的 `scope`。

## 创建一个请求上限套餐

给某个成员 `scope` 绑定一个 1 小时周期、最多 1 次请求的套餐：

```bash
curl -fsS -X POST \
  -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary '{
    "id": "alice-one-request",
    "name": "Alice one request",
    "currency": "USD",
    "windows": [
      {
        "name": "One request",
        "period_seconds": 3600,
        "amount": 0,
        "token_limit": 0,
        "request_limit": 1
      }
    ],
    "shared_quota": false,
    "scopes": ["<从 /keys 返回的 scope>"]
  }' \
  "$CPA_ADMIN/v0/management/plugins/cpa-key-billing/plans"
```

- 新建套餐的窗口不要带 `id`，插件会生成；修改已有套餐时需带原窗口 `id`
- 一个套餐可组合多个周期窗口，例如日请求数 + 月 Token 数
- `shared_quota: true` 时多个 key 共享额度，需要设置统一重置时间 `cycle_anchor_at`
- 金额额度要求先配置模型价格；测试期配置里的 `allow_unpriced_models: true` 允许未定价模型并记录零成本用量，此时请求/Token/并发限制仍有效

## 模型与上游凭证限制

在插件 UI 的 Routing 页面或 `routes`、`keys/routes` 管理接口创建路由规则，可限制：

- 该 key 可用的模型白名单/黑名单
- 该 key 可用的上游 provider 或 auth 凭证

成员 key 仍必须通过 CPA 原生认证；插件在到达上游前拦截超限/越权请求并返回 403/429。

## 供应商剩余额度

管理员用 Management key 登录后，打开 **分析**（`#admin/analysis`）。顶部「供应商剩余额度」单独显示各上游账号当前的额度窗口和余额，点击区块右上角刷新。下方用量图表的时间范围、成员筛选与自动刷新不影响此快照。**API Key** 页只管理成员配额。

仅管理员视图加载此区块。查询不调整套餐、不触发推理或重置，不改变插件原有自助接口权限。

- 认证文件：有备注时用它作为额度卡片的显示名，否则显示供应商名称。优先读取原插件上游快照，手动刷新或快照缺失时请求 `auth-files/quota`。窗口取上游实际返回的 `remaining_percent`，不把空缺的窗口当成 100%。
- CommandCode：仅对 `https://api.commandcode.ai/provider/v1` 的兼容渠道，通过 CPA 现有 `upstreamBalanceJSON` 查询同源 `/alpha/billing/credits`。按 `windowLimits` 中 `weekly` 和 `fiveHour` 的 `used/cap` 分别计算剩余百分比。该上游接口可能变化；异常时只显示查询失败。前端不需要新增任何密钥。
- 其他渠道：显示插件已有的余额快照；手动刷新时复用插件支持的自有余额适配器。没有接口或无数据就标注缺失，不把金额换算成百分比。多账号独立显示，不合并窗口。时间为浏览器本地时间。

镜像从固定 SHA-256 的上游 v1.5.5 源码构建，在 Web 模板上应用 `deploy/key-billing/panel.patch` 并嵌入同目录的 JS/CSS。未修改插件计费后端。升级时必须重新核对源码哈希、补丁和前端接口；直接在插件商店覆盖 `.so` 将失去定制界面。离线前端规则测试：`node --test tests/provider-quota.test.mjs`。

## 查询 GPT/Codex 账号额度 API

管理面板 Auth Files 里的 GPT/Codex 订阅额度也可以通过 API 查询（与成员用量统计不是一回事）：

1. 先从 CPA credentials 列表取 Codex 账号的 `auth_index`（不要在浏览器/日志中输出完整响应）：

```bash
export CPA_URL=https://llm.vexrim.cn
export CPA_MANAGEMENT_KEY='...'
AUTH_INDEX=$(curl -fsS -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  "$CPA_URL/v8/management/credentials?page=1&page_size=50" \
  | python3 -c 'import json,sys; print(next(f["auth_index"] for f in json.load(sys.stdin)["files"] if f.get("provider")=="codex"))')
```

2. 查询额度：

```bash
curl -fsS -H "Authorization: Bearer $CPA_MANAGEMENT_KEY" \
  "$CPA_URL/v0/management/plugins/cpa-key-billing/auth-files/quota?auth_index=$AUTH_INDEX"
```

响应包含 `plan`、`fetched_at`、`credit_balance`、`rate_limit_reset_credits_available_count` 和 `quota[]`：

- `quota[].label` / `window_seconds`：额度窗口，例如 `Weekly limit`、`604800` 秒
- `quota[].remaining_percent`：订阅额度剩余百分比
- `quota[].reset_at`：UTC 重置时间
- `quota[].usage` / `usage_query`：插件本地用量统计，不是上游官方配额数字

成员 API key 也可以访问只读的自助额度端点：

```text
GET $CPA_URL/v0/resource/plugins/cpa-key-billing/auth-files/quota?auth_index=<auth_index>
Authorization: Bearer <member key>
```

不要把 `/v8/management/credentials` 的完整响应返回给浏览器，它包含认证敏感字段；只提取 `auth_index`，把额度查询放在服务端。

## 轮换与撤销

- 轮换：更新 CPA 原生 key，重启 CPA，在插件 UI 重新同步；旧 key 对应的插件状态会被清理或保留历史记录
- 撤销：从 `access.api-keys` 删除并重启，不删除插件数据库以保留审计统计；同步后插件可识别缺失 key
- 备份：升级插件/镜像前备份命名卷 `vexrim-ai-gateway_gateway-state`（容器内 `/var/lib/vexrim-gateway/cpa-key-billing-state-v1.db` 及 WAL 文件）
- 参考：<https://github.com/haowang02/cpa-plugin-key-billing>
