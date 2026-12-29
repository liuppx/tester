# Tester 文档入口

本文档说明 Tester 的产品文档如何组织，适用于维护 E2E 用例、控制服务、测试环境和部署流程的贡献者。新读者建议先看项目[核心概念](architecture/核心概念.md)，再按目标进入对应专题。

## 按任务阅读

| 目标 | 推荐阅读 |
| --- | --- |
| 了解 Tester 的对象、角色和运行模式 | [核心概念](architecture/核心概念.md) → [系统架构](architecture/系统架构.md) → [数据结构](architecture/数据结构.md) |
| 查看每个产品计划覆盖哪些场景 | [测试用例目录](test-cases/README.md)；自动化实现位于 `products/<project>/tests/` |
| 理解批次触发、并发控制和恢复 | [测试批次](business/batches.md) |
| 设计 PR 合并前的 E2E 必需检查 | [PR 合并前质量门禁方案](business/pr-merge-gate.md) |
| 查看历史测试证据和基线 | [E2E 基线](business/e2e-baseline.md) |
| 配置身份登录、成员和分析令牌 | [钱包身份与访问控制](identity/wallet-access.md) |
| 了解产品和服务依赖 | [依赖关系](integrations/project-dependency-map.md)；机器可读数据见 [`project-dependency-map.json`](project-dependency-map.json) |
| 接入 Tester HTTP API | [API 说明](openapi/README.md) 与 [OpenAPI 契约](openapi/openapi.yaml) |
| 将单产品测试结果交给 Project 验收 | [预览和回传 Project 证据](integrations/project-evidence.md) |
| 通过 Skill 排查失败、审查覆盖并准备修复 PR | [Skill 维护流程](operations/skill-maintenance.md) |
| 本地运行、配置、部署、排障 | [操作手册索引](operations/README.md) |
| 评审 Social 跨设备登录试点 | [试点方案](integrations/social-passport-proposal.md)；实际执行步骤见[运行手册](operations/social-passport.md) |
| 了解 Tester Web 的产品目标 | [Web 产品简述](business/web-product-brief.md) |

## 目录职责

| 目录 | 职责 |
| --- | --- |
| `architecture/` | 核心术语、系统边界和持久化数据模型 |
| `business/` | 测试批次、覆盖基线和 Web 产品目标 |
| `identity/` | 钱包身份、成员授权和分析访问令牌 |
| `integrations/` | 产品依赖图及跨产品集成方案 |
| `openapi/` | HTTP API 使用说明和机器可读契约 |
| `operations/` | 配置、部署、报告、测试环境和执行手册 |
| `test-cases/` | 各项目测试范围与测试编号索引 |
| `reports/` | 专项回归与运行故障的日期、范围和证据，例如 [Project 审核与跟进](reports/project-review-2026-12-26.md)、[Project 人工审核](reports/project-automation-2026-12-17.md)、[执行预算与停止观察](reports/project-execution-budget-2026-12-25.md)及 [2026-12-19 全量批次未生成报告](reports/full-run-incident-2026-12-19.md) |

## 权威来源与状态

| 信息 | 权威来源 |
| --- | --- |
| Tester 术语、架构、数据模型 | `architecture/` 文档；数据库以 `scripts/migrations/` 为准 |
| HTTP API 路径和字段 | `openapi/openapi.yaml`；真实处理器决定部署版本行为 |
| 配置键与默认值 | 根目录 `*.template`、`local-test-dependencies.json` 和[配置说明](operations/configuration.md) |
| 测试覆盖意图 | `test-cases/`；实际断言以 `products/<project>/tests/` 为准 |
| 部署和可复现运维步骤 | `operations/` 文档及社区 `book/yeying/specification/` 当前规范 |
| 某次运行结果 | Tester 报告及其批次元数据；[E2E 基线](business/e2e-baseline.md)只汇总有日期的历史证据 |
| 远端机器当前状态 | 需在机器上重新核查；历史快照不能代表当前状态 |

文档中的设计状态明确标为当前实现、规划、待评审或历史记录。历史结果保留运行日期、版本和范围，不用于推断当前环境就绪。方案文档不代表已部署功能。

## 维护文档

一个主题只保留一个权威正文，其他入口用相对链接引用。新增、移动或删除文档时同步更新本索引、根 README、Markdown 链接、代码内路径引用和确有需要的跨仓链接。运行事实以代码、配置模板、迁移和可复核报告校对。提交前检查相对链接、Markdown 格式、隐私信息和对应的文档路径测试。`test-cases/` 可以独立按用例治理，本次文档结构调整不要求重写其内容。
# 质量治理

- [E2E 真实用户路径标准](quality/e2e-authenticity.md)
- [存量 E2E 真实度审查进度](quality/e2e-inventory.md)
