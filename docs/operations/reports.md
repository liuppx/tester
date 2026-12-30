# 测试报告与调度

报告流水线将 Playwright 结果按项目归档，生成脱敏 HTML、JUnit 摘要和可选飞书通知。原始日志与 JUnit 保存在私有目录，不对公网提供。

报告是否新鲜、调度是否运行和服务是否健康属于现场状态。核对步骤见[测试环境手册](test-environment.md)，不要依据旧报告时间或文档快照推断当前情况。

## Requirements

Runner 需要 Linux、Node/npm 依赖、Python 3.10+、GNU `timeout`、`flock`、Xvfb、Bubblewrap (`bwrap`) 和 Chromium 系统库。安装制品模式使用受保护的 `TESTER_ENV_FILE`；本地开发可按 README 配置 `.env.local`。GPU 标准制品安全全量通过 `playwright.safe.config.ts` 排除 Knowledge；本地源码模式包含 Knowledge。shell runner 当前单 worker，直接运行 safe config 时默认两 worker；具体入口和环境模式须随报告记录。

All browser execution goes through `scripts/browser-runtime.sh`, including the
standard `test.sh --suite integration|e2e|all` entrypoints. On Linux it creates a
Bubblewrap mount namespace with an empty, read-only `/sys`, a minimal `/dev`
without NVIDIA/DRM nodes, and an empty `/run/udev`. Masking only
`/sys/bus/pci/devices` and `/sys/class/drm` is insufficient: libudev can still
read `/sys/devices/.../uevent` and block in a host driver. Network access and
repository paths remain available for real product and wallet-extension tests.
These mounts affect only the runner and its children, not the host.

Software-rendering flags and environment settings are supplemental. They do
not guarantee the absence of a Chromium GPU subprocess; the namespace prevents
that subprocess from enumerating host GPUs. The Wallet persistent-context
helper uses the same policy. Missing Bubblewrap/display dependencies or a
failed isolation check stop execution without falling back to host devices.
Listing tests does not launch browsers or require the namespace.

To check browser execution without product services or notifications:

```bash
python3 -m unittest scripts.test_browser_runtime -v
bash scripts/browser-runtime.sh node node_modules/@playwright/test/cli.js test \
  --config=scripts/browser-isolation.config.ts
```

The second check renders and clicks a page, then loads a synthetic MV3 extension
using the real Wallet launch helper. Existing D-state processes are not cleared
by this change; the runner's existing stuck-process preflight still applies.

全量 runner 检查可用内存、磁盘空间和 D-state Chromium 进程。非阻塞 run lock 防止并发，单次执行上限 2.5 小时。preflight 因资源或残留进程跳过时应记录为 skipped，不能当成测试通过。

## Configuration

| Variable                    | Default                               | Purpose                                          |
| --------------------------- | ------------------------------------- | ------------------------------------------------ |
| `TESTER_NODE_BIN`           | `node` on `PATH`                      | Node.js executable                               |
| `TESTER_CHAT_NODE_BIN`      | `/usr/local/bin/node`                 | Node.js 22 executable used by the local-source Chat service |
| `TESTER_REPORT_DIR`         | `/data/test-results`                  | Public report directory                          |
| `TESTER_PRIVATE_REPORT_DIR` | `/data/test-results-private`          | Private reports, databases and runtime state     |
| `TESTER_LOCK_FILE`          | `/run/lock/yeying-tester-full.lock`   | Run lock; parent must exist and be writable      |
| `TESTER_STUCK_CHROME_LIMIT` | `0`                                   | Maximum existing D-state Chromium processes      |
| `TESTER_FEISHU_CONFIG`      | `feishu.env` in the private directory | Optional private notification settings           |
| `TESTER_FEISHU_WEBHOOK_URL` | unset                                 | Intended report group's robot webhook            |
| `TESTER_FEISHU_SECRET`      | unset                                 | Optional robot signing secret                    |
| `TESTER_REPORT_URL`         | unset                                 | Public HTTPS report directory, including subpath |
| `TESTER_REPORT_ACCESS_KEY_FILE` | `/data/test-results-private/control/admin-password` | Optional report/control access secret to redact from exports |

`TESTER_CHAT_NODE_BIN` belongs in `runtime.json`. Existing installations may
preserve a runtime file created before this setting was introduced. The upgrade
configuration-copy step fills a missing value with `/usr/local/bin/node` and
preserves an explicitly configured path. Verify that this executable is the
intended compatible Node.js version on the deployment host. The main Tester
runner continues to use `TESTER_NODE_BIN`.

Notification settings can be environment variables or entries in the private
file. Environment variables take precedence. Start with the example:

```bash
sudo install -d -m 700 /opt/deploy/tester
sudo install -m 600 scripts/feishu.env.example /opt/deploy/tester/feishu.env
```

Fill in the real webhook and report URL in that private file. Never commit
credentials or the filled file. An unset webhook disables notification.
Notification failure preserves the report and the test runner's exit code.

已发布的全量和单项目批次在飞书卡片中附有独立分享链接。链接有效期为 30 天，访问范围仅限签发时的单个运行报告。首次打开时，浏览器从 URL fragment 读取 token 并调用同源换取接口，随后使用路径受限的 HttpOnly Cookie 读取报告文件和附件。token 不进入初始 HTTP 请求、Nginx 请求日志或数据库明文。控制服务启动时会自动执行 `0005_report_shares.sql` migration。分享入口依赖 Web 制品中的 `report-share.html` 和 Nginx 片段中的 `/report/share`、`/report/shared/` 路由，两者都要随 service 和 web 制品升级。

### 飞书报告里的版本信息

控制台使用安装包执行批次时，会从 `release.json` 读取 Tester 版本和源码提交。启用社区分支监测时，控制台在执行批次前查询一次 Tester 社区 `main`，再将快照保存在各次运行的私有 `batch.json` 中。网络不可用或查询超过 5 秒时标记为“未获取”，测试和通知继续执行。

报告显示触发方式、Tester 版本、运行提交和社区提交的短标识。两者不同时请核对打包、升级记录和用例变更。不同提交也可能包含相同的代码，不能仅凭标识差异判定产品回归。源码模式下，报告从本次 `source_commits` 读取产品及依赖的实测提交。启动失败时只显示已确定的版本，历史批次不补填当前版本。

## Daily schedule

The packaged Tester control service owns the daily schedule. The runtime template
enables it by default. Set `TESTER_DAILY_RUN_ENABLED` to `true`, choose `TESTER_DAILY_RUN_TIME` and
`TESTER_DAILY_RUN_TIMEZONE` in the protected runtime configuration, then restart
Tester through `scripts/starter.sh`. The standard schedule is **01:00** in
**Asia/Shanghai**. The schedule enqueues the full run through Tester’s shared
queue and lock, so manual, project-triggered and daily runs cannot overlap.
Remove any old `/etc/cron.d/yeying-tester-full` entry after enabling this
schedule. In source mode, the full runner still checks out the requested Tester
main commit into its managed worktree. In artifact mode, it runs the published
Tester package directly. See [wallet access control](../identity/wallet-access.md) for the source
worktree and protected manual controls.

批次触发行为和计划补偿语义见[批次设计](../business/batches.md)。不要同时保留旧 cron。

Manual source-mode run with the latest Tester main:

```bash
bash scripts/test-tester-main.sh
```

退出码 `0` 可能表示套件通过或 preflight skip；必须检查 `last-attempt.txt` 和报告/JUnit。退出码 `1` 可表示报告已发布但用例失败。超时、陈旧/无效结果和零执行用例不会覆盖上次报告。检查报告时间戳，避免把历史结果误读为当前结果。

## Published files and links

Store published report pages under `TESTER_REPORT_DIR`. The Tester control service
indexes each published `summary.json` in its PostgreSQL `tester_reports` catalog and
serves report pages and downloads through wallet-authenticated `/api/reports`
endpoints. Nginx serves the report-center page at `/report/` and rewrites nested
`/report/<path>` requests to the authenticated file API. Do not expose the
repository `reports/` directory, JUnit XML or the private directory directly.

```text
index.html                 Latest overview grouped by product
full.html                  Latest redacted Playwright report with Chinese test titles
full.en.html               Same run with English test titles
latest.json                Start/end times, counts and archived report paths
last-attempt.txt           Most recent attempt status
runs/<run>/index.html      Archived overview
runs/<run>/full.html       Archived report with Chinese test titles
runs/<run>/full.en.html    Archived report with English test titles
runs/<run>/logs/<project>.log      Sanitized, project-only case log
runs/<run>/logs/<project>.en.log   Same cases with English field labels
runs/<run>/errors/<project>.csv   Failed cases only; absent when none failed
runs/<run>/summary.json    Archived summary
runs/<run>/screenshots.json    Screenshot counts at publication (new runs only)
```

The overview offers project-specific LOG downloads and a failed-case CSV when
applicable. Its log-language selector changes the LOG download links between
Chinese and English labels. Test names in these LOG files come from the JUnit
result of the run and are not translated. The two Playwright detail pages use
the same test results, IDs, durations, errors, and attachments; only test titles,
group paths, and report controls change language. Switching detail pages keeps
the current URL query and fragment. Single-project reports use the same layout
under `projects/<project>/runs/<run>/`.

Serve these downloads behind the same report access rule as their overview.
Older archived runs that predate this feature retain their original files and
may not have an English page or per-project downloads.

## 失败排查

批次概览按项目、失败现象和首个测试代码位置聚合 JUnit 的 `failure` 和 `error`。先查影响用例最多的共同位置，再打开 Playwright 详情核对截图、错误与产品版本。连接拒绝或磁盘不足优先检查依赖，定位器超时先对照实际页面，业务断言不符需要核实产品行为和预期。证据不足时保留待归因。分组仅提示排查方向，所有失败仍计入质量门禁。

## 截图和错误上下文

全量、增量、手动触发均由同一发布脚本处理。报告中心和最新详情页按批次访问附件，中文和英文报告共用附件。不要将运行时的 `reports/data` 直接映射到 Nginx，该目录会被下一轮覆盖。

### 在报告中查看截图

从报告中心点击批次旁的「截图」可直接展开有截图或采集失败的用例。点击用例右侧的截图按钮，按步骤和执行次数查看图片。左右方向键翻页，Esc 关闭。通过飞书打开 Playwright 详情后，也可以从「项目目录」进入「返回项目总览」查看同一批次的截图。打开报告时不会预先下载全部图片。

第一阶段在四个项目中采集关键步骤。用例通过后也能查看这些图片。未接入步骤图的普通用例仍可查看失败截图。用于制作操作手册的 `manual/` 图片独立保存，不自动发布。

| 项目 | 可查看的操作 | 核验重点 |
| --- | --- | --- |
| Wallet | 锁屏、密码纠正、扩展恢复、通行密钥表单 | 账户地址被遮挡。邮箱验证码流程只保留步骤名称与断言结果。 |
| Warehouse | 上传、断网重试、双标签页覆盖、预览、排序、删除 | 对照重试前后任务数，文件是否真正写入由 WebDAV 读回验证。 |
| Router | 工作台导航、语言切换、模型目录、服务购买 | 区分模型卡片的可用状态和空目录，页面加载失败不能当成空目录。 |
| Project | 仪表盘分组、导航、创建项目和新增任务 | 检查点击统计卡片后，收起的分组是否展开，目标任务是否进入视口。 |

| 页面状态 | 含义和处理方式 |
| --- | --- |
| 可分享 | 本批次发布时已有脱敏副本。可用当前批次的分享链接查看。 |
| 受限 | 发布时仅保留私有原图。管理员从登录后的报告中心查看，分享链接不提供私有原图。 |
| 未采集 | 没有匹配到图片。可能是用例未接入、步骤未执行或采集被禁用。 |
| 采集失败 | 已执行采集，但定位器、遮挡或截图操作失败。检查对应步骤，不据此改判业务结果。 |
| 历史报告 | 没有截图统计索引。可打开原详细报告查找附件，已有批次不自动回填。 |

`GET /api/reports` 的可选字段 `screenshots` 来自批次中的 `screenshots.json`。其中 `total` 和 `shared` 统计截图记录和可分享记录，`cases` 统计至少有一张图的用例，`missed` 统计步骤采集失败次数。首次执行和重试分别保留，同一次执行重复引用的自动失败截图只计一次，多个步骤即使画面相同也各自保留。统计反映发布时的状态，后续单独补图不重写历史统计。

### 在报告中心查看失败录像

使用管理员钱包登录报告中心，在批次操作区点击「录像」。左侧按用例和执行次数切换，播放器支持拖动时间轴、倍速、全屏和回看最后两秒。录像末尾对应捕获到断言异常的时间，故障可能更早发生。确认写入、支付或消息投递等结果时还需核对业务断言和后台日志。

只有本地源码模式的标准批次会启动录屏，包含定时全量、项目变更和手动触发。下表列出当前允许录制的操作区间，登录、钱包密码和邮箱验证码流程不在其中。飞书分享链接只提供原有的脱敏报告和允许分享的图片。普通成员与分析令牌均无权读取录像。

| 用例 | 录制区间 |
|---|---|
| Wallet WL-UI-152 | 从空列表点击添加到显示空白表单，在填写名称前结束 |
| Warehouse WH-UI-035 | 临时账号登录后，上传、模拟首个请求断网、重试并通过 WebDAV 读回 |
| Router RT-UI-019 | 在模型目录点击刷新并核对实际返回和列表状态 |
| Project PJ-031 | 临时账号登录后，切换日历与仪表盘并检查高亮 |

#### 采集和保留策略

- `shared/failure-videos.json` 限定项目、文件和用例。扩展范围时，先检查整个视口和可能出现的弹窗，再在用例中用 `recordInteraction` 包住低敏操作。截图遮挡不会应用到视频帧。禁止在登录、令牌、密钥、密码、验证码和真实用户数据页面录制。
- 使用 Playwright 的单页录像和打包的 FFmpeg，输出 960 × 540 WebM。其他标签页和扩展新弹窗不在画面内。跨来源导航、录像超出 45 秒、浏览器提前退出或无法编码时可能没有片段。没有录像不代表通过。普通 Trace 仍按各用例的重试策略执行。
- 成功操作结束立即删除临时文件。只有区间内抛错、结果记录为失败或超时、且预期为通过时才归档。首次失败后重试成功，仍可查看首次失败片段。未开始录制、区间外失败、中断、敏感步骤和历史批次没有录像。
- 临时文件在私有批次目录的 `.video-staging/`，归档在同批次的 `videos/`。每段最多 16 MiB，所有全量和项目批次合计最多 512 MiB，优先保留新片段。超过 7 天立即停止提供读取，下一次执行时清理磁盘。异常退出留下的临时文件在下一批取得执行锁后清理。
- 默认开启。要关闭新录像，在 `runtime.json` 中设置 `"TESTER_FAILURE_VIDEO_ENABLED": "false"` 并按标准流程重启 Tester。关闭后仍清理过期文件。Tester Web 和 Service 两个制品均需升级。私有目录和公开目录必须分开，互不嵌套。无需映射新的 Nginx 静态目录。

### 报告附件的存储与访问

| 文件 | 存储与访问 |
| --- | --- |
| 采集到的 PNG、JPEG、WebP 截图 | 自动归档到 `TESTER_PRIVATE_REPORT_DIR/<批次>/data/`，单项目在批次前增加 `projects/<项目>/`。文件权限为 0600。钱包管理员通过登录后的报告查看。 |
| 自动分享的截图 | 去掉图片元数据后存放在 `TESTER_REPORT_DIR/runs/<批次>/data/`。单项目在 `runs/` 前增加 `projects/<项目>/`。授权成员和持有该批次分享权限的人均可查看。 |
| 错误上下文 | 仅保留 Test info 和 Error details，按报告规则脱敏。省略源码和页面快照。 |
| Trace、视频及其他未允许的外部附件 | 分享页面提示附件受限。不要把原文件复制进已发布目录。 |

发布前校验原始文件的 SHA-1、类型、大小、图片尺寸和可解码性。单张截图上限为 24 MiB 和 3200 万像素。附件丢失、损坏或路径异常会阻止新报告替换上一份概览。对受限或不可用的截图，详情页显示说明。管理员也应从登录后的报告中心查看原图，分享入口始终使用同一批次的受限权限。

### 自动分享规则

新批次使用统一的 Playwright 截图样式。普通失败截图和通过专用函数生成的遮挡截图会自动发布到该批次的报告，打开飞书原链接即可查看。浏览器截图时隐藏已知敏感控件，服务端重新编码去除元数据。系统不会识别图片中任意位置的文字，测试用例作者需按[截图编写规范](../test-cases/README.md#截图与敏感场景)标注特殊场景。

关键步骤图还需匹配 `STEP_SPECS` 中的项目和用例文件，且该次执行的明细里有与附件标签一致的 `step-screenshot` 标记。仅有附件名称或汇总记录时保持私有。发布脚本使用脱敏报告中的文件路径和完整用例标题与 JUnit 对应，无法唯一匹配时不挂接图片。

以下图片只存入私有目录。旧报告不会被批量补发。

- 缺少 `masked-v1` 采集标记或无法确认测试来源的截图。
- 标注 `@private-screenshot` 的用例、已知敏感流程、普通文件附件及非标准截图。
- 使用自定义遮挡时的额外自动截图。同一图片在一个批次内被多个用例或重试引用时，任一引用受限都会使该图保持私有。

### 历史批次补图

仅在原图仍留存且已确认处理后的内容可以分享时使用。保留命令行工具处理旧报告，日常发布无需执行命令。

在 Tester 部署目录中执行。命令读取 `TESTER_PRIVATE_REPORT_DIR` 和 `TESTER_REPORT_DIR`，默认分别为 `/data/test-results-private` 和 `/data/test-results`。替换示例中的批次、文件名和已遮挡的图片路径。

```bash
python3 scripts/report_attachments.py --project wallet \
  --run "$RUN_ID" --reviewed-image "$IMAGE_NAME" --masked "$MASKED_IMAGE"
```

全量报告省略 `--project wallet`。确认原图可以直接分享时省略 `--masked`。命令只更新指定批次的这一张图。URL 中的文件名沿用 Playwright 原始附件标识，审核后的副本重新编码，内容哈希可能不同。刷新原分享页面即可查看，不需要重跑或重新发卡。只在对应的私有和已发布批次目录同步清理过期证据。

服务包内置图片处理依赖。源码环境先运行 `python3 -m pip install -r scripts/report-requirements.txt`。

Skipped cases remain skips. Their displayed reason categories are review hints,
not proof that the environment or product is correct; unknown reasons stay visible.

A completed run's Feishu card shows its start and finish time in Beijing time,
with one row per product and linked pass/fail/skip counts. Links open that run's
archived `full.html` using Playwright `p:<project>` and `s:<status>` filters.
They keep pointing to the same run after a later report is published.
Summary and JUnit counts must agree before a card is generated.

## Validate the report pipeline

These checks use synthetic fixtures without product tests or group messages:

```bash
python3 -m unittest discover -s scripts/tests -v
bash -n scripts/run-full-on-test-machine.sh
npm --prefix web run build
bash scripts/browser-runtime.sh node --import tsx --test scripts/tests/report-center.test.ts
```
