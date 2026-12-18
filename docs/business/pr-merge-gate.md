# PR 合并前 Tester E2E 质量门禁

## 目标与状态

本文件是 PR 合并前 E2E 门禁的设计方案。门禁 API、GitHub 工作流和分支保护尚未在当前 Tester 版本实现或启用。方案完成部署和演练前，不应把当前定时全量结果称为 PR 门禁，也不能据此阻止或批准 PR 合并。

目标是在个人仓库向社区仓库提交 PR 时，针对该 PR 与当前社区基线合成的确切代码运行相关 E2E 用例，并由 GitHub 必需检查阻止未通过的代码进入 `main`。

## 设计原则

- 每次检查绑定社区仓库、PR 编号、head commit、base commit 和待合并的合并候选 commit。
- 后续 PR commit 或 base 更新会使先前检查结果失效。
- 使用一个稳定的 GitHub 检查名 `Tester E2E Gate` 聚合动态测试范围。
- Tester 为每个 PR 检查分配持久批次，并将源码、测试配置、用例结果和报告绑定到同一批次。
- 环境启动失败、报告未生成、提交 SHA 不匹配和未批准的跳过均不得通过。
- PR 源码在隔离环境中作为未审核代码执行，不能接触生产数据、部署配置或可复用凭证。
- GitHub workflow 只负责把 PR 元数据提交给 Tester 并等待结果，不在 workflow 中检出或执行 PR 源码。

## 触发范围

| GitHub 事件                                                              | 目的                   | 测试目标                                                               |
| ------------------------------------------------------------------------ | ---------------------- | ---------------------------------------------------------------------- |
| `pull_request_target` 的 opened、synchronize、reopened、ready_for_review | 创建或刷新 PR 门禁     | Tester 从社区仓库的 PR merge ref 读取合并候选，并核对 head 与 base SHA |
| `merge_group`                                                            | 校验合并队列候选       | 测试合并队列给定的 head SHA                                            |
| `pull_request_target` 的 closed                                          | 取消尚未完成的 PR 批次 | 取消已关闭且尚未执行完成的批次                                         |

社区仓库工作流采用 `pull_request_target` 时，必须只运行社区仓库中可信的内联步骤。工作流不得 checkout PR 分支、运行 PR 提供的脚本或加载 PR 中的 action。PR 源码的拉取和执行只能由 Tester 的隔离 runner 完成。

当前 GitHub 上由个人仓库向社区仓库发起 PR。事件和 API 中必须同时核对目标仓库、源仓库、PR 编号和 commit SHA。Tester 只允许访问配置中的社区仓库，不能按未经校验的 URL 任意 clone，以免将源码输入变成 SSRF 或凭据窃取入口。

## 测试范围

Tester 根据 PR 文件路径和 [项目依赖关系](../project-dependency-map.json) 得出受影响项目，并扩展其直接依赖的端到端场景。

| 改动类型                                              | 默认范围                                           |
| ----------------------------------------------------- | -------------------------------------------------- |
| 单个产品内部实现                                      | 该产品的完整 E2E 套件                              |
| 身份、钱包、公共 API、路由或跨产品协议                | 改动产品和依赖图中直接受影响的消费方               |
| 共享测试 runner、服务启动、迁移、fixture 或公共中间件 | 依赖该共享能力的项目，无法确定时跑当前门禁全量范围 |
| Tester 自身代码                                       | Tester 自检，以及本次变更影响的测试项目            |
| 仅文档、注释等不影响运行的变更                        | 记录“不需要 E2E”的理由，其他基础检查仍照常运行     |
| 变更范围无法可靠解析                                  | 扩大为全量，禁止静默缩小测试范围                   |

范围解析结果应作为批次快照保存，包含被纳入和被排除的项目及原因。开始门禁前，每个将被执行的项目必须在环境清单中启用且具备已验证的隔离启动适配器。依赖缺失不能通过把项目排除或将用例标记为 skip 来规避。

## 端到端流程

```plantuml
@startuml
actor "个人仓库贡献者" as Contributor
participant "社区仓库 GitHub" as GitHub
participant "Tester Gate API" as API
database "Tester 批次队列与证据库" as Queue
participant "隔离源码 runner" as Runner
participant "GitHub Actions 检查" as Check

Contributor -> GitHub : 创建或更新 PR
GitHub -> Check : 触发 pull_request_target
Check -> API : 提交仓库、PR、head/base SHA
API -> API : 校验仓库白名单、PR 和 merge SHA
API -> Queue : 按 PR 与 merge SHA 幂等创建批次
Check <-- API : 返回 gate_id
Queue -> Runner : 排队后运行隔离 E2E
Runner -> Runner : 准备依赖并启动源码服务
Runner -> Queue : 保存用例结果、提交 SHA 和报告
Check -> API : 轮询 gate_id 状态
API --> Check : queued / running / passed / failed / blocked
Check -> GitHub : 发布 Tester E2E Gate 检查结论
GitHub --> Contributor : 显示检查状态并执行必需检查规则
@enduml
```

Tester 批次需要使用独立源码工作区、数据库、临时账号和可清理的端口资源。运行环境不挂载生产配置，不导出 GitHub 凭证给产品进程，测试日志和报告在发布前进行敏感信息清理。两个 PR 即使同时运行也不能共享可变数据库或覆盖彼此的源码目录。

## Tester API 方案

下列接口是建议契约，尚未实现。完成后应同步加入 [OpenAPI 契约](../openapi/openapi.yaml)。

### 创建门禁

```http
POST /api/v1/gates
Authorization: Bearer <专用门禁令牌>
Idempotency-Key: yeying-community/router:123:<merge-sha>
Content-Type: application/json
```

请求至少包含 `repository`、`pull_request`、`head_sha`、`base_sha`、`merge_sha` 和 GitHub 事件类型。服务端校验 SHA 格式、仓库白名单、PR 当前状态以及各 SHA 的关联关系后，返回 `202` 和稳定的 `gate_id`。重复请求复用相同 PR 与 merge SHA 的活动批次。

### 查询门禁

```http
GET /api/v1/gates/{gate_id}
Authorization: Bearer <专用门禁令牌>
```

响应包含批次状态、源码标识、测试项目、测试数、通过数、失败数、跳过数、开始与结束时间和报告链接。查询结果只针对该 `gate_id`，不能退回最近一次全量报告作为替代。

### 凭证权限

GitHub Actions 使用专用 `TESTER_GATE_TOKEN`。它与 Skill 只读分析 Token、钱包会话和报告分享 Token 分离，只能提交或读取门禁批次。令牌应可到期、撤销和审计，并限制目标仓库。GitHub Action Secret 只放在社区仓库，不能放入个人 fork 或 PR 工作流。

门禁接口不应允许任意 shell 命令、任意仓库地址、任意环境变量或任意测试路径。项目范围由 Tester 自己根据固定清单和依赖数据计算。

## 状态和通过条件

| Tester 状态 | GitHub 检查结论 | 说明                                     |
| ----------- | --------------- | ---------------------------------------- |
| `queued`    | queued          | 已接收并进入共享队列                     |
| `running`   | in progress     | 正在准备环境或执行用例                   |
| `passed`    | success         | 有当前 merge SHA 的完整有效证据          |
| `failed`    | failure         | 一个或多个有效用例失败                   |
| `blocked`   | failure         | 中间件、源码服务、迁移或测试环境无法准备 |
| `invalid`   | failure         | 仓库、PR、SHA、配置或范围校验失败        |
| `timeout`   | failure         | 超过门禁时限                             |
| `canceled`  | cancelled       | PR 关闭或由更新的 commit 替代            |

计划范围必须全部完成且没有未授权的 skip。至少验证：

- 实际测试的 merge SHA 等于提交给 GitHub 的目标 SHA。
- 被选项目均完成，测试总数大于零。
- 失败、错误和未批准的 skip 均为零。
- 报告、JUnit 和批次元数据均新鲜且相互一致。
- 没有服务启动失败、预检失败或结果发布失败。
- 批次结束时，PR 仍指向相同 head SHA 和 base SHA。

可批准的条件跳过应在版本化基线中记录用例 ID、原因、替代证据、责任人和到期日期。到期后没有重新批准的例外按失败处理。仅文档变更可以由范围分类明确标记为不需要 E2E，但不能把测试项目执行过程中产生的跳过归为文档例外。

## GitHub 必需检查

每个社区仓库 `main` 配置规则集，要求 `Tester E2E Gate` 成功。配套要求包括：

- PR 必须通过检查后才能合并。
- 新 commit 或 base 更新使旧 SHA 的结果失效。
- 不允许直接推送到 `main`。
- 合并队列启用后，在 `merge_group` 候选上重新运行同一个检查。
- GitHub Action 对 Tester 超时、API 错误、无效响应和未识别状态 fail closed。
- PR 页面上的评论和飞书通知只用于查看，不作为保护分支的依据。

Required check 的最终判定由社区仓库的 GitHub Actions 工作任务产生。它轮询 Tester 的门禁结果，再以自身成功或失败状态反馈给分支保护。Tester 不需要持有可以绕过分支保护的 GitHub 凭证。

## 与现有批次的关系

PR 门禁、main 增量测试和每日全量使用同一持久化批次基础设施，但具有不同目标和结论范围。

| 类型               | 测试目标                   | 是否阻止 PR 合并 |
| ------------------ | -------------------------- | ---------------- |
| PR 门禁            | 指定 PR 的合并候选 SHA     | 是               |
| 社区 main 增量批次 | 社区 main 上发生变化的项目 | 否               |
| 每日全量批次       | 配置中的全量项目及当前基线 | 否               |
| 控制台手动批次     | 用户选择的项目或全量范围   | 否               |

当前 `/api/run` 使用钱包浏览器会话和 CSRF 校验，Skill Token 仅有读取分析能力。PR 门禁应使用单独机器令牌和门禁状态接口，不能放宽浏览器写接口，也不能将分析 Token 改成写权限。

## 当前缺口与实施阶段

1. 为已完成隔离启动验证的项目建立 CI 源码检出适配器，支持按固定 SHA 启动和清理。
2. 增加 Gate 数据模型、迁移、专用机器令牌、创建与查询 API、幂等、取消和审计。
3. 实现 merge SHA 校验、依赖闭包范围计算、有限并发隔离和结果失效规则。
4. 在一个仓库试点可信 GitHub Action，不 checkout PR 代码，按固定 Gate 状态轮询。
5. 验证 head/base 更新、PR 关闭、超时、服务失败、报告失败和并发场景。
6. 为试点仓库启用 required check 和 merge queue，再逐一扩展其他仓库与项目。

先在环境及隔离适配已验证的项目上试点。其余项目在服务、数据库、迁移和外部依赖未准备好前，不能作为“已通过”的合并门禁覆盖范围。
