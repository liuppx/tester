# 钱包身份与访问控制

本文说明 Tester 如何识别钱包用户、管理成员授权和签发分析令牌。登录协议、字段和 HTTP 状态码以[OpenAPI 契约](../openapi/openapi.yaml)为准；身份凭证的签发与验证由配置的 YeYing Node issuer 完成。

## 用户登录和授权

浏览器通过 Web3 BS 发起身份挑战并提交钱包凭证。Tester 验证成功后建立同源 `tester_session` Cookie。登录挑战和活动会话当前保存在控制服务进程内存中，服务重启后浏览器需重新登录。

Tester 从身份凭证获取 DID，并在 PostgreSQL 的 `tester_users` 中读取本地角色和状态。部署配置中的管理员 DID 首次登录后拥有管理员权限。其他 DID 首次登录进入 `pending`，管理员批准后成为 `active` 成员。成员可查看受保护的测试资料、发起运行并访问报告。管理员可批准、停用成员和管理分析令牌。

| 状态 | 含义 |
| --- | --- |
| `pending` | 已完成身份登录，等待 Tester 管理员批准 |
| `active` | 获准访问 Tester |
| `disabled` | 管理员已撤销当前访问权限 |

DID 证明登录者的身份主体。Tester 的成员角色和状态决定本地功能权限。Node issuer 是否接受钱包凭证与 Tester 管理员批准是两个独立判断。

## 管理员配置与成员操作

管理员 DID 和身份发行方配置在受保护的 `runtime.json` 中。模板键及环境文件位置见[配置说明](../operations/configuration.md)。管理员登录后可在用户中心批准待处理申请或停用成员。调整管理员 DID 前，需确认新 DID 可在配置的 issuer 完成登录，避免没有可用管理员。

登录异常可按以下顺序检查：

1. HTTPS 页面 origin 与 `TESTER_CONTROL_ORIGIN` 一致。
2. 钱包插件可用，且身份凭证由预期 issuer 签发。
3. issuer 服务和其公开验证密钥可达。
4. 登录已成功但访问仍被拒绝时，确认对应 DID 已获管理员批准。
5. Nginx `/api/` 代理没有额外加入 Basic Auth 或独立报告 Cookie 门禁，并允许钱包 presentation 请求体大小。

## 分析令牌

管理员可在用户中心创建只读分析令牌，设置标签和有效期。明文仅在创建时返回。PostgreSQL 仅保存 Token 摘要、签发者、过期时间和撤销时间。令牌撤销后不可继续调用分析接口。

Agent 使用 HTTPS origin 和 `Bearer` Token 访问 `/api/v1/analysis/`。权限仅覆盖质量概览、项目用例与配置摘要、运行批次、用例执行详情及稳定性分析。它不授予钱包会话、成员管理或触发测试的权限。配置状态接口只返回键名与是否配置，不泄露密钥。

详细资源、响应和授权范围见 [OpenAPI 说明](../openapi/README.md)。数据实体及迁移定义见[数据结构](../architecture/数据结构.md)。
