# Skill 维护流程

本文面向 Tester 运维人员和测试贡献者，说明 Marketplace 的 `yeying-tester` 如何利用 Tester 证据执行单次排查、覆盖审查和可选 PR 交付。Skill 的权威实现位于 Marketplace 仓库的 `skills/yeying-tester/`，Tester 提供只读分析契约和真实服务测试能力。

## 当前状态

维护控制器已经具备单次执行入口、证据采集、任务去重、覆盖轮转、隔离源码分析、受限修复、验证和 `yeying-github` 交付阶段。周期触发由部署环境的外部调度器负责，Skill 命令自身不创建或启用 cron、systemd timer 或常驻进程。

2026-12-20 现场已安装两个 Skill，并配置私有凭据、证据采集和文件系统隔离。维护模型为 `gpt-5.6`，支持从 `auth.json` 的 `url` 读取中转站地址。

本次使用 Marketplace PR #28 的候选 Skill，在私有目录完成了真实受控试跑。源码准备已通过，并记录了精确源码提交和实际 Git 传输方式。随后模型调用返回 HTTP 403 和账号权益不足，任务记录为 `model-entitlement`，没有修改产品源码。

2026-12-20 已将该修复的贡献者提交 `8fc32af9dd2cd553921af4cf3f1a212e800881f1` 安装到现场 `~/.codex/skills/yeying-tester/`。安装前保留了旧目录，私有配置未改动。服务器上的 69 项 Skill 单元测试通过，`doctor` 确认分析依赖就绪。安装后的一次采集因全量批次占用锁而正确记录为 `deferred`。安装回执和旧版本保存在私有维护数据目录的 `installations/` 下。PR #28 当时仍未合并，此安装记录不能视为社区主分支已发布该修复。

现场仍为分析模式，GitHub 交付关闭，各项目真实 E2E 验证命令尚未配置。没有为维护功能创建或启用周期任务。Tester 既有的每日全量调度和 Deployer 升级 cron 独立运行。

### 恢复条件

- 使用具有可用权益和额度的 `gpt-5.6` 模型凭据，再执行一次有界分析，确认取得有效分析结果。
- 将维护 Skill 的 Git 传输修复合入社区主分支，并在后续升级时核对现场安装回执。现场已保留服务器现有 SSH 或 HTTPS 访问方式，Git 失败细节仅写入任务私有 `git.log`。
- 为允许修复的产品逐项准备真实本地服务验证命令，检查新鲜 E2E 结果和源码版本。
- 分别确认修复模式、GitHub 交付配置和生产触发方式的实际状态。

这些条件应逐项验证。仅安装 Skill、通过 `doctor` 或读到测试证据，都不足以证明无人值守修复已工作。

## 职责与权限

| 组件 | 职责 | 权限边界 |
| --- | --- | --- |
| Tester 控制服务 | 批次、用例、配置存在性、尝试记录和脱敏失败证据 | 分析 Token 只读，不能触发测试、授权成员或操作 GitHub |
| `yeying-tester` 控制器 | 选择工作、隔离源码、执行模型和验证、记录结果 | 显式配置项目范围、执行预算和独立工作目录 |
| Codex 子进程 | 分析根因、评估用例、在修复阶段修改源码副本 | 不持有 Tester Token 或 GitHub 凭证，Git 元数据只读 |
| 验证命令 | 使用真实本地产品服务验证修复和新增用例 | 配置由维护者提供，需要隔离账号、数据、中间件与浏览器 |
| `yeying-github` | 将已提交的个人 main 推送到 fork 并创建或更新社区 PR | 不合并 PR、不部署、不修改分支保护 |
| 外部调度器 | 在明确启用后周期调用单次入口 | 调度安装和启用状态单独记录 |

生产上的应用配置继续遵循[配置说明](configuration.md)。维护控制器的 Agent 配置属于 Skill 客户端配置，存放在执行账号的 `~/.config/yeying/`。运行记录属于持久化数据，存放在私有数据目录。这不会把 Tester 服务配置重新迁回 `/data/`。

## 单次执行过程

```plantuml
@startuml
actor "维护者或外部调度器" as Trigger
participant "yeying-tester 控制器" as Skill
participant "Tester 只读分析 API" as API
database "私有维护状态" as State
participant "隔离 Codex" as Agent
participant "真实服务验证" as Verify
participant "yeying-github" as GitHub

Trigger -> Skill : 单次 run
Skill -> State : 尝试独占锁并读取处理记录
Skill -> API : 概览、用例、批次和脱敏失败证据
Skill -> Skill : 选择最新失败与轮转覆盖审查
alt 测试批次正在运行或等待
  Skill -> State : 记录 deferred 后退出
else 可以执行
  Skill -> Agent : 当前社区 main 副本和脱敏证据
  Agent --> Skill : 根因分类、证据和覆盖缺口
  alt 已配置修复模式且证据支持修改
    Skill -> Agent : 修改允许仓库的源码副本
    Agent --> Skill : 候选修改
    Skill -> Verify : 获取 Tester 锁并运行可信验证命令
    Verify --> Skill : 新鲜 E2E 结果与退出状态
    alt 验证通过且已配置交付
      Skill -> GitHub : commit、dry-run、push 和 PR
      GitHub --> Skill : 远端提交与 PR 链接
    end
  end
  Skill -> State : 保存结果、限制和下次重试条件
end
Skill --> Trigger : 退出状态和运行回执
@enduml
```

每轮优先处理最新可归属批次。同一个全量批次在服务预检失败时只生成一个共享阻塞调查。`skipped`、`flaky`、预期失败和未执行都需要单独解释，不计作通过。相同证据有冷却期，源码版本或失败证据变化后可以再次选择。覆盖审查按最久未完成审查的项目轮转，即使用例全绿也会检查。

## 配置和检查命令

| 文件或目录 | 作用 |
| --- | --- |
| `~/.config/yeying/tester.json` | Tester 站点和只读分析 Token，权限 `0600` |
| `~/.config/yeying/tester/maintenance.json` | 允许项目、源码位置、模式、预算、验证和交付配置，权限 `0600` |
| `~/.codex/skills/yeying-tester/` | 安装的 Skill 和执行脚本 |
| `~/.codex/skills/yeying-github/` | 独立 GitHub 交付 Skill |
| `~/.yeying/skills/github/config.toml` | GitHub 凭证，权限 `0600`，不提供给模型 |
| `/data/test-results-private/maintenance/` | 现场私有证据、隔离源码、状态和过程日志，目录权限 `0700` |

维护模型 API Key 由 `~/.codex/auth.json` 保存，权限 `0600`。如使用中转站，可在这个 JSON 中设置顶层 `url`，例如 `{"OPENAI_API_KEY":"<API key>","url":"https://relay.example/v1"}`。显式配置的 `agent.provider_url` 优先于 `auth.json` 的 `url`。维护控制器会将 URL 写入临时 Codex `config.toml`，临时凭据副本不会包含 `url`。

在安装目录下执行以下命令可查看就绪状态、采集证据、单独分析一个项目以及读取结果。

```bash
cd ~/.codex/skills/yeying-tester
python3 scripts/maintenance.py --config ~/.config/yeying/tester/maintenance.json doctor
python3 scripts/maintenance.py --config ~/.config/yeying/tester/maintenance.json run --collect-only
python3 scripts/maintenance.py --config ~/.config/yeying/tester/maintenance.json run --project router
python3 scripts/maintenance.py --config ~/.config/yeying/tester/maintenance.json status
```

`doctor` 的 `ready_for_analysis` 检查可执行文件、目录和配置，不代表模型账号具有可用权益，也不代表真实 E2E 环境已经配置。模型权限要通过一次受控分析验证。`projects_without_e2e_verification` 必须在启用自动交付前逐项处理。

完整字段、默认值和维护脚本测试由 [Marketplace 维护手册](https://github.com/yeying-community/marketplace/blob/main/skills/yeying-tester/references/maintenance.md) 维护，模板为同目录下的 `assets/maintenance.json.example`。`repositories` 记录完整依赖闭包，`writable_repositories` 限定可修改仓库。部署时应使用已评审提交，不能把未合并代码和生产当前版本混为同一状态。

## 验证真实价值

用例完整性需要同时比较需求、文档、可执行 spec、实际执行结果和依赖配置。用例数量或 ID 匹配率只能帮助发现差异，不能证明真实用户路径已经覆盖。

新增与存量用例统一遵循 [E2E 真实用户路径标准](../quality/e2e-authenticity.md)。例如钱包邮箱身份验证必须经过真实钱包弹窗、本地 Node、SMTP 和 Mailpit，还要验证切换邮箱页面后弹窗关闭、重新打开并继续提交验证码的恢复流程。核心请求改成 mock、放宽断言、删除测试或新增跳过都不能作为自动修复。

自动交付要求维护者配置真实 E2E 验证命令，产出当前项目的新鲜执行文件，并保留原来已经观察到的用例和 ID。控制器检查执行状态、结果覆盖和候选补丁是否变化。命令是否真正代表用户路径仍需维护者评审，不能依赖模型自行声明。

## 并发、恢复和限制

维护独占锁防止自身重叠执行。发现 Tester 活动或排队批次时，本轮只保留采集结果并退出。验证阶段再次尝试 Tester 批次锁，获取失败后记录等待原因。现有每日全量调度和 Deployer 升级流程保持原状。

模型和验证进程使用 bubblewrap 隔离文件系统与进程，无法看到宿主机私有配置、GitHub 凭证和 Docker socket。为访问模型及仓库网络，当前仍共享宿主机网络，不应把它描述为完整的网络隔离环境。

过程日志保持私有。模型账号权益不足、Token 失效、环境依赖缺失、个人 fork 存在无关未合并改动或验证不通过，都应记录为阻塞。不要反复重试付费模型或通过跳过用例消除告警。停止单次进程可发送 `SIGTERM`，控制器会终止子进程组并记录中断。

当前版本用时间和日志大小控制执行预算，没有实现金额预算硬限制或历史目录自动清理。生产应使用专用模型配额，并在独立数据盘管理运行记录。所有 PR 保留人工评审，不自动合并或部署。
