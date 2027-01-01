# 路由 Router — 端到端测试用例

> 测试人员视角整理的**应有** E2E 用例清单,作为实现依据。
> 状态说明:✅ 已实现(链接到 spec) / ⬜ 待实现。文末“待评审”方案不计入下方覆盖数量，评审通过后再纳入正式用例与进度统计。
> 端点:管理 UI 5181(Vite/static artifact) + API 3011(Go)· 默认钱包入口使用钱包身份登录
> 最后更新:2026-12-31

### 真实度与服务边界

- 钱包身份登录模块使用真实 Node、SMTP/Mailpit、Wallet 扩展和 Router 后端，验证 Node 签发凭证、钱包生成身份 VP、Router 验证及用户持久化。这是完整身份登录链路。
- `workspace-switch.spec.ts`、`session-recovery.spec.ts`、`model-center.spec.ts`、`topup.spec.ts`、`token-pricing.spec.ts`、`personal-channel-ui.spec.ts`、`log-time-filter.spec.ts` 等页面状态用例使用 API route fixture 构造状态，作为 UI regression 统计。它们不证明 Router 后端写入和持久化结果。
- 令牌、充值、工作区权限和渠道配置的发布证据须由真实 Router API/数据库用例补足。涉及资金或第三方支付的流程应使用隔离测试通道和可验证回调，不能用前端伪造的成功响应声称履约成功。
- `identity-login.spec.ts` 中被替代的 dApp 网页只承担受控客户端 harness；身份签发、钱包授权和 Router 验证仍经过真实服务。

## 覆盖总览

| 模块                                    | 用例数  | 已实现  | 待实现 |
| --------------------------------------- | ------- | ------- | ------ |
| 一、服务健康与公共信息                  | 8       | 8       | 0      |
| 二、兼容钱包消息签名鉴权 API            | 11      | 11      | 0      |
| 三、鉴权与权限边界(混合信封)            | 8       | 8       | 0      |
| 四、管理后台 UI 与登录导航              | 23      | 23      | 0      |
| 五、工作台只读页面                      | 8       | 8       | 0      |
| 六、令牌(Token)生命周期                 | 10      | 10      | 0      |
| 七、充值与订单生命周期                  | 8       | 8       | 0      |
| 八、余额与兑换码                        | 7       | 7       | 0      |
| 九、个人中心与账户设置                  | 5       | 5       | 0      |
| 十、OpenAI 兼容模型与中继               | 6       | 6       | 0      |
| 十一、个人供应商路由(BYOK)              | 12      | 11      | 1      |
| 十二、渠道与供应商管理(管理员)          | 8       | 7       | 1      |
| 十三、钱包身份登录(真实 Node + Mailpit) | 2       | 2       | 0      |
| 十四、管理员站点级令牌管理              | 5       | 5       | 0      |
| 十五、渠道账务采购快照(管理员)          | 2       | 2       | 0      |
| 十六、渠道告警中心(管理员)              | 3       | 3       | 0      |
| 十七、模型中心状态与排行                | 5       | 5       | 0      |
| 十八、双实例共享状态                    | 7       | 7       | 0      |
| 十九、发布迁移与 API/Worker 分离        | 2       | 2       | 0      |
| 二十、模型 API 限流与并发控制           | 14      | 14      | 0      |
| **合计**                                | **154** | **152** | **2**  |

表中 154 项按二十个模块内的用例标题统计，包含个人默认分组的 PG-E2E-001，已实现表示存在对应自动化代码。分组路由另有 16 个业务场景（GR-E2E-001 至 016），其中 001 和 002 合并在一个串行 Playwright 测试里，014 单独验证持久化，015 验证同组故障转移保持分组售价。每百万 Token 定价的 PRC 场景单独列出，其中部分与 RT/GR 共用执行项。执行项数量以 `npx playwright test --list --config=playwright.config.ts --project=router` 为准。目录数量、执行数量和最近通过数量分别统计。

GR-E2E-014、015 是新增的持久化及分组定价断言，尚未随 2026-11-28 的 117 项 GPU 批次执行。该批次只能作为 GR-E2E-001 至 013 与其他既有 Router 测试的历史验收证据。新增的 GR-E2E-014、015、RT-UI-034 至 RT-UI-045、RT-API-081、RT-API-084、RT-API-085、RT-E2E-016 及之后的场景均未包含在历史批次中。RT-API-081 的本地验证仅覆盖探针，整批结果以实际执行记录为准。

2026-12-20 在本地候选工作树中完成限流专项回归。`rate-limits.spec.ts`、`output-speed.spec.ts`、`responses-transport.spec.ts` 和 `token-ui.spec.ts` 共执行 24 项，全部通过，零跳过。Router 以 `c79499eb`、Tester 以 `80bb37f` 为基线，包含本次尚未发布的工作树修复。被测服务使用本次独占的 PostgreSQL、Redis、Router API 与 Web，协议上游为受控 HTTP 服务，Codex 用例使用真实 CLI。该结果没有覆盖全部 170 项，也不替代 GPU 历史批次。

> 说明:Router API 由 Go 服务监听 `:3011`;React 管理后台是独立 Web 制品,本地开发默认监听 `:5181`,并将 `/api` 代理至 Go 服务。
> 登录页默认展示钱包入口，该入口通过夜莺钱包身份 VP 完成身份验证。登录页另有身份二维码模式。传统钱包消息签名 API 仍由 Router 提供并由本测试集验证。密码登录和注册是否开启由运行配置决定。
> 兼容钱包签名 API 使用自定义挑战格式，采用 `personal_sign`，不符合 EIP-4361:
> `Login to <SystemName>\nNonce: <hex>\nAddress: 0x...\nIssued At: <RFC3339>`。
> 该签名流程是独立 API 契约，不是登录页默认的钱包身份登录流程。**混合信封**是本产品的核心测试点:`/auth/verify` 用 `{success, data, message}`,
> `/profile`、`/user/*` 用 SDK 信封 `{code, data, message, timestamp}`。
> 环境变量:`ROUTER_BASE_URL`(API,默认 `http://localhost:3011`)、`ROUTER_WEB_URL`(UI,默认 `http://localhost:5181`)、`ROUTER_WALLET_PRIVATE_KEY`、`ROUTER_EXPECTED_ADDRESS`。
> 模块十一/十二新增:`ROUTER_ADMIN_PRIVATE_KEY`(地址须在部署的 `bootstrap.root_wallet_address`,用于管理员/渠道用例)、
> `ROUTER_ADMIN_EXPECTED_ADDRESS`、`ROUTER_PERSONAL_UPSTREAM_BASE_URL`/`_KEY`/`_MODEL`(个人供应商 BYOK 上游)。

## Router 产品用例与决策状态

本节记录 Router 的核心业务用例、已确认产品约束、自动化测试覆盖和待完成能力。详细请求与验收断言见对应的 RT/GR 用例。

主要参与者包括 API 使用者、个人渠道所有者、平台运营人员、独立服务提供者、支持人员和财务人员。业务用例横跨这些角色，不能仅凭 API 路由成功判定整个供给、授权和结算流程已经完成。优先级表示产品重要性，不等同本次发布承诺。

### 业务用例覆盖

| ID                               | 重要性       | 用户目标与验收结果                                                                                                                                       | 当前状态与 Tester 证据                                                                                                             |
| -------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| UC-01 平台服务首次调用           | P0           | 用户用 Token 调用获准逻辑模型并能查看实际模型、服务来源、扣费来源和用量。权限、权益或候选不足时返回可区分的错误，不转用未授权模型或分组。                | RT-API-043、GR-E2E-001/004/009 覆盖模型范围、受控上游调用和成功结算。                                                              |
| UC-02 仅使用个人渠道             | P0           | 默认只有所有者自己的 Token 能使用该渠道；失效时不借用平台额度或他人渠道。                                                                                | RT-API-049 至 057 覆盖配置、凭据隔离和权限。RT-API-058 发现个人合成渠道中继返回 `unsupported_channel_endpoint`，成功调用尚未覆盖。 |
| UC-03 同时有个人渠道和平台服务   | P0           | 请求按 Token 已授权服务顺序和组内策略路由；未经授权的个人渠道或分组不能进入候选。                                                                        | 未覆盖个人渠道与平台分组共同参与候选、跨来源回退及相应结算。阶段三 GR 场景只验收平台权益渠道。                                     |
| UC-04 同一服务范围内渠道故障     | P0           | Token 开启自动切换时，尝试同组内相同逻辑模型和端点的其他合规渠道，并记录初选、最终渠道及失败原因；不静默改模型。                                         | GR-E2E-005 至 009、011 至 013 覆盖组内/组间 HTTP 故障、传输错误、开关、流式和结算边界。                                            |
| UC-05 区分上游额度和用户额度     | P0           | 上游渠道额度耗尽按供给故障处理；用户套餐/次数/余额不足按用户准入处理，不能靠换平台渠道绕过。                                                             | GR-E2E-006 验证上游故障转移，GR-E2E-008 验证 Token 本地额度不足时不调用上游。用户余额、套餐及余额兜底组合未完整覆盖。              |
| UC-06 多个服务权益               | P0           | 按 Token 保存的顺序查找当前有效权益分组；每次尝试重验权益、Token、模型、端点和计费，最终记录实际分组。                                                   | GR-E2E-001 至 004、006 覆盖路由行为。GR-E2E-014 检查持久化，但尚未纳入 GPU 批次。                                                  |
| UC-07 有状态会话上游故障         | 待专项评审   | 用户期望尽可能继续会话，同时保留上下文和工具语义；具体恢复方式暂不预设。                                                                                 | RT-E2E-006 至 010 覆盖 Codex HTTP 回退、上游绑定、工具历史和 item ID 不兼容。跨上游恢复/历史重放仍待专项评审。                     |
| UC-08 显式指定渠道或报价         | P0           | 显式指定对象默认固定；失效时明确失败，只有显式备用配置才能改选其他对象。                                                                                 | GR-E2E-010 覆盖显式渠道失败保持固定。显式社区报价的故障边界尚无 E2E 用例。                                                         |
| UC-09 运营维护平台服务           | P0           | 运营配置平台渠道、模型、分组、套餐权益和组内规则；健康治理不静默改变用户购买的服务范围和商业规则。                                                       | RT-API-059 至 066 覆盖渠道/供应商管理和权限。套餐销售、权益变化与运营故障处置尚未形成完整端到端流程。                              |
| UC-10 独立提供者发布服务         | P1           | 提供者经过准入、验证、报价和审核后向消费者开放；凭据不公开，调用费和供给收入可审计。用户侧可统一理解为平台提供的服务，供给方结算和运营治理仍需独立治理。 | 当前 Router 测试集未覆盖发布者准入、报价审核、分组上架及供给结算闭环。                                                             |
| UC-11 解释失败、切换与账单       | P0           | 用户能解释自己的请求、最终来源、回退和扣费；支持/财务按角色查看所需内部尝试和结算归属，不暴露凭据或他人资源。                                            | GR-E2E-006/009 检查日志及最终结算组，RT-API-048 检查日志读取契约。用户可见解释和角色化拓扑隐藏尚未完整验收。                       |
| UC-12 所有者分享个人渠道到收费组 | P0，目标扩展 | 所有者明确授权平台收费组使用其连接；周期结束后按平台设置的比例分成，首期结算币种为 CNY。外部上游套餐成本仍由所有者承担，失败尝试不产生成功供给收入。     | 收费组授权、审核、撤销和分成结算尚未交付，当前没有对应 E2E 用例。                                                                  |

### 产品决策状态

下表用于区分已经确认的产品约束和仍未定的能力。已确认项的实现细节以当前代码和对应 E2E 用例为准，目标扩展项在专门评审前不计入发布验收。

| 决策                             | 当前结论                                                                                                                                                                                           | Tester 证据或状态                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| D1 分组的含义                    | 分组是平台创建和治理的可复用服务定义，不是用户集合。                                                                                                                                               | GR-E2E 通过平台管理 API 建组并为用户分配权益。                                 |
| D2 分组访问权来源                | 套餐或其他明确权益授予访问权；余额只承担获准请求的支付，不授予分组访问权。                                                                                                                         | GR-E2E-003/008 检查权益撤销和 Token 本地额度边界。完整套餐、余额组合仍需补测。 |
| D3 用户可持有多个分组权益        | 支持多个有效权益，Token 顺序只排列已有权益。                                                                                                                                                       | GR-E2E-001/003/014。                                                           |
| D4 多组请求顺序                  | 用户可为每个 Token 调整有效权益分组顺序；组内候选耗尽后再检查下一组。                                                                                                                              | GR-E2E-001/002/006/014。                                                       |
| D5 个人渠道的默认组与收费组关系  | 产品目标已确认：添加个人渠道时关联平台默认分组且只供所有者自用；所有者可明确授权加入平台创建的收费分组。平台负责分组配置、候选审核和分成规则，所有者不修改组价格或策略。个人渠道分组授权尚未实现。 | RT-API-049 至 058 目前只覆盖独立个人渠道路径，收费组共享流程缺失。             |
| D6 Token 如何决定分组            | Token 保存有序分组偏好，不能扩大用户权益。                                                                                                                                                         | GR-E2E-001/003/014。                                                           |
| D7 用户侧额度与渠道上游额度      | 上游渠道额度不足可触发合规候选故障转移；用户余额、Token 额度和权限失败不能通过换平台渠道绕过。用户侧额度失败后是否能用个人渠道继续请求仍未决定，不应由 E2E 隐式定案。                              | GR-E2E-006/008。套餐余额兜底和跨来源个人渠道组合仍需补测/评审。                |
| D8 自动切换默认值与范围          | Token 级开关默认开启，仅作用于授权候选。HTTP 渠道故障和明确传输错误遵守各自边界，`RetryTimes` 控制明确网络传输错误。                                                                               | GR-E2E-005 至 008、013。                                                       |
| D9 跨组回退条件                  | 按 Token 顺序尝试已授权分组；每次跨组重新校验权益和计费。权限与本地额度错误不触发回退。                                                                                                            | GR-E2E-003/006/008/009/011。                                                   |
| D10 跨逻辑模型降级               | 不作为阶段三自动故障转移行为。不同逻辑模型之间降级需独立授权与评审。                                                                                                                               | 阶段三 E2E 不覆盖跨模型降级，列为后续产品决策。                                |
| D11 有状态会话故障恢复           | 是否恢复、客户端需发送何种状态及 Router 是否保存或重放历史，待专项评审。                                                                                                                           | RT-E2E-006 至 010 覆盖当前状态边界，不验收跨上游恢复。                         |
| D12 独立公开供给如何纳入平台服务 | 用户侧统一使用平台服务概念；独立发布者供给的准入、报价、审核和结算保留各自治理边界，通过受控方式提供平台服务。内部报价对象与普通平台渠道是否合并仍待评审。                                         | 当前测试集无发布者供给全流程 E2E。                                             |
| D13 调用记录的可见范围           | 用户应能解释自己的实际服务和费用；内部渠道拓扑按角色控制，且不暴露凭据或其他用户资源。                                                                                                             | GR 路由记录覆盖最终组及结算，角色化展示与隐私边界尚未完整验收。                |
| 个人渠道收费分成与结算           | 已确认外部上游套餐成本由个人所有者承担；成功供给收入按平台设置的比例分成，周期结束后确认，首期结算币种为 CNY。比例数值、可分配收入基数和退款/风险规则仍需计费设计确认。                            | 当前无个人渠道收费组收入分成 E2E。                                             |

后续新增或扩展用例时，先确认其产品决策已定，再赋予 RT/GR 用例 ID 和发布验收状态。待评审内容只保留为决策记录，不标记为当前功能要求。

---

## 一、服务健康与公共信息

### RT-API-001 GET /status 返回路由配置

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:Router API 在 `ROUTER_BASE_URL` 可达。
- 步骤:
  1. GET `/api/v1/public/status`。
- 预期结果:200;`success=true`;`data.system_name` 非空;`data.register_enabled`、`data.wallet_login`、`data.password_login_enabled` 均为布尔;含 `version`、`quota_per_unit`、`jwt_expire_hours` 等字段。

### RT-API-081 liveness 与 readiness 区分进程和共享依赖

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:Router API 已启动，PostgreSQL 与必需的 Redis 均可连接。
- 步骤:
  1. GET `/healthz`。
  2. GET `/readyz`。
- 预期结果:`/healthz` 返回 `200` 与 `{"status":"alive"}`;`/readyz` 返回 `200`、`status=ready`，并表明 `dependencies.postgres=true`、`dependencies.redis=true`。

### RT-API-002 GET /topup/plans 返回充值套餐列表

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. GET `/api/v1/public/topup/plans`。
- 预期结果:200;`success=true`;`data` 为套餐数组(可能为空但字段合法)。

### RT-API-003 GET /billing/currencies 返回可用计费货币

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/public-info.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. GET `/api/v1/public/billing/currencies`。
- 预期结果:200;`success=true`;`data` 为对象,含 `default_currency` 与 `items` 数组,每项含货币代码 `code`(如 CNY/USD)。

### RT-API-004 公共内容端点(/about、/notice、/home_page_content)返回内容

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/public-info.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 依次 GET `/api/v1/public/about`、`/api/v1/public/notice`、`/api/v1/public/home_page_content`。
- 预期结果:三者均返回 200 且 `success=true`;`data` 为字符串(可为空,取自后台配置项)。

### RT-UI-001 管理后台 HTML 页面渲染且标题含 Router

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 浏览器打开 `ROUTER_WEB_URL`。
- 预期结果:页面标题匹配 `/Router/`;内嵌 React 后台正常挂载。

### RT-UI-002 根 URL 响应 2xx 且渲染非空内容

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/smoke.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. GET `/` 断言状态码 < 500。
  2. 浏览器打开 `/`,读取 `body` 文本。
- 预期结果:根路由响应 2xx;body 文本长度 > 0(SPA 已渲染)。

### RT-UI-003 服务不可用时优雅跳过 Router 全部用例

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/smoke.spec.ts
- 前置条件:`ROUTER_WEB_URL` 未配置或 UI 服务不可达。
- 步骤:
  1. 尝试以 3s 超时 GET `/`。
- 预期结果:未配置或连接失败时用例 `test.skip`,不产生误报失败。

---

## 二、兼容钱包消息签名鉴权 API

本节验证 Router 仍提供的旧式地址挑战与 `personal_sign` 验签接口。它不符合 EIP-4361 消息格式，也不是登录页默认的钱包身份登录。默认钱包入口使用夜莺钱包身份会话和 VP，见本文件“十三、钱包身份登录”。

### RT-API-005 challenge 返回自定义格式消息并绑定钱包地址

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:服务可达;测试钱包地址已绑定账户(或后台开启自动注册)。
- 步骤:
  1. POST `/api/v1/public/common/auth/challenge`,body `{address}`。
- 预期结果:200;`success=true`;`data.message` 含 `Login to`、含地址(大小写不敏感)、含 `data.nonce`;`data.nonce` 为十六进制;含 `data.expires_at`。

### RT-API-006 verify 签名后返回绑定钱包的 JWT

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts(helpers/auth.ts `loginWithWallet`)
- 前置条件:配置 `ROUTER_WALLET_PRIVATE_KEY`。
- 步骤:
  1. challenge 取回 message/nonce。
  2. 用私钥 `personal_sign` 消息。
  3. POST `/api/v1/public/common/auth/verify`,body `{address, signature, nonce, message}`。
- 预期结果:200;`success=true`;`data.token` 为三段式 JWT;`data.user.wallet_address` 与钱包地址一致;含 `data.expires_at`。

### RT-API-007 challenge 拒绝非法/缺失地址

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 分别 POST challenge:body 缺 `address`;`address` 为非以太坊格式串。
- 预期结果:两次均返回 `success=false`、消息含“address”(实测消息为“参数错误,缺少 address”,HTTP 200,proto 信封无顶层 `code`)。

### RT-API-008 challenge 拒绝未绑定且未开启自动注册的地址

- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 优先级:P1
- 类型:API
- 实现见 `products/router/tests/auth-negative.spec.ts`。本地源码批次额外启动一个关闭钱包自动注册和 OpenAI 兼容路由的 Router 实例，使用独立的 PostgreSQL 库。
- 前置条件:后台 `AutoRegisterEnabled=false`;使用一个从未绑定账户的随机地址。
- 步骤:
  1. POST challenge,body `{address: <未绑定地址>}`。
- 预期结果:`success=false`、`code=5`、消息含“钱包未绑定账户,请先绑定或由管理员开启自动注册”。

### RT-API-009 verify 拒绝错误私钥签名

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 对地址 A 发起 challenge。
  2. 用不同私钥 B 对 message 签名。
  3. POST verify,body `{address: A, signature: B签名, nonce, message}`。
- 预期结果:`success=false`、消息“签名地址与请求地址不一致”;未下发 token(HTTP 200 proto 信封,`code` 被 `writeProtoError` 丢弃,不在响应体内)。

### RT-API-010 verify 缺少签名或 nonce 时报错

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 前置条件:已完成一次 challenge。
- 步骤:
  1. POST verify,body 缺 `signature` 或缺 `nonce`。
- 预期结果:`success=false`、消息“缺少签名或 nonce”。

### RT-API-011 同地址重复 challenge 使旧 nonce 失效(覆盖语义)

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 前置条件:配置钱包私钥。
- 步骤:
  1. 对地址发起第 1 次 challenge,记录 message1/nonce1。
  2. 对同一地址发起第 2 次 challenge,得 nonce2。
  3. 用 nonce1/message1 的签名去 verify。
- 预期结果:第 1 个 nonce 已被最新挑战覆盖,verify 失败,消息“nonce 无效或已过期”。(证明 `GetWalletNonce` 每地址仅存一个 nonce 的并发风险;实现须放入 `serial` describe。)

### RT-API-012 verify 使用已过期/已消费 nonce 报错

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 前置条件:配置钱包私钥。
- 步骤:
  1. 正常完成一次 challenge→verify(消费 nonce)。
  2. 用同一 message/nonce 再次 verify。
- 预期结果:第二次 `success=false`,消息“nonce 无效或已过期”(nonce 一次性)。

### RT-API-013 refreshToken 换发新 token 且拒绝非法 token

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts:168
- 前置条件:已获得有效 token。
- 步骤:
  1. POST `/api/v1/public/common/auth/refreshToken`,携带 `Authorization: Bearer <token>`。
  2. 再用伪造/过期 token 调用。
- 预期结果:有效 token 返回新 token 与 `expires_at`;非法 token 返回消息“token 无效或已过期”(proto 信封 HTTP 200,`writeProtoError` 丢弃顶层 `code`,故实测无文档所称的 `code=3`)。

### RT-API-014 地址大小写不敏感登录(非 EIP-55 校验)

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts:212
- 前置条件:配置钱包私钥。
- 步骤:
  1. 用全大写(非 checksum)地址完成 challenge→sign→verify。
- 预期结果:登录成功(`IsValidEthAddress` 为正则校验,非 EIP-55 校验和;地址被 `NormalizeWalletAddress` 归一化为小写)。

### RT-API-015 auth 端点受 CriticalRateLimit 限流

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth-negative.spec.ts
- 源码批次使用 `ROUTER_RESTRICTED_BASE_URL` 指向独立受限实例，阈值固定为每 30 秒 20 次，25 次请求必须包含 429。普通部署未配置受限实例且观察不到 429 时仍明确跳过，不能据此声称鉴权限流已生效。
- 前置条件:服务可达。
- 步骤:
  1. 在短时间内高频调用 `/auth/challenge`(超过限流阈值)。
- 预期结果:超阈后返回限流响应(429 或限流错误体),证明临界端点受保护。

---

## 三、鉴权与权限边界(混合信封)

### RT-API-016 JWT 解锁受保护 /profile 并返回 SDK 信封

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:已获得钱包 JWT。
- 步骤:
  1. GET `/api/v1/public/profile`,携带 `Authorization: Bearer <JWT>`。
- 预期结果:200;信封为 `{code:0, data, message, timestamp}`;`data.address` 与钱包地址一致(含 `did`、`issuedAt`)。

### RT-API-017 /profile 拒绝未鉴权请求

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/api.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 不带 Authorization GET `/api/v1/public/profile`。
- 预期结果:401 或 403;消息“Missing access token”。

### RT-API-018 混合信封契约:verify 与 profile 信封形态不同

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:已完成 verify。
- 步骤:
  1. 断言 verify 响应形如 `{success, data, message}`(顶层无 `code`)。
  2. 断言 profile 响应形如 `{code, data, message, timestamp}`(顶层无 `success`)。
- 预期结果:两端点信封字段互不相同;测试须按端点各自断言,避免跨信封误用(本产品真实缺陷来源)。
- 备注(与文档不符):实测 `/user/*`(self/dashboard/quota 等)返回的是 proto 信封 `{success,data,message}`,而非文档所称的 SDK 信封 `{code,...}`;仅 `/profile` 使用 `{code,data,message,timestamp}`。

### RT-API-019 UserAuth 端点无 JWT 返回未授权

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 不带 Authorization 依次 GET `/api/v1/public/user/self`、`/user/dashboard`、`/user/quota/summary`。
- 预期结果:均返回 401(或等价未授权响应)。

### RT-API-020 Token CRUD 端点无 JWT 返回未授权

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 不带 Authorization GET `/api/v1/public/token/`、POST `/token/`。
- 预期结果:均返回 401,不泄露令牌数据。

### RT-API-021 普通用户 JWT 访问 admin/* 返回权限不足

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:持有普通用户(非 admin/root)钱包 JWT。
- 步骤:
  1. 携带用户 JWT GET `/api/v1/admin/user/`、`/api/v1/admin/dashboard/`。
- 预期结果:`AdminAuth` 拦截、用户越权被拒。实测返回 HTTP 200 + `{success:false, message:"无权进行此操作，权限不足"}`(非 403 状态码);测试同时兼容 403。

### RT-API-022 verify 返回的 user.id 尾部空格需 trim

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:已完成 verify。
- 步骤:
  1. 读取 `data.user.id`,做严格字符串比较前先 `.trim()`。
- 预期结果:原始 `user.id` 可能带尾部空格;`.trim()` 后与后续接口返回的 id 一致(数据契约健壮性)。

### RT-API-023 token/status 需 TokenAuth(API Key)而非用户 JWT

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:已创建一个 API token(sk-…)。
- 步骤:
  1. 用 `Authorization: Bearer sk-<token>` GET `/api/v1/public/token/status`。
  2. 用用户会话 JWT 调用同端点。
- 预期结果:用户 JWT 不被 `TokenAuth` 接受(返回 401 one-api 错误信封 `{error:{message,type}}`);无凭证亦 401。真实 API Key 返回额度状态一支因账号无可用模型无法创建令牌而未覆盖。

---

## 四、管理后台 UI 与登录导航

### RT-UI-004 落地页渲染管理后台外壳

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/user-flow.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 打开 `/`,等待 networkidle。
- 预期结果:`body` 可见且文本长度 > 50(非空白/非 404)。

### RT-UI-005 导航暴露至少一个可交互入口

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/user-flow.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 打开 `/`,统计 `a[href], button, [role]` 数量。
- 预期结果:数量 > 0(钱包驱动 SPA 至少有登录按钮)。

### RT-UI-006 登录/钱包连接入口可被发现

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/user-flow.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 打开 `/`,查询 input/button/a 等可交互元素。
- 预期结果:存在可交互入口(钱包登录/身份登录)。

### RT-UI-007 未登录访问 /workspace/* 重定向到 /login

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/login-redirect.spec.ts
- 前置条件:未注入会话(localStorage 无 `user`)。
- 步骤:
  1. 直接打开 `/workspace/token`。
- 预期结果:`PrivateRoute` 拦截并跳转 `/login?redirect=%2Fworkspace%2Ftoken`(路径经 `encodeURIComponent`);登录页外壳(`.router-login-page`)渲染。

### RT-UI-008 登录页默认渲染钱包登录模式

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/login-ui.spec.ts
- 前置条件:未登录。
- 步骤:
  1. 打开 `/login`。
- 预期结果:默认 `authMode='wallet'`;显示钱包登录按钮 `.router-wallet-button`(文案“钱包登陆/Wallet Login”);标题 `#login-title` 存在。

### RT-UI-009 登录页切换到通行证/passkey 模式渲染二维码

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/login-ui.spec.ts
- 前置条件:在 `/login`。
- 步骤:
  1. 点击右上角切换角标 `.router-login-mode-corner`。
- 预期结果:渲染 `.router-identity-login-panel`;发起 `POST /api/v1/public/auth/identity/passkey/login/session` 并渲染 `AppQRCode`;显示本地打开链接 `.router-identity-local-link`。

### RT-UI-010 无钱包插件时显示未检测告警

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/login-ui.spec.ts
- 前置条件:浏览器未注入钱包 provider(无 `window.ethereum`)。
- 步骤:
  1. 打开 `/login`,点击钱包登录按钮。
- 预期结果:显示告警 `.router-auth-message`(“未检测到钱包插件…”),不发起签名。

### RT-UI-032 通行证状态轮询收到 429 后停止自动重试

- 优先级:P1
- 类型:UI + API 错误处理
- 状态:✅ 已实现 — products/router/tests/login-ui.spec.ts
- 前置条件:Router 登录页；mock 会话创建成功、首个状态查询为 pending、后续查询返回 HTTP 429。
- 步骤:
  1. 切换到通行证登录模式。
  2. 等待状态查询返回 429，再等待多个轮询周期。
- 预期结果:登录面板显示限流提示与重新发起登录入口；状态端点只被请求两次，之后不再自动轮询。

### RT-UI-011 已鉴权用户侧栏导航渲染分组

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-nav.spec.ts:27
- 前置条件:已注入钱包会话(`seedWalletSession`)。
- 步骤:
  1. 打开任一 `/workspace/*` 页。
- 预期结果：个人区侧栏可达模型中心、令牌、我的渠道和额度。比较报价从我的渠道下的路由策略进入。

### RT-UI-012 语言切换(中文/English)

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-nav.spec.ts:48
- 前置条件:已进入后台任意页。
- 步骤:
  1. 点击 Header 语言下拉 `.router-header-dropdown`,选择另一语言。
- 预期结果:模型中心和令牌菜单随语言切换，中文显示“令牌”，英文显示“API Tokens”。

### RT-UI-013 用户下拉“退出/Logout”登出并清理会话

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/session-ui.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开用户下拉,点击“退出/Logout”。
- 预期结果:调用 `/api/v1/public/user/logout`;localStorage 中 `user`/`wallet_token` 被清除;跳转回登录页。

### RT-UI-014 普通用户访问 /admin/* 被重定向到工作台

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/session-ui.spec.ts
- 前置条件:普通用户会话(非 admin)。
- 步骤:
  1. 直接打开 `/admin/dashboard`。
- 预期结果:`AdminOnlyRoute` 判定 `isAdmin()=false`,重定向到 `/workspace/entry`。

### RT-UI-034 管理员用户详情的支付记录标签正常渲染且无页面异常

- 优先级:P1
- 类型:UI + 页面异常
- 状态:✅ 已实现 — products/router/tests/admin-user-detail.spec.ts
- 前置条件:配置 `ROUTER_ADMIN_PRIVATE_KEY`，对应账户具有管理员权限。
- 步骤:
  1. 使用管理员账户登录，打开 `/admin/user/detail/:id`，其中 `:id` 使用当前管理员的用户 ID。
  2. 点击“支付记录/Payment Records”标签，等待支付记录列表挂载。
  3. 收集整个导航和交互期间的 Playwright `pageerror`。
- 预期结果:支付记录列表可见，且页面未抛出 JavaScript 异常。该用例覆盖用户详情中的支付记录组件初始化和渲染，不以接口成功作为页面正常的替代断言。

### RT-UI-035 过期会话恢复成功后继续保持登录

- 优先级:P1
- 类型:UI + 会话恢复
- 状态:✅ 已实现 — products/router/tests/session-recovery.spec.ts
- 前置条件:浏览器已有用户缓存和过期的 Wallet access token;刷新端点返回有效新 Token,`GET /api/v1/public/user/self` 返回当前用户。
- 步骤:重新载入已登录的 Router 页面,等待会话恢复。
- 预期结果:客户端调用刷新端点并重新取得用户资料;新 Token 写入 SDK Token 存储和用户缓存;用户保持在原工作区,不跳转登录页。该用例模拟长时间离开后重新打开页面时可恢复的情况。

### RT-UI-036 刷新凭证失效后跳转登录页

仅保留旧用户缓存时，资料接口返回 401 后应清除缓存。重新打开登录页并触发网络恢复事件，页面应保持稳定。

- 优先级:P1
- 类型:UI + 会话恢复
- 状态:✅ 已实现 — products/router/tests/session-recovery.spec.ts
- 前置条件:浏览器已有用户缓存和过期的 Wallet access token;刷新端点明确返回 HTTP 401,用户资料端点也拒绝旧 Token。
- 步骤:重新载入已登录的 Router 页面,等待会话恢复完成。
- 预期结果:会话无法恢复时清除失效的本地用户与 Token,跳转 `/login?expired=...`;登录页正常呈现且不因旧会话重复跳转。

### RT-UI-037 连续资料请求网络失败后后台恢复会话

- 优先级:P1
- 类型:UI + 网络恢复
- 状态:✅ 已实现 — products/router/tests/session-recovery.spec.ts
- 前置条件:浏览器有用户缓存;资料端点连续三次遇到网络错误,随后恢复。
- 步骤:重新载入已登录的 Router 页面,等待后台会话恢复重试。
- 预期结果:网络错误不显示给用户、不清除会话、不转登录页;Router 在短暂请求重试耗尽后继续后台退避重试;网络恢复后资料校验成功并回到原工作区。

### RT-UI-044 钱包刷新网络失败后后台恢复会话

- 优先级:P1
- 类型:UI + 会话恢复
- 状态:✅ 已实现 — products/router/tests/session-recovery.spec.ts
- 前置条件:浏览器已有有效会话;资料请求返回 401;首次钱包刷新遇到网络错误,下一次钱包刷新成功。
- 步骤:打开原工作区并等待后台会话恢复。
- 预期结果:刷新网络故障不提示 Network Error、不清除缓存或转登录页;Router 后台重试资料和钱包刷新;刷新成功后更新令牌及用户资料并保持原工作区。

### RT-UI-038 工作区偏好、双标签和后台深链

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-switch.spec.ts
  管理员首次进入根路径落到个人首页。个人用户名菜单提供个人首页、账户、调用日志、Router 指南、CLI 指南和退出登录。主动切换后回到根路径进入值班台。另一标签保留原个人模型页且只调用个人接口。换一个管理员账号后默认进入个人区。

### RT-UI-039 未保存的渠道表单

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-switch.spec.ts
  在后台输入渠道标识后切换，选择“留在此页”保留输入和 URL，再次切换并确认放弃后进入个人首页。

### RT-UI-040 移动切换与撤权

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-switch.spec.ts
  320px 宽屏幕在抽屉切到后台；390px 宽屏幕恢复连接时重新取得普通用户权限，返回个人区。从抽屉进入本人日志后访问后台深链，应再次返回个人区。

### RT-UI-041 权限查询失败后原地重试

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-switch.spec.ts
  打开含筛选参数和锚点的后台链接，首次个人资料查询失败时保留 URL 并提供重试。查询恢复后渲染后台，保留原目的地。访问同级用户详情受限时显示操作错误，仍可留在管理后台。

### RT-UI-042 跨标签退出、更换账号与登录回跳

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-switch.spec.ts
  在手机标签退出同一账号，桌面后台标签应进入登录页并保留完整目的地址。用通行证重新登录后回到原页。再更换共享账号，原后台标签按服务端返回的新权限回到个人区。浏览器用例模拟身份服务完成认证后的响应。

以上五项均由 `products/router/tests/workspace-switch.spec.ts` 实现。用例打开实际 Router 前端，以浏览器内接口响应模拟账号和权限变化。

### RT-UI-015 /workspace/entry 依据 API 调用进度重定向

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-nav.spec.ts:81
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/entry`。
- 预期结果:读取 `/api/v1/public/user/onboarding/progress` 并返回可用模型、令牌和成功调用三个布尔状态;已有成功 API 调用 → 跳 `/workspace/topup?tab=quota`;尚无成功调用 → 跳 `/workspace/start`。

### RT-UI-047 开始使用页按模型访问展示下一步

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-start.spec.ts
- 前置条件:已注入钱包会话。浏览器按阶段模拟开始使用进度接口，不创建套餐、渠道、令牌或调用记录。
- 步骤:
  1. 模拟无可用模型，打开 `/workspace/start`。
  2. 点击购买套餐/充值、配置个人渠道，检查分别进入对应页面。
  3. 依次模拟有模型但无令牌、有令牌未调用、三个步骤均完成，并检查创建令牌和使用说明入口。
  4. 已有令牌和历史成功调用后模拟模型访问失效。
  5. 模拟进度接口失败，检查页面状态并触发重试。
- 预期结果:依次只突出获取模型、创建令牌、发起调用三个步骤。无模型时可前往购买套餐/充值或配置个人渠道，未到步骤不可提前创建令牌。后续步骤只在前置条件满足时计入进度。进度环与页面一致。完成后只保留聊天页和使用说明入口。接口失败时不显示零进度，重试恢复后展示当前进度。390px 与 320px 手机宽度下操作均可见且无横向溢出。

---

## 五、工作台只读页面

### RT-UI-016 额度总览页展示额度统计

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/topup?tab=quota`。
- 预期结果：展示剩余、已用、总额度、账户余额和今日套餐剩余，另有令牌数与近期请求统计。

### RT-UI-017 令牌列表页渲染表格与新增按钮

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/token`。
- 预期结果:`.router-list-table` 和“新增令牌 / Add API Token”按钮可见。

### RT-UI-018 日志页渲染“路由异常概览”标题

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/log`。
- 预期结果:`<h2>`“路由异常概览/Route Anomaly Overview”可见(独立于异常拉取,稳定渲染)。

### RT-UI-033 日志起止时间筛选标注清晰并拒绝倒置范围

- 优先级:P2
- 类型:UI + 表单校验
- 状态:✅ 已实现 — products/router/tests/log-time-filter.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/log`,添加“起止时间/Time Range”筛选。
  2. 检查开始时间与截止时间输入的可访问名称。
  3. 填写开始时间晚于截止时间并确认，再修正为合法范围并确认。
- 预期结果:桌面端两个带标签的时间输入同一行显示,中间以“-”分隔;窄屏下可纵向排布且无横向溢出。倒置范围提示修正且不应用;合法范围正常应用并写入查询条件。

### RT-UI-019 模型页渲染可用模型标签

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-nav.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/service/models`。
  2. 点击刷新按钮，检查模型状态请求成功且响应的 `success` 为真。
- 模型搜索栏应显示刷新入口。至少一张模型卡片应显示状态标签，或页面显示模型目录的空状态。其他区域的标签、加载占位和请求错误提示均不能使检查通过。

### RT-UI-020 额度总览页展示消费日历

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace-nav.spec.ts:123
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/topup?tab=quota`,定位 `.dashboard-spend-section`。
- 预期结果:`SpendingCalendar` 渲染在 `.dashboard-spend-stack` 内(消费日历可见)。

### RT-UI-021 服务购买页渲染套餐区与余额充值区

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/workspace.spec.ts
- 前置条件:已注入钱包会话。
- 步骤:
  1. 打开 `/workspace/service/pricing`。
- 预期结果:标题“购买/Purchase”;`#pricing-package-section`(套餐)与 `#pricing-balance-section`(余额充值)两区块均渲染;含“支付记录”链接 `.router-service-pricing-history-link`。

### RT-UI-022 令牌值复制与启用/禁用切换交互

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/token-ui.spec.ts(用自清理测试令牌执行复制→toast + 状态开关 PUT 切换并复位;账号无套餐权益时先创建临时 BYOK 测试模型,不访问上游)
- 前置条件:已注入会话;用例创建并清理专属令牌,缺少套餐权益时会临时创建 BYOK 模型且不调用上游。
- 步骤:
  1. 在令牌行点击复制图标;点击状态开关切换启用/禁用。
- 预期结果:复制成功提示出现;启用/禁用各触发一次成功的状态 PUT,并恢复原状态。

---

## 六、令牌(Token)生命周期

### RT-E2E-001 通过工作台创建令牌后删除(全流程 / 到后端门槛)

- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/router/tests/token-lifecycle.spec.ts
- 前置条件:配置钱包私钥。保留 `GET /user/models/available` 返回的真实分组与模型，仅在查询成功且默认路由没有可选模型时补一个测试模型，以启用“确认”按钮。
- 步骤:
  1. 注入会话,打开 `/workspace/token`,点“新增令牌”。
  2. 确认剩余消费限额默认使用 YYC，填写 `812345` 和名称 `e2e-tok-<ts>`，点“确认”触发真实 `POST /token/`。
  3. 有可用模型时断言“令牌已创建”、列表出现该行，`finally` 用 Bearer 调 `DELETE /token/:id` 并确认清理成功。无可用模型时断言到达后端门槛消息。
- 预期结果:请求体中的 `name` 和 `remaining_amount` 与输入一致，`unlimited_quota` 为 false，`group_route_order` 包含接口返回的所有有效分组。账号有可用模型时走「创建→列表可见→删除」完整闭环,无权益时断言到达后端模型门槛。该用例不创建付费资源。

### RT-API-024 POST /token/ 创建令牌返回 key

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts
- 前置条件:账户存在可用模型(有额度)。
- 步骤:
  1. 携带用户 JWT POST `/api/v1/public/token/`,body `{name}`。
- 预期结果:有可用模型时 `success=true`、`data` 含新令牌 id 与 key,随后 `finally` 删除;无可用模型时命中后端「暂无可用模型」门槛(未写入)。

### RT-API-025 POST /token/ 无可用模型时被门槛拦截

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts
- 前置条件:账户无可用模型(未购买/未充值)。
- 步骤:
  1. 携带用户 JWT POST `/token/`,body `{name}`。
- 预期结果:`success=false`;消息匹配“暂无可用模型/购买套餐”等门槛提示;未创建令牌。若并发用例恰好创建临时 BYOK 模型导致本门槛不可达,清理意外创建的令牌并据实跳过;串行运行时可稳定验证无权益分支。

### RT-API-026 POST /token/ 参数校验

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts:78
- 前置条件:持有用户 JWT。
- 步骤:
  1. POST `/token/` body `name` 超过 30 字符(如 31 个字符)。
- 预期结果:`success=false`;`message` 含「参数错误」/「令牌名称过长」;不写入、不下发 key。备注:后端 `validateToken` 仅拒名称 >30(在可用模型门槛之前触发,与账号额度无关),**空 `name` 合法被接受**,故以「名称过长」作为确定性参数校验边界。

### RT-API-027 GET /token/ 列表含新建令牌且 /token/:id 返回详情

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts
- 前置条件:已创建 1 个令牌。
- 步骤:
  1. GET `/token/` 列表。
  2. GET `/token/:id` 详情。
- 预期结果:列表返回 `success=true` 且 `data` 为数组、含分页 `meta`;用本测试创建的令牌读取 `/token/:id`,详情 id 一致。账号无套餐权益时先创建临时 BYOK 测试模型,不访问上游,最终清理令牌与连接。

### RT-API-028 PUT /token/ 更新令牌名称

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts(用自清理测试令牌执行 PUT 更新回环并 GET 校验;账号无套餐权益时先创建临时 BYOK 测试模型,不访问上游)
- 前置条件:已创建 1 个令牌。
- 步骤:
  1. 用本测试创建的令牌执行 PUT `/token/`,body 含 id 与新名称。
- 预期结果:`success=true`;GET 详情反映新名称。

### RT-API-029 DELETE /token/:id 删除且幂等

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts
- 前置条件:已创建 1 个令牌。
- 步骤:
  1. DELETE `/token/:id`;GET 列表确认消失。
  2. 再次 DELETE 同一 id。
- 预期结果:首删成功、列表不再出现;重复删除返回受控结果(`success=false` 或幂等成功),不产生 5xx。

### RT-API-030 GET /token/search 按名称搜索

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts
- 前置条件:已创建带唯一名称前缀的令牌。
- 步骤:
  1. GET `/token/search?keyword=<前缀>`。
- 预期结果:返回 `success=true` 且 `data` 为数组;不匹配的唯一 keyword 返回空数组(无误命中)。创建令牌受可用模型门槛限制,故以「不命中」方向验证搜索契约。

### RT-API-031 token/status 以 API Key 返回额度状态

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/token-api.spec.ts(通过自清理测试令牌的 API Key 读取 token/status;账号无套餐权益时先创建临时 BYOK 测试模型,不访问上游)
- 前置条件:已创建并取得令牌 key。
- 步骤:
  1. 用 `Authorization: Bearer <key>` GET `/token/status`(API 返回的原始 key 为 48 位、**无 `sk-` 前缀**;`sk-` 仅前端 `renderFullToken` 展示/cURL 时附加)。
- 预期结果:返回该 API Token 的剩余消费限额（YYC）和请求次数。核对用例创建的不限额凭证，`unlimited_quota` 与 `unlimited_request_count` 均为 true，数量字段不能解释为账户余额。

### RT-UI-023 令牌编辑页修改名称并保存

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/token-ui.spec.ts(本测试自带专属测试令牌以避免与其它 token 规格并发竞争;点击「编辑」进入编辑态、改名保存、断言 PUT 200 success 并清理令牌与临时 BYOK 连接)
- 前置条件:已注入会话。
- 步骤:
  1. 用用户 JWT 铸造专属测试令牌,跳到 `/workspace/token/:id`(EditToken)。
  2. 点击编辑,修改名称并保存。
- 预期结果:保存成功;后端 PUT 请求成功且 token detail 页面保持正常。

---

## 七、充值与订单生命周期

### RT-E2E-002 立即充值打开支付弹窗并创建订单(到下单边界)

- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/router/tests/topup.spec.ts
- 前置条件:配置钱包私钥;stub `GET /user/topup/plans`(合成套餐)与 `POST /user/topup/orders`(返回 pending + `about:blank`)。
- 步骤:
  1. 注入会话,打开 `/workspace/service/pricing`。
  2. 在充值卡片核对付款金额 `CNY 10.00` 和预计到账 `Ɏ5,000,000`，检查无法折算的档位不可购买，再点击可用档位的“立即充值”。
- 预期结果:先打开支付弹窗,再触发 `POST /user/topup/orders`;请求体 `business_type='balance_topup'`、`plan_id` 正确;订单返回 pending。模拟订单查询返回 `paid`，仅显示支付成功。重新同步返回 `fulfilled` 后，按订单 `display_credit_amount` 展示实际到账 `Ɏ4,750,002`，与档位预估值和原始 `quota` 区分。所有支付请求均由测试拦截。

### RT-API-032 POST /user/topup/orders 创建 balance_topup 订单

- 状态:✅ 已实现 — products/router/tests/topup-orders.spec.ts
- 优先级:P1
- 类型:API
- 实现见 `products/router/tests/topup-orders.spec.ts`。本地源码模式在本批数据库里创建充值方案，使用 redirect 模式运行。
- 前置条件:持有用户 JWT;stub 外部支付网关或断言到下单边界。
- 步骤:
  1. POST `/user/topup/orders`,body `{business_type:'balance_topup', plan_id}`。
- 预期结果:`success=true`;`data.status='pending'`(或 created);含 `id`、`transaction_id`、`redirect_url`。

### RT-API-033 GET /user/topup/orders 列表与 /orders/:id 详情

- 状态:✅ 已实现 — products/router/tests/topup-orders.spec.ts
- 优先级:P1
- 类型:API
- 实现见 `products/router/tests/topup-orders.spec.ts`。本地源码模式在本批数据库里创建充值方案，使用 redirect 模式运行。
- 前置条件:已创建至少 1 个订单。
- 步骤:
  1. GET `/user/topup/orders`。
  2. GET `/user/topup/orders/:id`。
- 预期结果:列表含该订单;详情返回金额、货币、状态等字段。

### RT-API-034 POST /orders/:id/refresh 刷新订单状态

- 状态:✅ 已实现 — products/router/tests/topup-orders.spec.ts
- 优先级:P1
- 类型:API
- 实现见 `products/router/tests/topup-orders.spec.ts`。本地源码模式在本批数据库里创建充值方案，使用 redirect 模式运行。
- 前置条件:存在 pending 订单。
- 步骤:
  1. POST `/user/topup/orders/:id/refresh`。
- 预期结果:触发向支付方查询并回写状态;返回归一化后的最新状态(created/pending/paid/fulfilled 之一)。

### RT-API-035 POST /orders/:id/cancel 取消 pending 订单

- 状态:✅ 已实现 — products/router/tests/topup-orders.spec.ts
- 优先级:P1
- 类型:API
- 实现见 `products/router/tests/topup-orders.spec.ts`。本地源码模式在本批数据库里创建充值方案，使用 redirect 模式运行。
- 前置条件:存在 pending 订单。
- 步骤:
  1. POST `/user/topup/orders/:id/cancel`。
- 预期结果:`success=true`;订单状态变为 `canceled`;已支付订单不可取消(返回受控错误)。

### RT-API-036 POST /topup/package/preview 套餐购买预览

- 优先级:P2
- 类型:API
- 状态:✅ 已实现(无套餐时验证参数错误;有效套餐分支需可购套餐)— products/router/tests/topup-balance.spec.ts:112
- 本地源码批次通过管理员 API 创建测试套餐，预览时按该套餐 ID 选择。
- 步骤:
  1. POST `/user/topup/package/preview`,body 含套餐/操作类型。
- 预期结果:空 `package_id` 返回“套餐 ID 不能为空”;取 `GET /user/packages` 的有效套餐预览返回 `success=true`、`target_package_id` 一致、`payable_amount` 为数值、`payable_currency` 非空,不实际下单。

### RT-API-037 支付回调履约一次，失败订单不入账

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/topup-orders.spec.ts
- 优先级 P2。实现见 `products/router/tests/topup-orders.spec.ts`。
- 在批次专用数据库中使用新钱包创建订单，通过回环接口和每批单独生成的支付回调凭证提交 pending、paid。检查订单已履约、充值余额增加了订单对应的额度。
- 再次通知同一笔支付，余额与首次履约后相同。另一笔订单收到 failed 后，检查失败状态和充值余额。取消订单见 RT-API-035。

### RT-UI-024 套餐购买页展示订阅套餐卡片

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/pricing-ui.spec.ts:25
- 前置条件:已注入会话。
- 步骤:
  1. 打开 `/workspace/service/pricing`,定位 `#pricing-package-section`。
- 预期结果:有可购套餐时,`.router-package-purchase-card` 显示套餐名与价格;套餐列表为空时显示「暂无可购买套餐」空状态(PackagePurchasePage)。

---

## 八、余额与兑换码

### RT-UI-025 工作台展示账户余额、总额度、已用和剩余额度

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/pricing-ui.spec.ts
- 使用已登录的钱包打开 `/workspace/topup`，保留 USD 显示偏好，切换到完整数值。对照本次页面实际取得的 `/api/v1/public/user/quota/overview` 响应，核对三项额度的标签、整数数值和夜莺币前缀 `Ɏ`。账户余额单独显示 `balance.current_amount`，与套餐合计的剩余额度分开。
- 充值、兑换和赠送三类余额的 API 契约见 RT-API-038。

### RT-UI-046 中文额度简写与精确查看

- 在 `products/router/tests/pricing-ui.spec.ts` 中通过 `ROUTER_WEB_URL` 打开实际页面并模拟额度接口，无需钱包。
- 桌面和手机宽度下，核对概览、额度卡和消费日历的夜莺币金额，简写为 `Ɏ26.99亿`，完整数值为 `Ɏ2,699,129,301`，零余额显示 `Ɏ0`。次数套餐仍按次显示。日历单位选择保留 `YYC`，切换到美元或模型词元后核对对应数值和单位。确认侧栏中文令牌名称，检查手机页面没有横向溢出。

### RT-E2E-003 从工作台提交无效兑换码并显示错误

- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — products/router/tests/redeem.spec.ts
- 在 `/workspace/topup` 的额度操作区按可见文字找到「兑换码」或「Redeem code」按钮。点击后在弹窗中输入本次生成的无效码并确认。
- 检查页面发往 `POST /api/v1/public/user/topup` 的兑换码与输入一致，接口返回兑换码无效，页面展示相同的错误提示。

### RT-API-038 GET /user/topup/balance/summary 返回余额汇总

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/topup-balance.spec.ts:27
- 前置条件:持有用户 JWT。
- 步骤:
  1. GET `/user/topup/balance/summary`。
- 响应为 200，包含充值、兑换、赠送、共享退款和其他余额。各组保留金额（含待核实）加上共享退款应等于账户总额。

### RT-API-039 GET 余额批次与流水

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/topup-balance.spec.ts:56
- 前置条件:持有用户 JWT。
- 步骤:
  1. GET `/user/topup/balance/lots`、`/user/topup/balance/transactions`。
- 预期结果:200;分别返回余额批次列表与批次流水(`items` 数组、`total` 数值;可为空但结构合法)。

### RT-BAL-001 余额归属与兑换归档

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/balance-group.spec.ts
  实现见 `products/router/tests/balance-group.spec.ts`。
- 使用隔离测试账号和专用分组，创建 A 组充值档位，赠送后将档位改挂 B 组。核对历史批次仍属 A，新赠送属于 B，分组可用余额与账户总额相符。无档位新充值应被拒绝。
- 核销 A 组兑换码，验证不能删除或重新启用，归档后管理列表隐藏，详情仍为已核销。余额批次、流水和用户权益不变。
- 分组停用后保留原 ID 和账户余额，恢复同一组后重新生效。测试不得改动现有业务分组或触发真实支付。
- 历史补录、证据冲突、跨版本回调与按到期顺序扣减由 Router 迁移和账务集成测试验证。

### RT-BAL-002 跨组故障转移只扣命中组余额

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/group-route-order.spec.ts
  实现见 `products/router/tests/group-route-order.spec.ts`。
- 在隔离的分组路由环境中创建只持有 A、B 两组余额的用户，删除发放所用的档位。
- 让 A 组所有候选返回 503，并让 B 组成功。核对只有一笔成功消费，A 余额不变，B 的扣减额与成功日志和账户总额变化一致。

### RT-API-040 GET /user/topup/redemptions 返回兑换记录

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/topup-balance.spec.ts:83
- 前置条件:持有用户 JWT。
- 步骤:
  1. GET `/user/topup/redemptions`。
- 预期结果:200;返回当前用户兑换记录列表(`items` 数组、`total` 数值)。

---

## 九、个人中心与账户设置

### RT-UI-026 账户设置页加载并展示账户信息

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/user-account.spec.ts:79
- 前置条件:已注入会话。
- 步骤:
  1. 打开 `/workspace/setting`(PersonalSetting)。
- 预期结果:“账户信息”区块渲染;展示当前用户名与绑定钱包地址(只读 `input.router-section-input`,来自 `GET /user/self`);含“修改密码”入口。

### RT-E2E-004 修改用户名并持久化

- 优先级:P2
- 类型:E2E
- 状态:✅ 已实现 — products/router/tests/user-account.spec.ts:114
- 前置条件:已注入会话。
- 步骤:
  1. 在账户设置页点“编辑”进入可编辑态,填新用户名并“保存”(`PUT /user/self`)。
  2. 刷新页面重新加载。
- 预期结果:保存成功;刷新后显示新用户名(用户名有 max 长度约束,用短名)。
- 备注:测试用 finally 经 API 复原原用户名,side-effect neutral。

### RT-E2E-005 设置/修改密码

- 优先级:P2
- 类型:E2E
- 状态:✅ 已实现 — products/router/tests/user-account.spec.ts:172
- 前置条件:已注入会话。
- 步骤:
  1. 打开修改密码弹窗,填写并提交(`POST /user/self/password`)。
- 预期结果:提交成功提示;`has_password` 变为 true(设置)或密码更新成功。
- 备注:该账户已设密码,弹窗为“修改”模式(当前/新/确认三输入);测试提交一个足够长但错误的“当前密码”,断言服务受控返回 `success=false`、“当前密码错误”,证明请求闭环且不改动真实密码(非破坏性)。

### RT-API-041 用户聚合读接口返回数据

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/user-account.spec.ts:31
- 前置条件:持有用户 JWT。
- 步骤:
  1. GET `/user/dashboard`、`/user/spend/overview`、`/user/quota/summary`、`/user/quota/overview`。
- 预期结果:字段结构合法(空账户返回零值)。备注(与文档不符):实测四端点返回 proto 信封 `{success,data}` 而非文档所称 SDK `{code:0,...}`;dashboard 为数组、spend/overview 含 period 字段、quota/summary 含 user_id+daily、quota/overview 含 total_amount+balance。

### RT-API-042 GET /user/self 返回当前用户对象

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:持有用户 JWT。
- 步骤:
  1. GET `/api/v1/public/user/self`。
- 预期结果:200;`data` 含 id、username、wallet_address(与登录地址一致)、role、status。备注:实测信封为 proto `{success,data,message}`(非 SDK `{code,...}`);`id` 可能带尾部空格,比较前需 `.trim()`。

---

## 十、OpenAI 兼容模型与中继

### RT-API-043 GET /api/v1/public/models 以 API Key 列出模型

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/authz.spec.ts
- 前置条件:已创建 API token 且账户有可用模型。
- 步骤:
  1. 用 `Authorization: Bearer sk-<key>` GET `/api/v1/public/models`。
- 预期结果:返回 OpenAI 兼容模型列表(`data` 数组,每项含 `id`);`RetrieveModel` 对单模型返回详情。

### RT-API-044 POST /chat/completions 中继到上游返回补全

- 优先级:P0
- 类型:API
- 状态:✅ 已实现(边界) — products/router/tests/relay.spec.ts
- 前置条件:已创建 API token;账户有额度与可用模型;配置了真实/桩上游渠道。
- 步骤:
  1. 用 API Key POST `/api/v1/public/chat/completions`,body 含 `model` 与 `messages`。
- 预期结果:经 `TokenAuth + Distribute` 路由到渠道并返回补全响应;扣减对应额度。当前账号无 API Key/额度/可用模型,无法真跑,测试实现到 `TokenAuth` 授权边界:用户 JWT(非 API Key)被拒 401、one-api 错误信封 `{error:{message}}`,未路由上游。

### RT-API-045 中继端点无/非法 token 返回未授权

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/relay.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 不带 token 或用伪造 `sk-` POST `/chat/completions`。
- 预期结果:401(TokenAuth 拒绝),不路由到上游;无 token 消息为“未提供令牌”,伪造 `sk-` 亦 401。

### RT-API-046 未实现的中继端点返回 not implemented

- 优先级:P2
- 类型:API
- 状态:✅ 已实现(边界) — products/router/tests/relay.spec.ts:89
- 前置条件:已创建 API token。
- 步骤:
  1. 用 API Key 调用标注 `RelayNotImplemented` 的端点(如 `GET /files`、`POST /fine_tuning/jobs`)。
- 预期结果:返回“未实现”的受控响应,而非 5xx 崩溃。备注:当前账号无真实 API Key,用伪造 `sk-` 触达路由——端点已注册且被 `TokenAuth` 网关拦截(401 one-api 错误信封),证明其为受控注册端点而非崩溃;未真正命中 not-implemented 分支(需真实 key,外部支付边界)。

### RT-API-047 DISABLE_OPENAI_COMPAT 时旧 /v1/* 路径被禁用

- 状态:✅ 已实现 — products/router/tests/relay.spec.ts
- 优先级:P2
- 类型:API
- 实现见 `products/router/tests/relay.spec.ts`。本地源码批次额外启动一个关闭钱包自动注册和 OpenAI 兼容路由的 Router 实例，使用独立的 PostgreSQL 库。
- 前置条件:以 `DISABLE_OPENAI_COMPAT=true` 启动服务。
- 步骤:
  1. 请求旧 `/v1/chat/completions` 与 `/dashboard/*`。
  2. 请求 `/api/v1/public/chat/completions`。
- 预期结果:旧路径被禁用(404/关闭);`/api/v1/public/*` 仍作为唯一对外入口可用。

### RT-API-048 中继调用写入路由日志可查

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/relay.spec.ts:158
- 前置条件:已完成一次成功中继调用;持有用户 JWT。
- 步骤:
  1. GET `/api/v1/public/log`(UserAuth)查询本用户日志。
- 预期结果:列表返回 `success=true`、含分页 `meta` 与数组;有记录时 `/log/:id` 可查看单条详情,无记录时 `/log/nonexistent` 返回受控“日志不存在”。当前账号无真实中继调用(外部支付边界),按日志结构与详情/不存在两分支断言契约。

---

## 十一、个人供应商路由(BYOK)

> 个人供应商 = 普通用户自带上游(bring-your-own-key),用户级、非管理员、无功能开关。
> 端点在 `/api/v1/public/personal/channels/*`(`UserAuth`),连接只属于单个 `user_id`,
> 不进入运营 `channels` 表,以合成渠道 `personal:<连接ID>` 参与路由(默认策略 `personal_first`)。
> 信封 `{success, message, data}`;多数逻辑失败为 HTTP 200 + `success:false`,报文格式错误 400,未鉴权 401。
> 凭证(`api_key`)只写不回显:响应仅暴露 `credential_configured` 布尔,永不回显密钥。
> 备注:连接 ID 为 char36 尾部补空格(`"…ed    "`),用于 URL 前须 `.trim()`。

### RT-UI-043 编辑个人渠道时协议变更保存到服务端

- 优先级:P1
- 类型:UI + API
- 状态:✅ 已实现 — products/router/tests/personal-channel-ui.spec.ts
- 前置条件:使用隔离的 API fixture，个人工作区已有一条停用的 DeepSeek 渠道。
- 步骤:
  1. 编辑渠道，核对协议选项为 OpenAI、Anthropic、Gemini、Qwen、DeepSeek、MiniMax，将 OpenAI 改为 Anthropic，保留停用状态并保存。
  2. 重新加载页面，再次打开编辑窗口核对协议和启用状态。
  3. 依次验证明确启用、保持启用、明确停用三种保存操作，每次保存后重新加载页面。
  4. 将协议改为 DeepSeek、Base URL 改为服务根地址，再次保存并重新加载核对。
- 预期结果:首次保存请求携带 `protocol: "anthropic"` 和 `status: 2`，重新读取后协议为 Anthropic 且仍停用。后续三次请求的状态依次为 `1`、`1`、`2`，重新加载后的开关状态与保存值一致。最后一次保存和重新读取均为 `protocol: "deepseek"`，列表显示 DeepSeek 与服务根地址。

### PG-E2E-001 个人默认分组启停、令牌授权与目录恢复

- 优先级:P0
- 类型:UI / API
- 状态:✅ 已实现 — products/router/tests/personal-default-group.spec.ts
- 前置条件:隔离 Router 与同版本前端可访问，启用 Tester 的分组路由隔离配置，钱包可自动注册。
- 步骤:使用全新钱包创建个人渠道。在工作区启用分组，在令牌页显式选择个人组并创建令牌。关闭并重新启用分组，每次使用同一令牌读取模型目录并核对顺序。
- 预期结果:初始分组关闭，个人模型必须显式授权。关闭后模型从目录消失，顺序与渠道配置保留，重新启用后恢复。此场景不需要供应商密钥。

### RT-API-049 个人供应商连接 CRUD 全程,凭证只写不回显

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT(`ROUTER_WALLET_PRIVATE_KEY`)。
- 步骤:
  1. POST `/connections` 建连接(带 `api_key`);GET 列表/单条;PUT 改名(空 `api_key`);DELETE。
- 预期结果:创建返回 `{credential_configured:true}` 且响应体不含明文密钥、无 `api_key`/`key` 字段;
  列表含该连接且不泄露密钥;空 `api_key` 更新保留原凭证、`status:0` 保留原启用态;删除成功后列表不再含之。

### RT-API-050 创建必须提供 api_key

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT。
- 步骤:
  1. POST `/connections`,`api_key` 为空。
- 预期结果:`success:false`,报文精确为「API Key 不能为空」。

### RT-API-051 Base URL SSRF 防护

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT。
- 步骤:
  1. 分别以 `http://`、`localhost`、`127.0.0.1`、`10.x`、含用户信息、含查询串、含片段的 Base URL 创建连接。
- 预期结果:全部在创建时被拒(未接触上游),各自命中精确报文:仅支持 HTTPS / 不允许使用 localhost /
  内网保留地址 / 不允许包含用户信息 / 不允许包含查询参数 / 不允许包含片段。空 Base URL 允许(走协议默认端点)。

### RT-API-052 协议白名单

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT。
- 步骤:
  1. 依次用 openai/anthropic/gemini/ali/deepseek 创建;再用未知协议创建。
- 预期结果:白名单协议均成功;未知协议 `success:false`、报文「个人供应商协议不受支持」。

### RT-API-053 字段校验(名称/模型/报文格式)

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT。
- 步骤:
  1. 空名称、空模型数组、畸形 JSON 分别创建。
- 预期结果:「连接名称不能为空」/「至少选择一个模型」/ HTTP 400「请求格式无效」。

### RT-API-054 模型路由规则 upsert/list/delete + 策略与范围校验

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT;已有一条列出该模型的连接。
- 步骤:
  1. PUT `/models/routes` 合法策略;非法策略;范围外模型;GET 列表;DELETE;再 DELETE。
- 预期结果:合法成功;非法策略「路由策略无效」;范围外「模型不在当前账号可用范围内」;
  列表含该规则;删除成功;重复删除 `code:"personal_model_route_not_found"`、报文「模型路由规则不存在或无权访问」。

### RT-API-055 路由额度(routing-quota)形态

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT。
- 步骤:
  1. GET `/routing/quota`。
- 预期结果:`{unit:"request", unlimited:true, period:"YYYY-MM", used_requests:<number>, included_requests}`。
  个人调用绕过货币额度/计费(`UpstreamSource=personal_provider`)。

### RT-API-056 归属隔离:缺失/他人连接受控 not-found

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:持有普通用户 JWT。
- 步骤:
  1. 对不存在的连接 ID 执行 GET/PUT/DELETE。
- 预期结果:均 `success:false`、`code:"personal_provider_not_found"`、报文「个人供应商连接不存在或无权访问」;不泄露、不 5xx。

### RT-API-057 个人供应商端点需鉴权

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/personal-provider.spec.ts
- 前置条件:服务可达。
- 步骤:
  1. 无 token GET `/connections`、`/models/routes`、`/routing/quota`。
- 预期结果:均 HTTP 401。

### RT-API-058 经个人供应商中继补全(边界)

- 优先级:P1
- 类型:API
- 状态:⬜ 待实现 — 尚缺独立的个人渠道成功中继用例。
- 前置条件:隔离环境已配置受控个人上游和可用模型，个人默认分组已启用，API Token 获得相应模型授权。
- 步骤:
  1. 用 API Key 以个人供应商模型 POST `/chat/completions`。
- 预期结果:请求命中本人配置且已启用的个人渠道，受控上游收到正确模型和输入，客户端返回完整补全。历史版本曾出现 `unsupported_channel_endpoint`，该历史结果不足以判断当前代码，需补齐此成功链路用例后重新验收。

---

## 十二、渠道与供应商管理(管理员)

> 渠道 = 运营方全局上游(管理员级),项操作在 `/api/v1/admin/channel/*`、列表在 `/api/v1/admin/channels/`。
> 「渠道切换」= 按优先级分层 + 加权随机 + 自动 failover 从**启用且已发布**渠道中选路(非手动开关)。
> 为避免污染共享路由,所有用例创建的渠道均用 `status:2`(手动停用——不参与选路、创建时不接触上游)
> 并在 `finally` 硬删除。信封同上;管理员鉴权失败为 HTTP 200 `success:false`「无权进行此操作,权限不足」,
> 未登录 HTTP 401。渠道 `key` 读取时脱敏(`key:""`、`key_set:true`、`key_preview:"sk-*ake"`)。
> 需 `ROUTER_ADMIN_PRIVATE_KEY`(地址在 `bootstrap.root_wallet_address`),缺失则跳过。

### RT-API-059 渠道 CRUD 全程;key 脱敏;删除幂等

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有管理员 JWT(`ROUTER_ADMIN_PRIVATE_KEY`)。
- 步骤:
  1. POST `/channel/`(status:2)建 → GET 读取 → 列表校验 → DELETE → 再 DELETE。
- 预期结果:创建返回 `{data:{id}}`;读取 `key:""`、`key_set:true`、响应体不含明文 key;
  compact 列表含之;删除成功且重复删除仍 `success:true`(按 id 硬删除,幂等)。

### RT-API-060 渠道标识校验(空名/重名/畸形 JSON)

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有管理员 JWT。
- 步骤:
  1. 空名称创建;建一条后重名创建;畸形 JSON body 创建。
- 预期结果:「渠道标识不能为空」;「渠道标识已存在」;畸形 JSON HTTP 200 `success:false` 且报文含解析错误。

### RT-API-061 渠道启用/停用状态流转对选路的影响

- 优先级:P2
- 类型:API
- 状态:⬜ 待实现 — 隔离源码环境已具备条件，尚缺启停渠道后核对实际候选的独立用例。
- 前置条件:持有管理员 JWT;隔离的路由环境。
- 步骤:
  1. 建渠道并发布模型、置 `status:1`,验证进入选路;置 `status:2`,验证被剔除。
- 预期结果:仅启用且已发布的渠道参与优先级+加权选路;停用即从候选剔除。

### RT-API-062 渠道列表分页与 compact 投影

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有管理员 JWT。
- 步骤:
  1. GET `/channels/?page=1&page_size=2`;GET `?compact=1`。
- 预期结果:分页回显 `page/page_size/total`,项含 `id/protocol/status/name/capabilities` 等;
  compact 项恰为 `id/protocol/status/name` 四字段。

### RT-API-063 渠道测试/刷新/子资源受控契约

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有管理员 JWT;一条无模型的停用渠道。
- 步骤:
  1. POST `/:id/tests`(无模型);POST `/:id/refresh`(非法 action);GET `/:id/models`;GET `/:id/tests`。
- 预期结果:测试「未找到可用于测试的模型」;刷新「不支持的刷新动作」(未入队任务);
  模型列表空页 `{items:[], total:0, selected_count:0}`;测试历史 `{items:[], last_tested_at:0}`。

### RT-API-064 缺失渠道受控 not-found

- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有管理员 JWT。
- 步骤:
  1. GET `/channel/<不存在ID>`。
- 预期结果:HTTP 200 `success:false`、报文含「record not found」或「不存在」;不 5xx。

### RT-API-065 供应商目录列表与缺失供应商

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有管理员 JWT。
- 步骤:
  1. GET `/providers/`;GET `/providers/<不存在>`。
- 预期结果:列表项含 `id/name/models`;缺失供应商 `success:false`、报文「供应商不存在」。

### RT-API-066 渠道/供应商管理端点鉴权边界

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channels.spec.ts
- 前置条件:持有普通用户 JWT;另有匿名上下文。
- 步骤:
  1. 普通用户 GET `/channels/`、`/providers/`、POST `/channel/`;匿名 GET `/channels/`、`/providers/`。
- 预期结果:普通用户 HTTP 200 `success:false`「…权限不足」;匿名 HTTP 401。

---

## 十三、钱包身份登录(真实 Node + Mailpit)

### RT-API-067 全新钱包身份自动注册并落库 DID

- 优先级:P0
- 类型:API + 扩展
- 状态:✅ 已实现 — products/router/tests/identity-login.spec.ts(helpers/identity.ts)
- 前置条件:真实 MV3 钱包扩展上下文;YeYing Node 签发端 `:8100` 可达(`/api/v1/health`)、Mailpit 开发收件箱 `:8025`(SMTP `127.0.0.1:1025`)在线;Router 侧 `config.identity.trust_dir` 含签发方信任材料、部署 `AutoRegisterEnabled=true`;Node 不可达时据实跳过。
- 步骤:
  1. 创建并解锁**全新**钱包(全新 HD 种子 → 全新 EVM 地址),走完整真实入网:`IDENTITY_CREATE`(全新 DID)→ `account-links/challenge` → 用 EVM 账户签名 → `account-links/verify`(签发 WalletAccountCredential)→ `IDENTITY_VERIFICATION_REQUEST`(唯一 email+username)→ 从 Mailpit 读取 6 位验证码 → `IDENTITY_VERIFICATION_CONFIRM`(签发 Email/Username 凭证),断言持有三类凭证。
  2. `POST /api/v1/public/auth/identity/login/session` 取得 nonce/audience/scopes。
  3. 经注入的 EIP-1193 provider:先 `eth_requestAccounts` 连接(审批 `#approveConnect`),再 `wallet_identity_presentation`(凭 30s 连接窗静默授予 scopes,直接产出 Ed25519 VP,无二次审批)。
  4. `POST /api/v1/public/auth/identity/login/verify` 提交 VP。
- 预期结果:DID 匹配 `^did:yeying:wid_`;VP `holder===DID`、`proof.type==='YeyingIdentityPresentationProofV1'`;Router 校验通过并签发 token,`data.did===DID`、`data.walletAddress` 与账户地址一致。因 DID/地址/用户名对 Router 全为新值,只能命中 `findOrCreateWalletIdentityUser → autoCreateWalletIdentityUser` 自动建号分支:落库 `data.user.wallet_identity_did===DID`、`wallet_address` 一致、`username===` 身份用户名、`role===1`(普通用户)—— 证明「全新用户可仅凭钱包身份完成注册+登录」贯通真实全栈。(注:`has_password` 不作断言,repo `Create()` 见非空 Password 即强置 true,自动建号种了随机密码故亦为 true,无新旧区分意义。)

### RT-API-068 未关联身份在关闭自动注册时被拒

- 优先级:P0
- 类型:API + 扩展
- 状态:✅ 已实现 — `products/router/tests/identity-login.spec.ts`。本地源码批次额外启动一个关闭钱包自动注册和 OpenAI 兼容路由的 Router 实例，使用独立的 PostgreSQL 库。
- 前置条件:同 RT-067;另需部署 `AutoRegisterEnabled=false` 才能真正命中拒绝分支。
- 步骤:
  1. 同 RT-067 入网并对 Router 会话产出全新身份的 VP。
  2. `POST /auth/identity/login/verify` 提交。
- 预期结果:自动注册关闭时,`findOrCreateWalletIdentityUser` 前两级(按 DID、按地址)均 miss → 返回受控报文「未找到钱包身份关联的账户,请先绑定或由管理员开启自动注册」且不签发 token。此场景由本地源码批次中的独立 Router 配置执行。

---

## 十四、管理员站点级令牌管理

> 端点:`/api/v1/admin/token/*`(`AdminAuth`,站点级,可读写**任意**用户的令牌)——区别于用户级
> `/api/v1/public/token/*`(仅本人可见)。信封 `{success, message, data}`(列表另带 `meta:{total,page,page_size}`,
> 部分令牌错误另带 `code`),HTTP 恒 200,断言以 `success` 为准。id 为 char36 空格右填充,需 `.trim()`。
> 需 `ROUTER_ADMIN_PRIVATE_KEY` 与 `ROUTER_WALLET_PRIVATE_KEY`。被测令牌经用户端创建(管理端无 create),
> 该创建受**归属账号权益**约束(可用模型 = 套餐/充值权益 ∪ 个人供应商 BYOK 连接的模型)。管理员令牌 CRUD 用例会在无套餐权益时临时创建 BYOK 模型,
> 并在清理令牌时一并删除连接;RT-API-078 独立验证 BYOK 自助解锁令牌创建这条正交路径。

### RT-API-069 管理员列出任意用户令牌并读取(含归属身份)

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-token.spec.ts:148(归属账号已具可用模型,真跑;若某部署账号无可用模型则自动回退 BYOK 连接补一枚模型后重试,仍不可用时据实跳过)
- 前置条件:归属账号具备可用模型(可创建令牌);`ROUTER_ADMIN_PRIVATE_KEY` 在部署 `bootstrap.root_wallet_address`。
- 步骤:
  1. 以普通用户经 `POST /api/v1/public/token/` 创建一枚令牌。
  2. 管理员 `GET /api/v1/admin/token/?keyword=<name>&page=1&page_size=100`。
  3. 管理员 `GET /api/v1/admin/token/:id`。
  4. 管理员 `GET /api/v1/admin/token/search?keyword=<name>`。
- 预期结果:列表 `success=true`,命中该令牌且条目为 `presenter.AdminToken`——含归属 `username` 字段与 `user_id`、`status`;列表信封含 `meta:{total,page:1,page_size}`。按 id 读取返回 `presenter.Token`(不含 `username`),`id`/`name` 匹配。search 命中该 id。

### RT-API-070 管理员 status_only 局部更新与整字段更新

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-token.spec.ts:196(真跑;整字段更新分支只写 name/额度/模型等**不含 status**,status 仅经 `?status_only` 变更——用例据此三步:status_only 停用→整字段仅改名→status_only 再启用)
- 前置条件:同 RT-069。
- 步骤:
  1. `PUT /api/v1/admin/token/?status_only=1` body `{id, status:2}`(停用)。
  2. `GET :id` 校验(status→2、name 不变)。
  3. `PUT /api/v1/admin/token/` body 整字段(`{id, name:改名, ...}`)——仅改名。
  4. `GET :id` 校验(name 为新值、status 仍为 2)。
  5. `PUT /api/v1/admin/token/?status_only=1` body `{id, status:1}`(重新启用)。
  6. `GET :id` 校验(status→1、name 保持步骤 3 的新值)。
- 预期结果:status_only 仅改 `status` 而不动其他字段;整字段更新分支只写 name/额度/过期/模型等、**不写 status**(status 恒经 `?status_only` 变更);启用不被过期/用尽拦截(不限额/不限次)。

### RT-API-071 管理员删除令牌后再读/再删受控 not-found

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-token.spec.ts:253(真跑)
- 前置条件:同 RT-069。
- 步骤:
  1. `DELETE /api/v1/admin/token/:id`。
  2. `GET /api/v1/admin/token/:id`。
  3. 再次 `DELETE /api/v1/admin/token/:id`。
- 预期结果:删除 `success=true`;随后读取与再次删除均 `success=false`、`message==='令牌不存在或无权访问'`、`code==='token_not_found'`(非幂等成功,与渠道删除不同)。

### RT-API-072 管理员令牌端点鉴权边界

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-token.spec.ts:288
- 前置条件:`ROUTER_WALLET_PRIVATE_KEY`(普通用户)。
- 步骤:
  1. 以普通用户令牌 `GET /api/v1/admin/token/`。
  2. 匿名 `GET /api/v1/admin/token/`。
- 预期结果:普通用户 HTTP 200、`success=false`、`message` 含「权限不足」;匿名 HTTP 401。

### RT-API-078 个人供应商(BYOK)独立解锁令牌创建

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-token.spec.ts:331
- 前置条件:`ROUTER_WALLET_PRIVATE_KEY`(普通用户)。
- 步骤:
  1. 创建一枚启用态个人供应商连接,携带**唯一合成模型名** `e2e-byok-model-<ts>`。
  2. `GET /api/v1/public/user/models/available?provider=personal_provider`(仅隔离 BYOK 来源模型)。
  3. `POST /api/v1/public/token/` 且 `models` 精确设为该合成模型。
  4. `finally` 删除令牌与连接。
- 预期结果:可用模型集(经 `MergePersonalProviderModelsIntoEntitlements`)含该合成模型;仅凭 BYOK 即可创建 `models` 限定为该模型的令牌(`success=true`)——证明可用模型的第二来源(个人供应商)与套餐/充值权益正交、可独立解锁令牌创建。合成模型名不与真实目录冲突,零选路爆炸半径。

---

## 十五、渠道账务采购快照(管理员)

> 端点:`/api/v1/admin/channel/:id/billing/snapshots[/:snapshot_id]`(`AdminAuth`)。人工采购快照记录运营方对某渠道
> 的采购/权益(`event_type` purchase/renewal/upgrade/…、若干 quota/balance 权益项与有效期)。信封 `{success, message, data}`,
> HTTP 恒 200。**CREATE 仅回 `data:{channel_id}`(不含新快照 id)**,新 id 需从 LIST(`{items,total}`)回读;UPDATE/DELETE 回
> `data:{channel_id, snapshot_id}`。缺失渠道透出**原始 gorm 报文 `record not found`(英文)**。爆炸半径:父渠道用 `status:2`
> 停用态创建、快照与渠道均于 `finally` 硬删,快照为纯账务记账行、绝不触达真实选路或他渠道账本。`/admin/channel` 组鉴权边界
> 已由 RT-API-066(admin-channels.spec)覆盖,此处不重复。需 `ROUTER_ADMIN_PRIVATE_KEY`。

### RT-API-073 采购快照 CRUD 全程(创建→列表→更新→删除)

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-billing-snapshots.spec.ts:94
- 前置条件:`ROUTER_ADMIN_PRIVATE_KEY` 在部署 `bootstrap.root_wallet_address`。
- 步骤:
  1. 创建停用态(`status:2`)渠道。
  2. `POST /admin/channel/:id/billing/snapshots`(最小合法请求:币种/实付/汇率/成本/权益名 + 一条 balance 权益项)。
  3. `GET .../snapshots` 回读新快照 id。
  4. `PUT .../snapshots/:snapshot_id`(改 `message`)。
  5. `DELETE .../snapshots/:snapshot_id`。
- 预期结果:创建 `success=true`、`data.channel_id` 匹配;列表命中该快照(`source_type==='manual'`)、`total` 为数;更新回 `data:{channel_id, snapshot_id}` 且回读 `message` 已改;删除回 `data:{channel_id, snapshot_id}` 且列表不再含该快照。

### RT-API-074 采购快照请求校验与缺失渠道

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-billing-snapshots.spec.ts:154
- 前置条件:同 RT-073。
- 步骤:对停用态渠道分别提交:空 `purchase_currency`、`purchase_amount=0`、空 `items`;再对不存在渠道提交合法请求。
- 预期结果:分别返回 `success=false` 且 `message` 为「采购币种不能为空」/「实付金额必须大于 0」/「请至少填写一条权益项」;缺失渠道透出 `record not found`(或含「不存在」)。

---

## 十六、渠道告警中心(管理员)

> 端点:`/api/v1/admin/channel/alerts`(分页 + `summary`)、`/alerts/acknowledge`、`/alerts/resolve`、
> `/billing/alerts`(近期跨渠道)、`/:id/billing/alerts`(单渠道),均 `AdminAuth`。告警生命周期 active → acknowledged → resolved。
> ack/resolve 为按 (alert_type, alert_key) 的**幂等 upsert**(无严格状态跃迁校验,唯一请求校验为「告警参数无效」)。爆炸半径:
> 状态机用例始终用**合成唯一** `alert_key`(`e2e-alert-<ts>`)绑定停用态渠道,绝不 ack/resolve 真实运营告警;因无状态行删除端点,每跑留下一条绑定合成键+已删渠道的自洽状态行(无任何告警事件引用,惰性无害)。`/admin/channel` 组鉴权边界已由 RT-API-066 覆盖。需 `ROUTER_ADMIN_PRIVATE_KEY`。

### RT-API-075 告警读取信息流受控契约

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channel-alerts.spec.ts:81
- 前置条件:`ROUTER_ADMIN_PRIVATE_KEY` 在部署 `bootstrap.root_wallet_address`。
- 步骤:
  1. `GET /admin/channel/alerts?page=1&page_size=20`。
  2. `GET /admin/channel/billing/alerts`。
  3. 对停用态渠道 `GET /admin/channel/:id/billing/alerts`。
- 预期结果:告警流 `success=true`、`data` 含 `items`(数组)/`total`(数)/`page=1`/`page_size=20`,`summary` 存在时含 `total`/`active_total`/`unacknowledged`;近期账务告警 `{items,total}`;新渠道单渠道账务告警为空页(`items=[]`、`total=0`)。

### RT-API-076 告警确认→解决状态机(幂等 upsert)

- 状态:✅ 已实现 — products/router/tests/admin-channel-alerts.spec.ts
- 优先级:P0
- 类型:API
- 实现见 `products/router/tests/admin-channel-alerts.spec.ts`。全新数据库由 Router 正式迁移自动建表，缺表会导致本用例失败。
- 前置条件:部署已迁移 `channel_alert_states` 表。
- 步骤:对停用态渠道 + 合成 `alert_key`:
  1. `POST /admin/channel/alerts/acknowledge`。
  2. 再次 acknowledge(验证幂等)。
  3. `POST /admin/channel/alerts/resolve`。
- 预期结果:acknowledge → `status==='acknowledged'`、`acknowledged_at>0`、`acknowledged_by` 非空、`last_operator_note` 回显;再次 acknowledge 仍成功且保持 acknowledged;resolve → `status==='resolved'`、`resolved_at>0`、`resolved_by` 非空、`acknowledged_at` 保留。

### RT-API-077 告警确认/解决请求校验

- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/router/tests/admin-channel-alerts.spec.ts:185
- 前置条件:`ROUTER_ADMIN_PRIVATE_KEY`。
- 步骤:acknowledge 缺 `alert_key`;resolve 提交空 body。
- 预期结果:两者均 `success=false`、`message==='告警参数无效'`(参数校验先于状态表就绪检查,故此用例不受表迁移影响)。

---

## 十七、模型中心状态与排行

> 个人入口为 `/workspace/service/models`，后台供给入口为 `/admin/model`。页面按入口选择公开或管理接口。
> 本组用例使用浏览器内匿名 fixture 固定健康与排行数据，只验证真实 SPA、路由、权限显示、URL 状态与响应式布局，
> 不写 Router 数据库，也不需要钱包私钥；接口聚合与权限边界由 Router 原生 Go 测试覆盖。

### RT-UI-027 运行状态固定展示最近 5 小时与 60 个五分钟窗口

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/model-center.spec.ts
- 前置条件:Router 前端可达。
- 步骤:
  1. 以普通用户 fixture 打开 `/workspace/service/models?tab=health`。
  2. 检查运行状态说明、图例与模型健康行。
- 预期结果:页面明确显示“最近 5 小时 · 每格 5 分钟”;每个模型正好有 60 个健康格;灰色“无样本”图例可见;列表为扁平行而非顶部统计卡片。

### RT-UI-028 个人排行展示成功调用量且刷新后恢复 URL 状态

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/model-center.spec.ts
- 前置条件:普通用户 fixture。
- 步骤:
  1. 打开 `?tab=ranking&period=last_30_days&q=gpt`。
  2. 检查“我的使用”、周期、搜索结果并刷新页面。
- 预期结果:调用量按成功完成请求展示;`tab/period/q` 刷新后仍从 URL 恢复;当前未发布的个人历史模型在清除搜索后仍可保留。

### RT-UI-029 全站偏好对低样本模型隐藏精确数字

- 优先级:P0
- 类型:UI + 隐私
- 状态:✅ 已实现 — products/router/tests/model-center.spec.ts
- 前置条件:普通用户 fixture 含一条低于 5 次调用或 2 位用户的模型。
- 步骤:
  1. 从“我的使用”切换到“全站偏好”。
  2. 检查隐私说明、图表与低样本行。
- 预期结果:URL 写入 `scope=global`;页面说明最小样本阈值;低样本行仅显示“样本不足”,不显示调用量/Token/最近使用时间,也不进入前十条形图。

### RT-UI-030 管理员默认全站排行并显示运营字段和日志入口

- 优先级:P0
- 类型:UI + 权限
- 状态:✅ 已实现 — products/router/tests/model-center.spec.ts
- 前置条件:管理员角色 fixture。
- 步骤:
  1. 同一管理员先打开个人模型排行，检查运营数据列隐藏。
  2. 访问 `/admin/model?tab=ranking`，核对运营数据、当前状态、查看日志及窄屏布局。
- 预期结果：后台默认展示全站排行，URL 无需指定 scope；个人页遵循公开排行字段规则。

### RT-UI-031 模型中心移动端无横向溢出且深色模式保持可读

- 优先级:P1
- 类型:UI + 响应式 + 可访问性
- 状态:✅ 已实现 — products/router/tests/model-center.spec.ts
- 前置条件:普通用户或管理员 fixture。
- 步骤:
  1. 将视口缩至 390×844,分别检查健康页和管理员排行。
  2. 启用深色模式并刷新健康页。
- 预期结果:文档宽度不超过视口;排行周期与刷新按钮保持同一工具行;管理员指标纵向折叠且日志入口可见;深色模式主内容背景不透明且标题与背景颜色不同、内容可读。

---

## 已实现：Token 分组顺序与组间路由 E2E

> 当前 Router 已按 Token 的 `group_route_order` 对无状态平台权益分组执行首次选路和故障转移，并支持 Token 级 `auto_failover`。GR-E2E-001 至 013 验收分组路由行为，GR-E2E-014 验收顺序持久化，GR-E2E-016 验收缺少分组价格的模型不会进入候选。2026-11-28 GPU 隔离回归的 117 项（包含 GR-E2E-001 至 013）全部通过。该批次早于 GR-E2E-014、015、016 和 RT-UI-034 加入，后续新增用例尚未包含在该 GPU 历史批次中，历史报告见[验收基线](../business/e2e-baseline.md#router)。

### 测试拓扑

```plantuml
@startuml
title Router 分组路由 E2E 隔离拓扑
actor "Tester E2E" as Tester
node "隔离测试机" {
  component "受控上游 stub" as Stub
  component "Router 测试实例" as Router
  database "一次性测试数据库" as DB
}

Tester -> Router: 管理 API 创建夹具和 Token
Router -> DB: 读取权益、分组顺序与计费状态
Router -> Stub: 转发测试模型请求
Stub --> Router: 可控故障与响应标记
Router --> Tester: 响应、路由记录与结算结果
Tester -> DB: 核验顺序持久化和最终计费组
Tester -> DB: 销毁一次性测试数据库
note bottom of Tester
  本地源码运行器或显式配置的隔离测试环境
  生产和共享真实账务地址必须被拒绝
end note
@enduml
```

### 测试环境与数据边界

- GPU 本地源码批次使用 `TEST_ENV=local`。运行器分配回环地址和一次性 PostgreSQL 数据库，从 Tester 配置读取管理员身份，并为普通用户创建临时钱包。独立运行可用 `TEST_ENV=test`，需显式提供专用数据库和测试钱包。
- 被测分组和渠道必须由测试夹具独占。受控上游 stub 返回可区分的组/渠道标记，并记录收到的请求次数与请求内容摘要。stub 必须能从 Router 主机访问，不依赖真实模型供应商。
- 运行需要显式环境保护开关 `ROUTER_GROUP_ROUTE_E2E_ENABLED=true`、`TEST_ENV=test`、精确允许的隔离 `ROUTER_BASE_URL`、专用测试身份和可销毁的测试数据库。开关缺失、测试环境标记不符、目标 URL 不匹配、stub 不可达或无法确保数据清理时必须 fail closed，不得改测真实渠道。
- 优先通过 Router 管理 API 建立和清理测试组、模型、渠道、权益与 Token。若当前 API 不能安全创建完整夹具，只能在一次性测试数据库初始化时 seed。禁止直接修改生产或共享数据库。运行结束校验夹具已清除，或销毁一次性测试数据库。
- 测试数据和结果留在 Tester 的测试运行报告中，不记录上游密钥、完整提示词、钱包私钥或 API Token。

### 已评审验收场景

首批实现聚焦无状态请求、平台权益分组和同一逻辑模型。Token 级自动切换默认开启。空分组顺序按当前有效权益的稳定排序只读回退。分组顺序只排列用户已有权益。HTTP 渠道故障与 `RetryTimes` 控制的明确网络传输错误分别断言。用户额度、权限、请求校验、内容策略和客户端取消不触发换组。

| ID         | 场景                                                                   | 主要预期                                                                 | 评审关注                                   |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------ |
| GR-E2E-001 | Token 有 A、B 两组有效权益，保存顺序为 B→A，两个组都提供同一模型和端点 | 成功响应携带 B 组 stub 标记，路由记录显示 B                              | 严格按顺序选择第一个可用组                 |
| GR-E2E-002 | 首组有权益但没有请求模型或端点候选，下一组有候选                       | 跳过空组并由下一组处理，无权组不参与                                     | 模型映射和端点能力都纳入候选判断           |
| GR-E2E-003 | Token 保存顺序后，用户失去其中一个分组权益                             | 被撤销组不能因旧顺序继续访问，剩余权益按已保存顺序处理                   | 顺序不授予访问权                           |
| GR-E2E-004 | 请求模型不在 Token 模型限制内，但在权益组中可用                        | 调用上游前拒绝，不通过其他组扩大 Token 权限                              | 断言请求状态码和错误信封                   |
| GR-E2E-005 | 同组首个候选返回可切换的上游 HTTP 错误，后续候选成功                   | 自动切换开启时继续尝试，最终仍属于同一组                                 | HTTP 渠道错误不由 `RetryTimes` 限制        |
| GR-E2E-006 | 第一组候选均返回可切换的渠道级 HTTP 错误，第二组候选成功               | 自动切换开启时第一组耗尽后切换第二组，响应、路由记录和账务归属指向成功组 | 用户侧错误不能触发跨组                     |
| GR-E2E-007 | 候选遇到明确网络传输错误，分别配置 `RetryTimes=0` 和 `RetryTimes=1`    | 0 时不重试，1 时进行一次传输重试，上游 HTTP 错误不由该项限制             | 从隔离 Router 配置并读取 RetryTimes        |
| GR-E2E-008 | 请求校验错误、用户权限/额度错误、内容策略拒绝或客户端取消              | 不重试或换组，客户端取消后不产生新的上游调用                             | 校验上游请求数和预扣释放                   |
| GR-E2E-009 | 多组候选先后失败后某组成功                                             | 成功请求只结算一次，采用最终成功组的权益和价格规则，失败尝试不重复扣费   | 检查结算记录和预扣释放                     |
| GR-E2E-010 | Token 显式指定渠道                                                     | 遵守显式渠道固定语义，不因分组顺序改派                                   | 验证既有边界                               |
| GR-E2E-011 | 当前有效权益组内都没有合适候选                                         | 返回受控错误，没有上游请求，不产生成功扣费                               | 断言无上游调用和无成功结算                 |
| GR-E2E-012 | 非流式和流式请求分别由后序分组成功处理                                 | 正确透传响应，取消后停止额外调用，计费只结算一次                         | 流式已开始输出后不再切换                   |
| GR-E2E-013 | Token 自动切换使用默认值、开启和关闭三种情况                           | 默认开启和显式开启时允许可切换 HTTP 故障转移，关闭时不调用后续候选       | 明确网络传输错误仍独立受 `RetryTimes` 控制 |
| GR-E2E-014 | 创建 Token 时指定多个有效权益组的顺序                                  | 数据库中的 `group_route_order` 按相同顺序读取                            | 验证 API 与数据库的一致性                  |
| GR-E2E-015 | 同组候选渠道上游参考价不同，首选渠道故障后切换                         | 成功请求按该组模型售价计费，切换前后的价格单位、计价金额和实扣一致       | 渠道参考价和采购成本不改变用户售价         |
| GR-E2E-016 | 首组有渠道但没有分组 YYC 价格，后续组有完整价格和同一模型               | 缺价组保留管理配置但不进入可调用模型和候选，后续有价格的组成功处理请求   | 价格缺失不能伪装成可用渠道或绕过计费配置   |

### GR-E2E-016 分组服务状态变化

仅在一次性 PostgreSQL 实例签发令牌。将首组改为缺价，核对管理端仍保留模型、用户目录隐藏该来源、实际切换到后组。禁用后组绑定后检查令牌目录、503、上游调用次数和套餐消耗。恢复配置后原令牌可以继续使用。

### FIN-E2E-001 新 Node 订单缺少上游单号

在本地一次性库模拟一笔创建中的 Node 订单，暂未取得上游单号。管理端提示待核查，重复读取不改变支付状态或账户权益。签名回调、重复履约和查单调度使用 Router 的模拟上游测试验证。

### FIN-E2E-002 用量能力与采购成本

隔离渠道保留上次同步游标与不支持查询状态。管理员可见能力缺口，响应不泄漏游标。真实中继仍按分组扣费。核对未完成采购列表、重复补偿与用户消费隔离。只允许临时模型、模拟上游及本地数据库。

### FIN-E2E-003 Node 漏通知后只充值一次，退款订单不发放额度

- 优先级:P0
- 类型:跨项目 API 集成
- 状态:✅ 已实现 — products/router/tests/payment-recovery.spec.ts
- 前置条件:Node、Router 和 Tester 源码在同一父目录，或使用 `YEYING_SOURCE_ROOT` 指定 Node 和 Router 的父目录。安装 Node 开发依赖、Go、CGO 和 SQLite 编译环境。
- 步骤:
  1. 启动回环地址上的 Node 支付网关和 Router 回调处理器，使用内存数据库、临时商户和模拟支付渠道。
  2. 第一次主动查单模拟渠道超时，第二次查询确认已支付，随后投递迟到的签名 Webhook。
  3. 对另一笔已全额退款的交易主动查单，从 Router 数据库独立读取订单和用户额度流水。
- 预期结果:超时后状态保持待付，成功补查和重复通知合计只产生一笔充值流水。退款交易返回待核查错误且无充值流水。运行结束后销毁进程、内存库和临时配置。
- 运行命令:`npm test -- --project=router payment-recovery.spec.ts`

### 已确认的产品边界

- 阶段三只验收无状态平台权益分组的 Token 顺序选路。Responses 有状态会话维持现状，后续专项评审，不测试跨上游恢复或历史重放。
- 空 `group_route_order` 使用当前有效权益稳定排序，仅作为旧 Token/旧客户端的只读兼容回退，不在请求中写回。
- 旧 `route_policy` 不参与平台分组顺序决策。个人渠道既有策略在阶段三维持现状，待个人渠道并入分组后再迁移或删除。
- Token 级自动切换默认开启。关闭时 HTTP 渠道故障不继续尝试其他候选。开启时可切换可用渠道级 HTTP 错误。明确网络传输错误仅由 `RetryTimes` 决定。
- 本地额度、套餐权益、权限、请求校验、内容策略、客户端取消和已经输出响应的流式中断不触发换组。

### 自动化实现和执行条件

分组路由用例在 `products/router/tests/group-route-order.spec.ts` 中串行执行。每个用例创建独立的渠道、权益分组和套餐，在一次性数据库中验证真实路由、结算与运行时保护。GR-E2E-014 直接读取数据库核对 Token 顺序。其余场景核对用户中继请求使用的上游渠道、返回结果及账务记录。用例结束时释放资源并恢复 Router 的重试设置。

### 渠道运行时间带与自动探测

这些场景使用受控时钟、独立 Router 数据库和可记录请求的 stub 上游。每个场景断言真实上游请求次数、目标渠道、模型、端点、时间格、运行时间带和用户账单。自动探测不计入用户调用或账单。

| 用例         | 场景                                                   | 业务断言                                                                                         |
| ------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| CH-PROBE-001 | 平台渠道一个已结束的 5 分钟格没有真实调用              | 只向该渠道已发布且启用的模型和端点发起一次探测                                                   |
| CH-PROBE-002 | 同一渠道的模型被多个分组引用，两个调度实例并发扫描     | 每格最多一条探测和一条探测观测记录                                                               |
| CH-PROBE-003 | 一个渠道发布多个模型，当前时间格无调用                 | 随机选择一个符合条件的模型，不能按模型数倍增探测                                                 |
| CH-PROBE-004 | 同一格探测成功后，真实调用失败                         | 时间带状态由真实调用决定，探测诊断仍可见                                                         |
| CH-PROBE-005 | 当前格仅有探测结果                                     | 时间带显示探测状态，探测计数与业务调用量分开                                                     |
| CH-PROBE-006 | 个人默认分组和组内自用渠道均启用，渠道配置了多个模型   | 每格最多探测一次，仅使用该所有者渠道及模型，凭据不出现在响应或日志                               |
| CH-PROBE-007 | 个人渠道自动探测发生上游扣费                           | 只产生渠道所有者的上游消耗，不产生消费者请求日志、用户 Token 数或平台账单                        |
| CH-PROBE-008 | 时间格结束后探测跨格返回                               | 结果归入请求发起时对应的时间格                                                                   |
| CH-PROBE-009 | 探测超时、进程重启或调度实例重复执行                   | 已 claim 的时间格不会产生重复请求，结果状态或漏检可识别                                          |
| CH-PROBE-010 | 停用渠道、无已发布模型或无可用端点                     | 不发送推理请求，时间格能说明缺少探测条件                                                         |
| CH-PROBE-011 | 渠道欠费后进入恢复流程                                 | 常规随机探测不替代恢复探测，恢复探测仍仅请求最近失败的模型和端点                                 |
| CH-PROBE-012 | 汇总查看 1 小时、24 小时、7 天和 30 天                 | 先按 5 分钟格选择真实调用优先的状态，再汇总来源、成功失败数和探测覆盖情况                        |
| CH-PROBE-013 | 一个模型关联多个渠道，其中一个渠道探测成功，另一个失败 | 模型点位按关联渠道聚合为预警；同一渠道被多个分组引用只计一次                                     |
| CH-PROBE-014 | 模型甲的渠道探测成功，但模型乙在同一渠道有真实失败请求 | 渠道健康信号可用于未产生真实请求的模型；模型乙该格采用真实失败结果                               |
| CH-PROBE-015 | 同一渠道的两个在服模型此前可见，连续两轮完整目录都缺失 | 第一轮待确认，第二轮按渠道合并发送一条目录变化告警；部分分页、同轮重复扫描和持续缺失均不追加通知 |
| CH-PROBE-016 | 已缺失模型重新出现在上游目录，之后再次消失             | 恢复目录状态并清除 UI 缺失标记；再次连续两轮确认缺失后产生一条告警                               |
| CH-PROBE-017 | 渠道健康探测通过但该渠道配置模型已从上游列表消失       | 模型缺失告警保持有效，不因渠道其他模型探测成功而清除                                             |
| CH-PROBE-018 | 升级前未选中、未启用发布以及已发布模型均已有旧缺失标记 | 一次性订正旧标记后，连续两轮扫描均不重建未发布型号的缺失观测，待核实的在服型号不重发旧告警       |
| CH-PROBE-019 | 同渠道目录缺失一个型号，近两轮内该型号的真实调用成功   | 该型号不触发目录缺失告警；其他型号的调用成功不能代替它的调用证据                                 |

| CH-PROBE-020 | 探测运行期间，通过另一实例删除平台渠道 | 运行任务收到取消，待执行任务取消，终态任务保留；端点、策略、可用性和分组绑定同步清理，上游不再收到新探测 |
| CH-PROBE-021 | 恢复扫描遇到已删除或人工停用渠道，且无效记录排序在前 | 调度过滤发生在数量限制之前，合法运行时故障仍能进入恢复；队列内目标删除或状态改变后取消执行。由 Router 自动化回归验证 |
| CH-PROBE-022 | 升级前存在孤立平台端点记录 | 自动迁移只清理孤立平台渠道运行配置和未完成任务，保留现存停用渠道、个人渠道及任务历史；迁移幂等且失败回滚。由 Router 数据迁移测试验证 |

平台渠道与个人自用渠道都必须执行 CH-PROBE-001 至 019 中适用的断言。个人自用渠道上游费用由其所有者承担，全天无流量时常规探测最多 288 次。

运行前，测试用户和管理员账号需使用独立测试身份。普通测试用户应没有已有权益和个人渠道。测试 Router 必须连接专用的一次性数据库，并且 Tester 配置的数据库引擎、主机、端口、库名和凭据必须指向同一实例。GR-E2E-003 需要数据库客户端执行精确的订阅状态更新，因为 Router 没有单条套餐分配撤销 API。用例执行完成后会通过 Router API 删除订阅关联的套餐、分组和渠道。

A、B 组通过管理 API 把上游目录中的 `gpt-5.4` 发布为同一逻辑模型。stub 用每条渠道的测试密钥区分候选，B 组主候选使用 `ROUTER_GROUP_ROUTE_E2E_UPSTREAM_MODEL_B` 标记。A、B 组至少分别配置两个渠道候选，用于同组切换和失败后继续尝试。每个分组模型通过管理 API 设置输入、输出各 `1,000,000 YYC / 百万 Token` 的 `per_1m_tokens` 售价。候选渠道保留不同的供应商参考价。GR-E2E-015 对同组两个渠道分别调用，验证路由切换后仍采用相同分组售价。GR-E2E-009 同时验证 PRC-E2E-001，stub 输入和输出各 1 Token，只产生一笔 `2 YYC` 结算，日志记录百万 Token 单位，并核对套餐实扣与预占释放。创建的渠道 Base URL 指向 `http://127.0.0.1:<ROUTER_GROUP_ROUTE_E2E_STUB_PORT>`。

该用例需要 Tester 与 Router 共享测试机的 loopback 网络空间。stub 只绑定 `127.0.0.1`，不对外监听。若 Router 在隔离容器内运行，应通过受控的 loopback/host 网络配置让 Router 能访问该地址。

套餐分配没有单独的撤销 API。用例执行后会删除 Token 并关闭 stub，分组、渠道、套餐和订阅数据由一次性数据库销毁清理，不能在共享数据库中运行。

### 一致性核对中发现的覆盖空缺

- 登录页默认的钱包按钮调用钱包身份登录 SDK。现有 RT-UI-008 验证按钮和默认模式渲染，RT-API-067 验证真实钱包扩展、Node 签发凭证和 Router 身份登录 API；两者尚未通过浏览器从该按钮串联成一个完整 UI 登录用例。
- RT-API-015 已通过源码模式的独立受限实例实现 429 断言。关闭限流的普通部署仍可能跳过，需要核对实际运行配置和结果。
- RT-API-058 尚缺个人渠道成功中继的独立用例。历史版本的 `unsupported_channel_endpoint` 仅作排查记录，不能作为当前版本的缺陷结论。
- RT-API-061 尚未验证启用渠道和停用渠道在隔离环境中的实际候选资格变化。GR 场景验证了启用渠道路由，但没有覆盖中继期间停用渠道并确认其不再入选。

独立运行时可在 `.env.test` 中配置这些值。GPU 本地源码批次由运行器生成对应的私有配置。

```dotenv
TEST_ENV=test
ROUTER_GROUP_ROUTE_E2E_ENABLED=true
ROUTER_GROUP_ROUTE_E2E_DATABASE_DISPOSABLE=true
ROUTER_GROUP_ROUTE_E2E_ALLOWED_ROUTER_URL=http://127.0.0.1:3011
ROUTER_GROUP_ROUTE_E2E_USER_PRIVATE_KEY=<dedicated-test-wallet-private-key>
ROUTER_GROUP_ROUTE_E2E_ADMIN_PRIVATE_KEY=<dedicated-test-admin-private-key>
ROUTER_GROUP_ROUTE_E2E_MODEL=<published-logical-model>
ROUTER_GROUP_ROUTE_E2E_UPSTREAM_MODEL_B=<group-b-upstream-model>
ROUTER_GROUP_ROUTE_E2E_STUB_PORT=39091
ROUTER_GROUP_ROUTE_E2E_DB_ENGINE=postgres
ROUTER_GROUP_ROUTE_E2E_DB_HOST=127.0.0.1
ROUTER_GROUP_ROUTE_E2E_DB_PORT=5432
ROUTER_GROUP_ROUTE_E2E_DB_NAME=<disposable-router-test-database>
ROUTER_GROUP_ROUTE_E2E_DB_USER=<disposable-router-test-database-user>
ROUTER_GROUP_ROUTE_E2E_DB_PASSWORD=<disposable-router-test-database-password>
ROUTER_BASE_URL=http://127.0.0.1:3011
```

未设置 `ROUTER_GROUP_ROUTE_E2E_ENABLED=true` 时 GR-E2E-014 和 GR-E2E-001 至 013 都会跳过。显式开启后，`TEST_ENV`、loopback Router URL、一次性数据库标记和全部夹具配置必须匹配，否则用例失败。数据库引擎仅支持 `postgres` 或 `mysql`，并需分别安装 `psql` 或 `mysql` 客户端。

### 隔离执行步骤

1. 在专用测试机创建一次性 Router 数据库，启动 Router，并确认监听地址、管理钱包、普通测试钱包和 stub loopback 网络一致。
2. 将对应数据库客户端、专用 Router URL、一次性数据库标记和测试钱包私钥写入权限受控的 `.env.test`。
3. 运行 `npx playwright test products/router/tests/group-route-order.spec.ts --project=router`。
4. 确认 GR-E2E-014 从数据库读回的顺序与 Token 创建请求一致。
5. 查看 GR-E2E-001 至 013 的 stub 调用序列、路由记录、最终结算组和夹具清理结果。

## Codex Responses 传输与渠道切换

| 编号       | 场景                     | 验收                                                                                                                                                                             |
| ---------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RT-API-079 | Responses WebSocket 握手 | `GET /v1/responses` 带 Upgrade 头返回 426、`websocket_not_supported`、`Allow: POST` 和 `Cache-Control: no-store`                                                                 |
| RT-API-080 | Responses 方法与鉴权     | 普通 GET 和缺少 Connection Upgrade 的 GET 返回 405。缺失和伪造 API Key 的 POST 返回 401                                                                                          |
| RT-E2E-006 | Codex 握手与续聊         | 真实 Codex CLI 收到 426 后发送 HTTP POST。恢复会话后，POST 包含首轮用户消息、助手回复和本轮消息，且无 `previous_response_id`。主渠道返回额度错误后，同一请求由分组内备用渠道完成 |
| RT-E2E-007 | Codex 关闭 WebSocket     | 设置 `supports_websockets = false` 后，真实 Codex CLI 直接发送 HTTP POST，主渠道正常完成请求                                                                                     |
| RT-E2E-008 | Responses 上游会话绑定   | 携带 Router 已登记的 `previous_response_id` 时，请求仍发送到原渠道。原渠道本次额度失败后返回 503                                                                                 |
| RT-E2E-009 | Responses 本地工具历史   | 主渠道返回额度错误后，备用渠道收到完整的 function call 和 output，且在 SSE 中返回完成结果                                                                                        |
| RT-E2E-010 | 备用渠道拒绝旧 item ID   | 同一请求尝试主、备用渠道。备用渠道拒绝旧上游的 item ID 后，Router 返回 400 和 `state_incompatible`                                                                               |

Codex CLI 0.172.0 恢复会话时观察到 HTTP POST 仍携带首轮助手 item ID。RT-E2E-006 验证备用渠道接受该请求时的续聊结果，并在报告中记录该 ID 是否存在。RT-E2E-010 模拟备用渠道拒绝该 ID。模拟上游根据 Router 渠道验证任务的 User-Agent 单独记录探测流量。路由顺序只统计用户中继请求，RT-E2E-006 另行确认主渠道收到恢复探测。

本地源码批次将专用实例的回环地址和新建库的连接参数写入私有运行环境，自动启用分组路由和 Responses 用例。

前两项使用配置中的 Router URL。五项端到端用例在与 Tester 共用 loopback 的独立测试 Router 上运行。Tester 使用管理 API 同步、验证和发布同一模型的两个模拟渠道，并创建分组和套餐，为每个用例生成测试钱包和令牌。用例结束时会删除令牌、撤销套餐订阅并删除套餐、分组和渠道。登录身份等剩余测试数据随一次性数据库销毁。真实 Codex CLI 使用临时会话目录、测试令牌和本地入口。

用 Tester 的安全配置运行。

```bash
npx playwright test --config=playwright.safe.config.ts --project=router responses-transport.spec.ts
```

将以下值写到测试环境文件。定时 Runner 使用 `TEST_ENV=local`，独立运行可用 `TEST_ENV=test`。允许地址须与 Runner 实际使用的 Router 地址一致。

```dotenv
TEST_ENV=test
ROUTER_BASE_URL=http://127.0.0.1:3011
ROUTER_ADMIN_PRIVATE_KEY=<测试 Router 管理员钱包私钥>
ROUTER_RESPONSES_E2E_ENABLED=true
ROUTER_RESPONSES_E2E_DATABASE_DISPOSABLE=true
ROUTER_RESPONSES_E2E_ALLOWED_ROUTER_URL=http://127.0.0.1:3011
ROUTER_RESPONSES_E2E_DB_ENGINE=postgres
ROUTER_RESPONSES_E2E_DB_HOST=127.0.0.1
ROUTER_RESPONSES_E2E_DB_PORT=5432
ROUTER_RESPONSES_E2E_DB_NAME=tester_router_responses_<8-hex-suffix>
ROUTER_RESPONSES_E2E_DB_USER=<disposable-router-test-database-user>
ROUTER_RESPONSES_E2E_DB_PASSWORD=<disposable-router-test-database-password>
# 默认从 PATH 查找。测试机也可指定已安装的 Codex CLI 可执行文件。
ROUTER_RESPONSES_CODEX_BIN=codex
```

测试 Router 需启用 OpenAI 兼容入口、后台渠道任务和钱包自动注册，并配置管理员钱包。完整链路使用独立 Router 和可销毁的数据库，与 Tester 共用 loopback。已使用 Codex CLI 0.172.0 验证。

```plantuml
@startuml
participant "Codex CLI" as Codex
participant "Tester 本地代理" as Proxy
participant "Router" as Router
participant "模拟主渠道" as Primary
participant "模拟备用渠道" as Backup

Codex -> Proxy: WebSocket 握手
Proxy -> Router: GET /v1/responses
Router --> Codex: 426 经代理返回
Codex -> Router: HTTP POST 经代理转发
Router -> Primary: 首轮请求
Primary --> Codex: 首轮 SSE 经 Router 和代理返回

Codex -> Router: 恢复会话，POST 当前上下文
Router -> Primary: 续聊请求
Primary --> Router: 429 insufficient_quota
Router -> Backup: 同一请求与上下文
Backup --> Codex: SSE 完成，经 Router 和代理返回
@enduml
```

## 十八、双实例共享状态

源码测试的两个 Router 实例连接同一临时 PostgreSQL 库和 Redis 逻辑库，使用相同签名密钥。启动器提供 `ROUTER_BASE_URL` 和 `ROUTER_PEER_BASE_URL`，第二个实例启用渠道内存缓存。这些场景均使用隔离测试库。

### RT-API-082 跨实例签发和消费钱包挑战

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 步骤:在 A 为随机测试钱包签发挑战，在 B 验签。重新领取挑战后，让 A 和 B 同时验证同一份签名。
- 预期结果:B 返回登录令牌，并发验签只有一个成功，另一方收到 nonce 无效或已过期。

### RT-API-083 两个实例共享同一客户端的限流窗口

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 步骤:源码环境使用 `ROUTER_ADMISSION_BASE_URL` 和 `ROUTER_ADMISSION_PEER_BASE_URL` 指向两个共享独立 Redis 逻辑库的实例。使用同一测试 IP 并发提交共 24 个空钱包挑战请求，关键接口阈值为每 2 秒 20 次。
- 预期结果:20 个请求通过限流到达参数校验，4 个收到 HTTP 429，窗口到期后恢复。

### RT-E2E-011 分组优先级跨实例生效，Responses 续聊仍使用原上游

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 步骤:建立两条受控上游渠道。A 创建 Responses 响应，确认 B 的普通请求也使用主渠道。在 A 调整分组内两条渠道的优先级，再向 B 分别提交新请求、携带旧 Response ID 和旧 item ID 的请求。
- 预期结果:B 的新请求在刷新后使用备用渠道，两种带状态的请求均保留原始 ID 并命中主渠道。通过上游收到的请求和凭据识别实际使用的渠道。

### RT-E2E-012 从另一实例取消运行中的渠道任务

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 前置条件:双实例源码环境，主实例运行 Worker，备用实例只提供 API。
- 步骤:创建受控渠道，提交探测任务并让上游等待。通过备用实例取消，随后在主实例读取任务，并统计上游调用。
- 预期结果:取消请求被接受，任务最终为 canceled，上游只收到一次探测。

### RT-E2E-013 两实例合计五次临时失败后暂停同一端点

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 步骤:让已发布模型的主渠道返回临时 503，交替请求 A、B，核对命中次数及管理 API 的端点状态。
- 预期结果:四次后仍可使用，第五次后对应端点显示由 runtime 暂停，原因记录五次失败。

### RT-E2E-014 跨实例汇总渠道成功率并从半开恢复

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 步骤:隔离环境配置最近 10 次调用、80% 成功率及 4 秒冷却。在同一渠道交替发送成功与临时失败请求，各实例各送 5 次。管理接口读取禁用及半开状态，向另一实例发送一次成功请求。
- 预期结果:成功率降至 50% 后自动禁用渠道，等待后进入半开，成功请求将其恢复为启用。上游收到的自动健康探测不计入这十次业务请求。

### RT-E2E-015 删除渠道后跨实例取消探测并清理运行配置

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/cluster.spec.ts
- 优先级为 P0。实现位置为 `products/router/tests/cluster.spec.ts`，覆盖 CH-PROBE-020。
- 仅对本用例的分组模型关闭自动健康扫描所需的启用标记，保留主备渠道及其分组绑定。按已发布模型在一次性数据库为主备渠道各准备一条可用性记录，确保删除前两条记录都存在。Worker 仍处理真实的手动探测任务。
- 在双实例环境中，由实例 A 提交一次探测，等它成功后保存结果。通过只读事务查询一次性 PostgreSQL 数据库，确认主渠道已有端点和分组绑定，并记录备用渠道的配置行数。
- 每次读取都应返回渠道模型、价格分项、端点、端点策略、可用性、分组渠道和分组模型渠道七张表各自的行数。缺失、重复或无效的计数均应报错，不能按零行处理。
- 让第二次探测停留在运行态，通过实例 B 删除主渠道。在实例 A 确认运行任务最终取消，已完成任务的状态和结果保持不变。待执行任务的取消由 Router 删除事务回归验证。
- 主渠道的七项计数应全部归零，备用渠道各项计数应保持不变。再次删除应成功，第二次探测只调用一次上游。

## 十九、发布迁移与 API/Worker 分离

### RT-OPS-001 每次发布自动应用数据库迁移

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — scripts/test_router_upgrade_hook.py
- 前置条件:临时 Router 发布目录包含升级钩子、迁移脚本、配置文件和可替代的 Router 可执行文件。
- 步骤:
  1. 调用目标版本的 `scripts/upgrade.sh post-copy`。
  2. 检查该钩子调用的可执行文件参数和配置路径。
  3. 让模拟迁移进程返回非零退出码，再次调用同一钩子。
- 预期结果:每次发布钩子都会用目标版本配置自动执行 `--mode migrate`。迁移错误以非零状态返回升级流程，Deployer 不启动目标版本。

### RT-OPS-002 Router API 和 Worker 独立启动并共享迁移后的数据库

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — scripts/test_local_source_mode.py、products/router/tests/cluster.spec.ts
- 前置条件:本地源码 Runner 已创建一次性 PostgreSQL 数据库和 Redis。
- 步骤:
  1. 未迁移时以 `api` 模式尝试启动，并确认进程退出且没有开放业务端口。
  2. 对隔离数据库并发启动两次迁移，再运行一次不含 Redis 连接地址和 API 端口的迁移。
  3. 分别以 `api`、`worker` 模式启动两个进程。
  4. 检查 API 监听其回环端口，Worker 保持运行且没有业务监听端口。
  5. 经 API 提交由 Worker 处理的异步渠道任务，并从 API 读取任务结果。
- 预期结果:迁移完成前 API 不会启动。并发及重复迁移均安全退出，迁移模式不连接 Redis。API 与 Worker 共用 PostgreSQL 和 Redis，API 只提供 HTTP，Worker 处理后台任务；关闭任一进程不要求另一进程重启。

## 二十、模型 API 限流与并发控制

源码模式会额外启动两台仅供本模块使用的 Router API 实例。它们连接同一隔离 PostgreSQL 数据库和 Redis DB 2，两个进程各自启用限流配置。实例只监听回环地址，不经过生产 Router。两个实例都设置每用户 RPM 为 6、每用户并发为 2、每用户流式输出为 24 估算 TPS、服务端每 Token RPM 为 2、并发与输出 TPS 上限为 0、并发租约为 6 秒；Token 可在测试中设置更低的独立输出 TPS。

所有拒绝用例都检查 HTTP 429、`Retry-After` 和 `rate_limit_exceeded`，并核对受控上游没有收到被拒绝的请求。每次用例使用新钱包用户、套餐、模型、渠道和 Token；fixture 在 `finally` 中释放等待中的上游响应并删除 Token、套餐、分组和渠道。

### RT-API-084 用户 RPM 跨 Token 和 Router 实例共享

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/rate-limits.spec.ts
- 前置条件:双实例限流源码夹具已启动，用户每分钟限额为 6、每 Token 为 2；测试账号具有 Responses 模型权益。
- 步骤:分别通过实例 A 和实例 B，使用同一用户的三枚 Token，各发送两次请求。再通过实例 A 使用第四枚 Token 发送请求。
- 预期结果:前六次均成功并到达上游。第七次收到限流错误，上游调用总数仍为 6，证明用户额度由共享 Redis 汇总且不会按 Token 或 Router 实例重复分桶。

### RT-API-085 Token RPM 可收紧并持久化

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/rate-limits.spec.ts
- 前置条件:服务端 Token RPM 上限为 2；同一账号有多个可用 Token。
- 步骤:分别创建 RPM 为 1、0 和 10 的 Token，并从 Token 读取 API 重新读取设置。使用 RPM 为 1 的 Token 先请求未实现的 Files API，再连续发送两次 Responses 请求。然后分别使用另外两枚 Token 连续发送三次 Responses 请求。
- 预期结果:三种配置均按原值持久化。Files API 返回 501，且不会占用模型调用 RPM。RPM 为 1 的 Token 仅第一条 Responses 请求成功；RPM 为 0 的 Token 继承服务端上限并在第二条后拒绝；配置 RPM 为 10 的 Token 仍受服务端上限 2 约束。每次拒绝均没有新增上游请求。

### RT-E2E-016 Token 并发限制按 Token 隔离并在结束后释放

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/rate-limits.spec.ts
- 前置条件:用户并发上限为 2；一枚 Token 的并发上限为 1，另一枚 Token 没有单独上限。
- 步骤:让第一枚 Token 的上游响应保持未完成，再用该 Token 发起第二次请求，并用另一枚 Token 发起请求。释放两个等待中的上游响应后，再使用第一枚 Token 调用一次。
- 预期结果:第一枚 Token 的第二个在途请求收到 429，其他 Token 的请求仍可通过；响应结束后第一枚 Token 能再次调用。每次限流拒绝都不产生上游请求。

### RT-E2E-017 用户并发跨实例共享并为长请求续租

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/rate-limits.spec.ts
- 前置条件:双实例限流源码夹具的用户并发上限为 2，租约为 6 秒；用户有两枚 Token。
- 步骤:通过两个实例和两枚 Token 各发起一个由受控上游挂起的请求。第三个请求立即尝试，再等待超过租约有效期后再次尝试。释放原请求后重新调用。
- 预期结果:两个在途请求占满同一个用户并发额度。第三个请求无论立即发送还是等待超过 6 秒均返回 429，上游不收到被拒绝请求。原请求完成释放并发槽位后，新请求成功，证明租约续期和完成释放均生效。

### RT-E2E-018 Token 流式输出速度受限且大增量保持完整

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/rate-limits.spec.ts
- 前置条件:源码模式双实例与隔离 Redis 已启动；用户输出速度为 24 估算 TPS；新建 Token 的输出上限设为 16 TPS；上游返回可重复的长文本流。
- 步骤:通过实例 A 创建输出 TPS 为 16 的 Token，读取 Token API 确认持久化。上游在单个 Responses 增量中返回超过令牌桶一秒容量的长文本，再通过流式客户端读取所有 SSE 事件并重组文本。
- 预期结果:输出被拆分为多个合法 Responses 增量，`sequence_number` 连续递增，事件间交付时间体现 Token 上限，重组文本逐字一致。最终 Responses 请求仍成功，受控上游仅收到一次推理请求。

### RT-E2E-019 用户输出速度跨 Token 和 Router 实例共享

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/rate-limits.spec.ts
- 前置条件:双实例共享同一隔离 PostgreSQL 与 Redis；用户级输出上限为 24 估算 TPS；同一用户拥有两枚无 Token 单独输出上限的 Token。
- 步骤:准备两份超过单秒突发额度的流式文本响应，分别通过实例 A 与 B、不同 Token 并发请求。逐事件读取并检查每条流的文本和完成时间。
- 预期结果:两条流都完整成功，重组文本与上游内容逐字一致；两个并发请求合计的交付时间符合共享用户桶的速度预算，不能各自获得独立的用户额度。上游各只收到一次请求。

### RT-E2E-020 无 event 字段的 Responses 文本流仍然限速

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 使用双实例限流源码夹具和受控上游，上游只发送包含 JSON `type` 的 `data` 字段。
- 为 Token 设置 16 TPS，返回超过一秒容量的文本。逐事件读取响应并重组文本。
- 预期文本完整、事件被拆分、交付时间体现限额，Responses 序号从增量到完成事件连续递增。Router 保留 data-only 的传输格式。

### RT-E2E-021 Chat 工具调用限速后元数据与参数保持完整

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 受控渠道发布 Chat Completions 端点，上游在一个增量中发送角色、工具 ID、函数名、长参数和完成信息。
- 开启 Token 输出 TPS，按客户端拼接规则重组文本、函数名、工具 ID 和参数，并检查完成标记及用量。
- 预期交付受限，工具标识和函数名没有重复拼接，参数逐字完整，结束原因和用量各出现一次且位于拆分内容之后。

### RT-E2E-022 已移除旧 Completions 入口

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 向 `/v1/completions` 和 `/api/v1/public/completions` 提交请求。
- 预期两个路径均未注册并返回 HTTP 404，不触发 Token 鉴权后的模型选路，不访问受控上游，也不占用模型 RPM、并发或计费额度。当前支持的 OpenAI 文本接口为 `/v1/chat/completions` 和 `/v1/responses`。

### RT-E2E-023 Messages 推理与工具参数流受限且签名保留

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 受控渠道发布 Anthropic Messages 端点，分别发送 `thinking_delta.thinking`、`input_json_delta.partial_json` 和 `signature_delta`。
- 开启 Token 输出 TPS，逐事件重组推理和工具参数，核对块索引、签名及消息完成事件。
- 预期推理和参数均被计量且内容完整，签名保留一次，消息正常完成。显式 event 和 data-only 两种格式均需覆盖。

### RT-E2E-024 同一 Token 的并发输出跨实例共享速度

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 为同一 Token 设置低于用户上限的输出 TPS，经两个 Router 实例同时发送长文本流。
- 预期两条流完整成功，合计交付时间符合单个 Token 的共享预算，不能按请求或实例重复获得速度额度。上游收到两次请求。

### RT-E2E-025 限速等待中断连立即释放并发槽位

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 创建并发上限为 1 且输出 TPS 较低的 Token，发起足够长的流式响应，收到首个增量后取消客户端连接。
- 使用同一 Token 再次发起请求，核对响应和受控上游调用数。
- 预期无需等待租约到期即可重新准入，原请求不再继续交付拆分内容，没有遗留并发占用。

### RT-E2E-026 极低 TPS 保留 Unicode 完整估算且不延迟非流式响应

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/output-speed.spec.ts
- 将 Token 输出 TPS 设为 1，受控上游先返回估算多于一个 Token 的单个 Unicode 字符，再返回一份较长的非流式 JSON 响应。
- 预期 Unicode 字符按完整预算等待后完整交付。非流式响应不应用输出节流，完整 JSON、最终内容和用量均正常返回。

### RT-UI-045 令牌可设置并保存请求频率、并发和流式输出速度

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/router/tests/token-ui.spec.ts
- 前置条件:本地源码 E2E Router API 和 Web 已启动，配置了钱包登录所需的 Router 管理员私钥。
- 步骤:
  1. 使用临时钱包账号创建 API Token，并在浏览器打开该 Token 的详情页。
  2. 进入基础信息编辑状态，将每分钟请求数设为 17、并发请求数设为 3、流式输出速度设为 12 TPS，然后保存。
  3. 刷新详情页，再从 Token 读取 API 获取已保存的设置。
  4. 删除本用例创建的 Token，并清理临时个人渠道和分组状态。
- 预期结果:界面允许保存非负整数限制，刷新后仍显示相同值，Token 读取 API 返回 `rpm_limit=17`、`concurrency_limit=3` 和 `output_tps_limit=12`。

### Redis 中断与恢复的专项验证

2026-12-20 另在本次独占的 Redis 容器执行真实中断演练。两台共享 Redis 的 Router 实例各开始一条 8 TPS 文本流，收到首个内容增量后停止该容器。两条已有流均保持内容完整并各收到一次完成事件，故障期间新请求返回 `503 rate_limit_storage_unavailable`，readiness 返回 503。容器恢复后 readiness 和新请求恢复 200。

演练同时发现并修复用户启停状态缓存回填失败覆盖数据库判断的问题。Router 新增回归分别验证数据库判定启用、判定停用和数据库读取失败，确保 Redis 故障不会绕过用户停用检查，也不会把缓存连接错误直接返回客户端。

这次容器中断通过一次性演练脚本执行，尚未纳入常规 Playwright 套件，不计入 24 项或目录覆盖数量。常规自动化已覆盖 Redis 故障的 Router 单元分支。生产规模负载、Redis 操作量和多实例降级容量仍需专项验证。

## 每百万 Token 定价

| 用例        | 场景                                | 业务断言                                                                                                                  |
| ----------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| PRC-E2E-001 | GR-E2E-009 的失败候选切换与成功结算 | 采用每百万 Token 的 YYC 售价，输入和输出各 1 Token 的金额为 2 YYC，成功分组只扣一次，预占全部释放，账单保留单位及最终实扣 |
| PRC-E2E-002 | GR-E2E-015 的同组渠道故障转移       | 同一分组模型下切换到不同渠道时，使用相同 YYC 售价结算；渠道参考价差异不改变用户实扣                                       |
| PRC-UI-001  | 在路由策略中比较报价并固定来源      | 每百万词元的输入、输出报价分别为 0.3、1.2 美元。取消不写入，确认后可更换来源，报价下架后仍能解除固定                      |
| PRC-UI-002  | 发布者编辑报价                      | 原始微美元回显为美元，输入 0.000001 与 1.234567 后分别提交 1 与 1234567 微美元                                            |
| PRC-UI-003  | 管理员编辑分组模型售价              | 编辑后保存 YYC 主价，重新读取时显示相同输入价、输出价和计价单位                                                           |

PRC-E2E-001 位于 `products/router/tests/group-route-order.spec.ts`，采用该套件已有的一次性数据库和 stub 配置。PRC-UI-001、002 位于 `products/router/tests/token-pricing.spec.ts`，PRC-UI-003 位于 `products/router/tests/group-pricing-ui.spec.ts`，使用真实 Router 页面和拦截的确定性 API 数据，运行时使用 `ROUTER_WEB_URL` 指向待验收前端，单地址部署可使用 `ROUTER_BASE_URL`。PRC-UI-003 验证分组售价编辑、保存请求以及再次打开后的回显。

数据库事务回滚、迁移重试及重复启动、历史目录旧单位换算和管理 API 旧单位拒绝、混合单位缓存与阶梯价格、微小金额、免费倍率、预扣退款差额、图片 Token 与采购报价换算，由 Router 的 Go 回归测试覆盖。浏览器用例和受控结算用例分别验证页面契约与请求链路。

### PRC-API-001 新价格写入统一为每百万 Token

- 优先级为 P0。
- 管理 API 创建或更新供应商、追加模型、更新渠道模型时，显式 `per_1k_tokens` 及嵌套的旧单位价格分项被拒绝。`per_1m_tokens` 与非 Token 单位仍可使用，拒绝请求不能产生部分写入。
- 历史目录种子、历史账单和 Billing 独立成本契约保持原有解释。`products/router/tests/token-pricing.spec.ts` 使用一次性渠道验证主价和嵌套价格分项的拒绝及原记录保持不变。供应商及其余管理 API 由 Router 控制器回归验证，百万 Token 结算继续由 PRC-E2E-001 验证。

Responses 测试连接一次性本机 PostgreSQL 时，若未显式设置 `PGGSSENCMODE`，测试子进程默认跳过 GSS 加密协商，避免本地认证环境等待导致超时。

## Node 支付订单恢复与退款核查

依据 Router《支付方案》第 6.2 至 6.4、7.0.1 和 8.2 节。FIN-E2E-001 覆盖缺少可恢复参数时管理端只读核查。`products/router/tests/payment-recovery.spec.ts` 覆盖 FIN-E2E-003 至 011，其中 008 和 011 分别验证浏览器与后端。本专项在二十个模块外单独统计。

本地源码批次使用启动器导出的 `ROUTER_REPO_PATH` 和 `NODE_REPO_PATH`，分别指向本批次构建的两个源码目录。缺少目录或依赖时，报出对应项目及缺失项。开发机单独运行可使用 `YEYING_SOURCE_ROOT` 指定两个项目的父目录，默认与 Tester 同级。

使用隔离用户、一次性数据库、临时 Node 商户和模拟支付渠道。004 至 011 的后端测试通过真实 Router 建单控制器和两个独立的数据库连接验证订单，测试入口注入用户身份，省略钱包登录。支付请求、签名、回调和履约经过实际服务。每项使用独立订单，可控时钟或有界等待。记录三个项目的版本和调用次数，执行结束后销毁临时进程、配置及数据库。不得使用真实支付凭证或保存带签名的支付链接。

### FIN-E2E-004 下单响应丢失后找回同一笔交易

- 优先级:P0
- 类型:跨项目 API 集成
- 状态:✅ 已实现 — products/router/tests/payment-recovery.spec.ts
- 前置条件:两个独立数据库连接共享订单库，用户可购买充值档位和套餐。
- 步骤:
  1. 分别通过扫码和 H5 建单，在 Node 已保存交易后中断返回连接。另模拟渠道创建超时，Node 返回未决交易。
  2. 并发重复提交同一商品，切换数据库连接和终端后恢复。核对商户、订单号、幂等键、原金额、描述、终端和返回地址。
  3. 分别让原交易返回待付链接、无链接的 `creating` 和无链接的 `paid`，独立读取订单及权益记录。
- 预期结果:同一购买意图仅一张 Router 订单、一笔 Node 交易、一次渠道下单。签名随机数每次更新。未决时无权益，只有待付且有效的链接可支付，已付时无需链接即可履约。

### FIN-E2E-005 回调早于建单响应和跨日补查均只履约一次

- 优先级:P0
- 类型:跨项目 API 集成
- 状态:✅ 已实现 — products/router/tests/payment-recovery.spec.ts
- 前置条件:使用充值和套餐两类订单，能够延迟创建响应和投递通知。
- 步骤:
  1. 暂停创建响应，先投递签名支付成功通知。确认 Router 通过通知中的交易号查证，再放行迟到的创建响应。
  2. 另一笔在北京时间午夜前确认收款，跨日补查后投递迟到的成功通知。另覆盖支付已记录、首次履约失败后的补发。
- 预期结果:只绑定原交易。充值批次和入账流水各一笔，套餐只开通或延长一次。已履约订单重投返回 2xx。`paid_at` 与 Node 确认时间一致，`redeemed_at` 为首次成功履约时间，重投后均保持不变。

### FIN-E2E-006 交易归属和金额冲突阻止错误履约

- 优先级:P0
- 类型:跨项目 API 集成
- 状态:✅ 已实现 — products/router/tests/payment-recovery.spec.ts
- 前置条件:两个临时商户和两张不同用户的订单，其中一张已绑定交易号。
- 步骤:
  1. 篡改创建与关单响应的金额，在查单响应中逐一替换商户号、业务订单号、交易号、金额和币种。投递其他商户和错误签名的成功通知。
  2. 尝试将同一交易绑定到两张订单，使用不同参数重放原幂等键，模拟恢复前切换商户。
- 预期结果:错误证据不能绑定交易、显示付款链接、确认关单或发放权益。原有绑定不变，冲突可核查。无效签名不产生业务写入，不向新商户重新建单。

### FIN-E2E-007 取消、过期和付款竞争时保留真实结果

- 优先级:P0
- 类型:跨项目 API 集成
- 状态:✅ 已实现 — products/router/tests/payment-recovery.spec.ts
- 前置条件:分别准备未拿到交易号、已待付和已付款的订单。
- 步骤:
  1. 在等待创建响应时请求取消，或推进时钟至付款入口过期。重复打开订单并运行后台任务，检查渠道建单次数。
  2. 有交易号时分别模拟关单超时、确认关闭、关单前付款成功。交错投递迟到通知和查单结果。
- 预期结果:取消和过期后不再发起创建，未确认关闭时不能仅在本地取消。已核实的关闭允许重新购买，已付款订单继续履约且不能被旧响应降级。

### FIN-E2E-008 页面只读轮询与跨实例查单

- 优先级:P1
- 类型:浏览器与 API 集成
- 状态:✅ 已实现。浏览器运行真实 Router 页面并模拟订单接口，后端用两个独立数据库连接模拟实例。
- 前置条件:可访问的 Router 前端，以及可分别计数的 Node 商户查询与渠道查询。
- 步骤:
  1. 模拟创建结果未决，分别打开订单详情及支付返回页。记录定时轮询、焦点恢复和手动同步请求。
  2. 两实例同时触发手动刷新与后台补查。模拟领取任务的实例中断，等待租约失效后接管。冷却期内投递成功通知。
- 预期结果:页面进入原订单，无空白窗口、错误付款入口或虚假到账提示。自动轮询仅 GET 本地订单。相同订单冷却期内至多一次主动查单，其他订单可独立处理。回调可立即履约，后续轮询可见结果。

### FIN-E2E-009 退款事件去重与履约保护

- 优先级:P0
- 类型:跨项目 API 集成
- 状态:✅ 已实现。相同退款号内容冲突和累计超额由 Router 的 `TestNodeRefundEvidence` 补充验证。
- 前置条件:各准备一笔未履约和已履约订单，覆盖余额及套餐。模拟渠道支持按退款号查询。
- 步骤:
  1. 在 Node 确认部分退款，投递两次同一事件，再分笔退完剩余金额。分别在履约前后投递，穿插迟到的付款通知和管理员补发。
  2. 模拟退款详情查询超时、事件持久化失败、同号不同金额、累计超额、原交易未绑定。另测仅退款处理中且退款失败后重新确认已付款。
- 预期结果:每个成功退款号仅累计一次。持久化失败不返回成功，已接收的待查事件可恢复。冲突告警且不改账。退款先到则阻止发放，履约先完成则保留原订单、余额或套餐并告警。仅在退款失败且无其他退款风险、查单确认已支付后恢复履约。

### FIN-E2E-010 套餐续费去重与时长累计

使用模拟商户购买 30 天套餐，对同一套餐重复提交续费，核对网关只创建一笔续费交易。付款后重复履约，再购买一次续费。从原订阅到期日算起，第一次延长 30 天，两次共延长 60 天。Router 的独立 PostgreSQL 集成测试覆盖两笔已付款订单同时进入履约和订阅更新未命中时的回滚。

### FIN-E2E-011 新订单履约核对

通过真实建单和模拟商户回调完成充值与套餐购买。核对原始入账和套餐记录，制造缺流水、套餐记录不符，再次核对并恢复证据。验证跨日调度、差异去重、已恢复状态、订单及权益无变化。浏览器验证管理员可以看到核对结果并进入对应订单。

### FIN-E2E-012 Node 商户明细双向核对

通过经过 Node 全局鉴权中间件和商户 HMAC 校验的真实签名接口，与 Router 测试数据库验证。Node 侧覆盖两个商户的数据隔离、UTC 左闭右开窗口、同更新时间的键集分页、游标范围绑定和每页上限。Router 侧覆盖 Node 独有交易、Router 交易缺 Node 明细、支付状态不一致、交易金额不符、Node 已退款但 Router 缺少签名事件，以及退款金额/交易号冲突。多页查询中途失败时，只推进完整的另一类资源检查点，失败类保持原位置并可重试。重叠扫描按商户和记录号更新快照，差异去重且证据修复后恢复。整个过程不改订单、余额或套餐权益。
