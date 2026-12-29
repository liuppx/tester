# 向 Project 回传测试证据

使用 [project_evidence.py](../../scripts/project_evidence.py) 对照任务约定检查一批已经发布的单产品测试。默认只预览。人工核对并显式传入 `--send` 才会请求 Project。脚本不运行测试、不修改调度器，也没有人工验收权限。接收规则见 [Project 交付证据协议](https://github.com/yeying-community/project/blob/main/docs/protocols/项目交付证据协议-v1.md)。

## 开始测试前

1. 在 Project 确认任务已绑定产品仓库、PR 和头提交，启用了 Tester 检查。套件名对应 Tester 产品目录，套件版本为将运行测试的 Tester 完整提交。确认必测用例编号。
2. 用支持 `review.tester_required` 的 `yeying-project` 读取同一任务，私下保存原始响应。核对 `server_time` 早于批次，`review.revision`、`head_sha`、`repository` 和必测集合正确。示例使用已安装的 Codex Skill。

```bash
umask 077
pyenv exec python3 ~/.codex/skills/yeying-project/scripts/project_api.py \
  execution-review --task-id 123 --profile project > "$HOME/review-123.json"
```

3. 使用[本地源码模式](../operations/local-source-mode.md)进行单产品测试。需要验证已合并的 PR 头提交时，按下节显式传入审核快照。发布完成后，核对报告授权访问、私有批次、公开摘要与原始源码清单。签发环境只接收可信运行器的资料，禁止采用由被测代码自行提供的报告和审核文件。

**提交必须完全一致。** 默认运行器取社区 `main`。合并提交与 PR 头提交可能不同。即使文件内容相同，也不能改写报告、重新标注提交或用批次结束后读取的任务摘要补签。缺少匹配批次时保留待验证状态。

## 按已合并的 PR 头提交运行

先确认 Project 的 `review.evidence.pr` 来源为 `github` 且状态为 `passed`。在备好隔离环境和运行配置的 Linux Tester 主机上执行。命令会启动该产品的整套测试，可能调用真实模型，需提前确认费用和通知范围。请使用包含此入口的 Tester 服务制品，确保 `release.json` 的 `source_commit` 等于任务约定的 `suite_revision`。从源码运行时使用干净的 Tester 工作树。

```bash
TESTER_LOCAL_SOURCE_MODE=1 scripts/run-tests.sh --project project \
  --project-review "$HOME/review-123.json"
```

- 只支持手动单产品批次。日常全仓运行、控制器调度和部署触发沿用原来的取版规则。`TESTER_TARGET_SHA` 单独出现不会指定源码，显式传入快照时若目标冲突则停止。
- 产品和依赖仓库的远端都须指向对应的 `github.com/yeying-community` 仓库。运行器先读取社区 `main` 与目标 `refs/pull/<编号>/head`，只拉取 `main`，要求 PR 引用匹配快照，头提交是主线第一父历史里某个双亲合并的第二父提交，且两者文件树相同。运行器实际检出该头提交。依赖仓库使用各自的社区 `main`。
- 未合并、变基合并、压缩合并、合并时有额外改动、历史不全或远端版本变化均可能导致预检失败。检查私有批次的 `test.log`，重新核对任务和仓库。不要改用其他提交补签。运行器不在线读取 Project，开始前应获取最新快照，接收端仍会检查当前任务修订。
- 私有 `source-commits.json` 的 `project_target` 记录任务、修订、PR、头提交、合并提交、社区主线和 Tester 版本。`batch.json` 与源码清单都记录审核快照摘要。公开报告只沿用原有版本字段。签发时使用同一份原始 JSON，回传器会重新核对快照和所有产品及依赖版本。

## 预览与发送

在 Tester 根目录执行。以下时间、地址和文件路径仅为示例。报告地址只接受 HTTPS 站点，不含路径、查询参数、共享令牌或凭据。运行编号取自目标批次。

```bash
args=(--review "$HOME/review-123.json" --product project \
  --run 2026-12-28_23-22-21+0800 --report-origin https://tester.example.org)
pyenv exec python3 scripts/project_evidence.py "${args[@]}"
```

默认读取 `/data/test-results-private` 和 `/data/test-results`，也可用 `--private`、`--public` 指定同一环境的两个根目录。前者提供单产品批次下的 `batch.json`、`source-commits.json`、`execution.json`，后者提供该编号对应的 `summary.json` 和 `index.html`。预览不读取签名密钥，不联网。确认报告可由审核人访问后，再在受信任的签发环境执行以下命令。

```bash
pyenv exec python3 scripts/project_evidence.py "${args[@]}" --send \
  --project-origin https://project.example.org --secret-file /secure/tester-webhook.key
```

密钥文件只含与 Project 的 `PROJECT_TESTER_WEBHOOK_SECRET` 对应的一行内容，由签发账号持有，权限为 0600 或更严。密钥不得传给被测产品、Playwright、模型或普通分析令牌。Project 地址使用 HTTPS，仅隔离联调允许 HTTP 回环地址 `127.0.0.1`。轮换时分别更新接收端与签发端，重载接收端配置，先确认旧密钥已失效。

## 判断结果

- 单产品批次必须为 `local-source` 且已发布。全仓批次、预检失败、没有正式 Playwright 结果、缺少匹配提交或完全没有必测用例时不签发。
- 汇总所有命中约定的测试变体。单产品批次成功、必测 ID 全部覆盖、通过数至少等于 ID 数且每个命中的变体首次执行即通过，才发送 `passed`。缺项、跳过、预期失败、失败或重试均不能放行。缺项写入 `missing_case_ids`。脚本只核对该批已记录的变体，不能证明过滤器未排除其他变体。
- 进程退出码 0 表示成功生成预览或已确认收件，测试结论看 `evidence.status`。Project 接收成功后返回正整数 `receipt.event_id` 和布尔值 `receipt.duplicate`。连接中断或未确认时先回读同一任务，必要时用原快照与原批次重发。相同任务、修订和运行编号使用同一事件键。命令不自动重试或跟随重定向。
- 收件后重新读取 `review.missing`、`review.evidence.tester.facts` 和验收关卡。旧修订、晚到的旧批次或错误签名不能替换当前证据。需要补跑时先取得新快照，再发起新批次。
