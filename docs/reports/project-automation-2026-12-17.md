# Project 工作台与交付流程回归

2026-12-17，Project 任务 286。针对工作台修复的隔离回归共 8 项，全部通过，0 失败、0 重试、0 跳过。其中 7 项为 API 集成，1 项为真实浏览器人工审核。未运行全量 Project 套件。

## 环境与版本

- Project 基线为 [v0.0.38 对应提交](https://github.com/yeying-community/project/commit/865bf1f81f43450ec5be078b5a3dbca4fb5d7eac)。先用同代码树复现，再切换到 [Project PR #63](https://github.com/yeying-community/project/pull/63) 的[修复提交](https://github.com/yeying-community/project/commit/16508866dda5eb1d21f70d7f7c910a0f6096d1f8)。浏览器使用该版本发布的 Web 静态制品。
- Tester 基线为 `b385bc2`，本批用例与本报告一同提交。用例见 [Project 目录](../test-cases/project.md) 和 [自动化配置测试](../../products/project/tests/project-automation.spec.ts)。
- 在本地临时副本运行 LaravelS、独立 MySQL 8.4、Redis、Manticore 和本地文件系统。使用一次性注册账号，项目在用例结束后删除，数据随实例回收。未向生产服务发送测试请求。
- 通过真实 API 提交结构化配置准备提案。未模拟审核、持久化或任务 API，未测试模型生成、外部执行器、部署与签名回调。登录过程不保存截图、录像或 trace。

## 结果与复现

| 用例 | 证据类型 | 实际结果 |
| --- | --- | --- |
| PJ-157-001 至 003 | API integration | 模板、关卡、权限、修订和重开通过 |
| PJ-AUTO-001 | API integration | 建项、自动追加、目标审核、旧基线拒绝、分类迁移通过 |
| PJ-AUTO-002 | API integration | 执行授权、必需证据、暂停及旧修订失效通过 |
| PJ-AUTO-003 | API integration | 非成员返回 `-4001`，旧接口拒绝改写，配置和状态保持不变 |
| PJ-AUTO-004 | E2E local | Chromium 登录、查看差异、空理由拦截、批准、核对审核人和理由、刷新后移除待办通过 |
| PJ-AUTO-005 | API integration | 50 条过期提案不再遮挡当前提案，31 条当前提案均可从详情读取 |

早期在本地端口未监听时，三条自动化用例停在注册步骤。恢复隔离环境后发现 PJ-AUTO-003 将非成员拒绝误判为通用错误码，已按 Project 返回契约修正。PJ-AUTO-005 在旧版返回空列表，修复工作台筛选后继续复现详情仅返回最近 30 项，两个问题均经同一用例验证。

先设置 `TESTER_ENV_FILE`，文件中的 `PROJECT_BASE_URL` 只指向已迁移且可注册的隔离实例。确认没有同名环境变量覆盖后，在 Tester 仓库运行以下命令。

```sh
TEST_ENV=local TESTER_ENV_FILE="${TESTER_ENV_FILE:?}" npx playwright test \
  --config=products/project/playwright.config.ts project-automation.spec.ts \
  project-delivery-workflow.spec.ts --workers=1 --retries=0
```

此记录来自本地 Playwright，未生成 Tester 服务端批次或公开报告链接。配套产品检查见 [Project 验证记录](https://github.com/yeying-community/project/blob/main/docs/development/项目自动化验证记录.md)。
