# Project 执行预算与停止反馈专项验证

2026-12-25，共享 Tester 的 PJ-AUTO-011 至 PJ-AUTO-013 在隔离 Project 上运行，3 项通过，0 失败、0 重试、0 跳过，最新补充批次耗时 4.9 秒。证据类型为 API integration。本轮没有运行预算界面的浏览器用例，也没有运行 Project 全量 Playwright 套件。

## 环境与源码

| 项目 | 本次取值与范围 |
| --- | --- |
| Project 基线 | `794a17e0bf344fc1ba33aa27d0618cd3151cd60e` 加本轮预算实现，见 [Project PR #76](https://github.com/yeying-community/project/pull/76) |
| Project 联调源码快照 | 全部实际复制文件的 SHA-256 为 `32ea0a0103d81010c1cfe9aded602c62fb0fd9e024bb246a5bbbcc057b9547fa`，包含当时的未提交新增文件。该快照包含预算弹窗冻结修订的修复，后续验证文档更新不改变已测产品代码 |
| Tester 基线 | `d2e91bb62e814697c0dd986068f6df747b78b4b1` 加本报告同批的新用例，见 [Tester PR #110](https://github.com/yeying-community/tester/pull/110) |
| 用例实现 | [project-execution-budget.spec.ts](../../products/project/tests/project-execution-budget.spec.ts) |
| 后端 | PHP 8.4.23、LaravelS，双 HTTP worker，内部定时器关闭 |
| 存储 | 独立 MySQL 8.4.10 与 Redis 7.2.6，随机容器名、一次性数据库和凭据 |
| 网络 | HTTP、MySQL、Redis 均只监听本机回环地址的临时端口 |
| 模型 | 结构化建项，未调用 AI Assistant 或真实模型，外部模型入口指向本机无服务端口 |
| 隐私 | 一次性测试账号和项目，关闭截图、trace 与录像，不发布凭据或原始身份响应 |

联调从源码复制建立独立运行目录，没有修改 Project 主工作区的 `.env`，没有迁移或重置共享本地数据库。源码指纹用于区分受测工作树快照和基线提交。最终发布的提交与树以三仓 PR 及 GitHub API 交付回执为准。

## Tester 结果

| 用例 | 实际核验 |
| --- | --- |
| PJ-AUTO-011 | 三次并发请求只建立一个运行并占一次次数。能力不足拒绝领取，双凭据不同。最终用量确认前保留未知与已知部分，确认后累计正确。相同停止字段在 MySQL JSON 重排后仍可补交最终值且不重复产生日志。常规 AK/SK 续额被拒绝，实际用户增加额度后可建立新运行，历史消耗保留。旧修订提交预算被拒绝，已更新额度保持不变 |
| PJ-AUTO-012 | 实际用户暂停后普通写入撤销，原领取令牌与观察凭据仍可回传有限结果。错误密钥、不同令牌、跨运行和冲突序号拒绝，同内容重试幂等。退出后停止声明固定，可补交一次最终用量，暂停与取消状态保持。恢复后使用新运行 ID |
| PJ-AUTO-013 | 领取返回明确时区与两秒任务截止，服务端授权耗尽后拒绝普通状态回报，受限观察仍可补交。累计秒数为二，新运行受阻。实际用户增加总额度后只获得剩余两秒 |

各用例通过独立读取接口核对持久化状态。项目和令牌在 `finally` 中删除，一次性账号随整个临时实例删除。退出回执在这三条用例中由测试客户端声明，没有启动受监督进程。

## 配套本地命令联调

同一隔离 Project 另外运行真实 Marketplace Skill CLI 和本机假进程，结果单独记录，不计入上述三条 Tester 用例。

| 场景 | 结果 |
| --- | --- |
| 两秒授权截止 | 假进程从监督器启动至退出约 1.850 秒，进程会话已退出，回执成功上传，服务端累计授权时间为二秒。剩余时间受领取时刻与秒级截止精度影响 |
| Token 上限触达 | 额度为 10，私有累计文件报告 12。假进程约 0.413 秒后停止，回读用量为 12，`billing_verified=false` |
| 实际用户暂停 | 已启动假进程停止，普通密钥清理，有限回执上传。随后 CLI 补交最终用量成功，任务仍暂停 |
| 明确拒绝后修正领取 | 首次缺少监督能力被拒绝，原状态保存拒绝标记。补齐能力后使用同一领取编号成功，旧拒绝标记清除 |
| 退出后的领取恢复 | 自然退出并上传回执后，使用另一份恢复文件找回相同领取密钥。监督器根据服务端退出记录拒绝新命令，验证标记文件没有创建 |

私有结果目录的回收回执确认 fixtures 和凭据已删除、LaravelS 已停止、MySQL 与 Redis 容器及卷已移除。该结果来自本地 Playwright 与 CLI，没有生成 Tester 服务端批次或公开运行链接。

## 复现方式

准备已经执行 `2026_12_25_000001_add_execution_budget_observations` 迁移且允许注册一次性账号的隔离 Project。将私有环境文件中的 `PROJECT_BASE_URL` 指向该实例，确认没有同名环境变量覆盖，然后在 Tester 仓库执行以下命令。

```sh
TESTER_ENV_FILE="${TESTER_ENV_FILE:?}" npx playwright test \
  --config=products/project/playwright.config.ts \
  project-execution-budget.spec.ts --workers=1 --retries=0
```

TypeScript 类型检查、该文件 ESLint 与 Playwright 用例发现均通过。用例定义见 [Project 用例目录](../test-cases/project.md)，产品 PHP 全套、迁移与 Skill 回归见 [Project 验证记录](https://github.com/yeying-community/project/blob/main/docs/development/项目自动化验证记录.md)。

## 验收边界

预算弹窗、移动端和其他浏览器仍待浏览器专项。真实模型会话、宿主原生中断、已脱离进程会话的命令、远端作业及供应商账单未验收。客户端用量与停止声明保留其来源，不能独立证明供应商扣费或成员设备状态。本轮没有连接生产、合并 PR 或部署。
