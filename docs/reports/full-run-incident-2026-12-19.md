# 2026-12-19 每日全量测试未生成报告

## 结论

北京时间 2026-12-19 03:00 的全量批次已由 Tester 控制服务调度并执行到源码服务预检阶段。批次因 MinIO 中间件未运行而阻断，没有启动 Playwright，也没有生成新的公开报告。Tester 随后尝试发送环境失败通知，飞书 webhook 返回非零业务响应，通知发送失败。两项故障叠加后，群内既没有本轮报告，也没有失败提醒。

当前公开报告索引最后一次全量结果仍是 2026-12-16 03:00 的失败批次。它不是 12 月 19 日的结果。

## 证据

| 检查项                         | 观测结果                                                 |
| ------------------------------ | -------------------------------------------------------- |
| Tester 版本                    | `v0.1.72`                                                |
| 每日配置                       | `03:00`，`Asia/Shanghai`，每日计划启用                   |
| root crontab 与 systemd timers | 没有独立的 Tester cron 或定时器                          |
| 调度入口                       | 正在运行的 `tester-control.service` 内部每日调度线程     |
| 批次计划日期                   | `2026-12-19`                                             |
| 批次 ID                        | `c5ea4676b872491cddcb8725`                               |
| 私有执行目录                   | `/data/test-results-private/2026-12-19_03-00-00+0800/`   |
| 批次 stage                     | `preflight-services`                                     |
| 失败信息                       | 本地端口 9000 上的 middleware `minio` 不可用             |
| 公共报告                       | `/data/test-results/latest.json` 仍指向 2026-12-16       |
| 飞书发送日志                   | `Feishu notification error: Feishu rejected the message` |

GPU 的 `/opt/deploy/minio` Compose 配置和数据目录仍存在，但检查时没有 MinIO 容器、systemd 服务或 TCP 9000 监听。Docker 中没有可运行的 MinIO 容器。Tester 的 Social 源码测试依赖此服务，本地源码启动器在测试开始前要求 MinIO 已经可访问。

## 故障链路

```plantuml
@startuml
participant "tester-control 内部调度器" as Schedule
participant "全量测试 runner" as Runner
participant "本地源码服务预检" as Preflight
participant "MinIO" as MinIO
participant "飞书通知脚本" as Feishu
database "报告目录" as Report

Schedule -> Runner : 03:00 创建并执行每日批次
Runner -> Preflight : 启动全量依赖
Preflight -> MinIO : 检查 127.0.0.1:9000
MinIO --> Preflight : 未监听
Preflight --> Runner : preflight-services 失败
Runner -> Report : 不发布新报告，保留旧报告
Runner -> Feishu : 发送环境失败通知
Feishu --> Runner : webhook 返回非零业务码
@enduml
```

## 尚未证实的部分

- MinIO 容器何时、因何停止或被移除，现有日志没有提供可验证的事件证据。
- 飞书 webhook 的业务拒绝原因未被当前 notifier 记录。当前日志只保存通用拒绝信息，因此不能断言是签名、webhook 状态、机器人策略还是消息内容导致。
- 没有通过该 webhook 发送测试消息，因为这会在飞书群产生外部消息。需在授权的维护窗口下校验配置和 webhook 响应。

## 当前影响和排查入口

- 12 月 19 日没有新的 E2E 用例执行结果。
- 旧 `latest.json` 和公开报告不会代表本批次。
- 批次原始日志保存在受保护的私有结果目录中，不能对外公开原始配置或日志。
- 通知失败需要独立于测试批次失败进行监控，否则以后仍可能出现“失败但没有提醒”。

## 后续处理

本地源码模式已调整 Social 附件依赖，未来批次改用同批次启动的 Warehouse S3，不再要求 GPU 机器启动 MinIO。Tester 为 Warehouse 创建隔离数据库和短期测试账号，签发限制在 `/services/social/attachments` 的凭证，并把 Social 附件公开访问地址设为本批次 Social API。历史批次的失败事实不变，这项修复需要合并并部署后才会生效。

部署后仍需触发一次全量测试，确认新批次越过 `preflight-services`、实际执行 Social 上传和读取用例，并单独核对报告发布与飞书通知。飞书 webhook 对消息的拒绝问题尚未解决，Warehouse 替换不会修复通知通道。
