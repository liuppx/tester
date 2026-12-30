# 本地源码测试模式

本模式默认以社区产品仓库 `upstream/main` 的精确 commit 为被测服务。若 checkout 没有 `upstream` remote，则回退到 `origin/main`。通过 `TESTER_SOURCE_REMOTE_<REPOSITORY>` 可为单个源码仓库选择已配置的 remote，通过 `TESTER_SOURCE_REMOTE` 可为整批选择 remote。它们适用于验证 contributor fork 上尚未合并的候选提交。默认优先级为仓库专属设置、批次设置、已有 remote 自动选择。启动器在 GPU 测试机上创建受管理的 detached worktree、启动产品服务、运行 Playwright，然后回收本轮启动的进程。它用于验证产品源码之间的真实集成；Tester 本身仍由已部署制品提供。

Project 任务需要核对已合并的 PR 头提交时，可在手动单产品批次使用 [`--project-review`](../integrations/project-evidence.md#按已合并的-pr-头提交运行)。该模式只接受经过核对的社区仓库与合并历史，依赖继续使用社区 `main`，不支持下面的个人仓库覆盖。

例如只用 fork 的 Chat 与 Social `main`，其他仓库仍用社区 `main`：

```text
TESTER_SOURCE_REMOTE_CHAT=origin
TESTER_SOURCE_REMOTE_SOCIAL=origin
```

本模式与制品模式的结果必须分别标记。制品模式连接既有服务，不会自动启动产品；本地源码模式启动依赖闭包，但需要共享 middleware 和产品运行配置预先就绪。

## 生命周期

```plantuml
@startuml
title 本地源码 E2E 生命周期
actor "Tester runner" as T
folder "/root/code 产品 checkout" as C
folder "detached worktree @ community main SHA" as W
database "共享 middleware" as M
component "Node API / Web" as N
component "Router API / Web" as R
component "其他被选产品服务" as P
component "Playwright" as E
T -> C : fetch main 并解析 SHA
C --> W : 创建/复用受管理 worktree
T -> M : 只检查已配置服务；不启动、不重置
T -> W : 生成私有运行配置并构建
W --> N
W --> R
W --> P
T -> E : 注入隔离 URL 与 commit manifest
E --> N
E --> R
E --> P
T -> P : stop 本轮启动进程
T -> M : 删除 Router 临时 DB / 恢复本地回调配置
@enduml
```

运行器会先 fetch 每个依赖仓库，再只在私有运行目录创建 detached worktree；不会切换或清理 `/root/code` 原工作树。启动期间的运行端口、环境覆盖、日志和 source commit manifest 保存在 `TESTER_LOCAL_RUNTIME_DIR`。测试结束后自动停止本轮产品服务。

Router 使用命名形如 `tester_router_e2e_<随机后缀>` 的独立 PostgreSQL 数据库，Warehouse 使用 `tester_warehouse_e2e_<随机后缀>`，退出时删除，不连接产品业务库。每个需要 Node API 的源码运行批次也创建独立 Node 数据库和临时 vault，Node API 自动执行迁移。Router 运行会在该 Node 数据库中创建最小 identity client fixture，并把 callback 指向本轮隔离 Router API。结束时停止服务、删除 fixture 和临时数据库，不写入共享 Node 测试库。Warehouse 在 worktree 的 `data/<批次数据库名>` 存放文件。启动器在私有 `config.yaml` 中为每个临时数据库生成独立的 `s3.credential_master_key`，存在 `integrations` 段时另行生成 `exchange_master_key`。复用工作树时重新生成，两者均不回写原始配置。运行 Warehouse 套件的主机需提供支持 bcrypt 的 `htpasswd`。启动器在私有后端配置中授权本轮随机地址，并在迁移后创建对应的口令账号。普通用户和分享接收方用独立钱包登录。若进程被 `SIGKILL` 或主机掉电打断，自动清理可能来不及完成；先检查私有运行状态文件，再用 `local-source-services.py stop` 清理。

Router 源码测试为每批启动一个绑定回环随机端口的临时 Redis 容器。跨实例用例的主实例和对等实例共用同一 PostgreSQL 临时库和 Redis 逻辑库 0。对等实例通过 `ROUTER_PEER_BASE_URL` 访问，使用 `api` 模式并启用渠道元数据内存缓存，缓存仍以共享数据库和 Redis 为依据。启动配置不包含已移除的 `node.type` 主从角色。入口通用限流实例使用独立 PostgreSQL 测试库和 Redis 逻辑库 1。模型 API 准入与输出速度实例使用主实例的临时 PostgreSQL 库和 Redis 逻辑库 2，两个 API 进程均配置用户 RPM、并发、估算输出 TPS 及 Token 默认上限。启动失败或批次结束时，启动器回收这个容器。默认测试镜像为 `redis:7.2.6-alpine`，可用 `TESTER_ROUTER_REDIS_IMAGE` 指定本机可用的兼容镜像。

主 Router E2E 实例仅绑定回环地址，其通用 API 请求额度设为每 180 秒 10,000 次，关键接口额度设为每 2 秒 10,000 次，避免整轮 Playwright 页面与真实钱包身份流程的请求突发互相干扰。RT-API-015 使用独立限制实例验证每 30 秒 20 次的阈值。RT-API-083 在共享 Redis 逻辑库 2 的两台准入实例上验证每 2 秒合计 20 次的限制和窗口恢复。该覆盖只写入本批次私有源码配置，不更改产品默认值或部署配置。Router 必须支持 `rate_limit.critical_rate_limit` 和 `rate_limit.critical_rate_limit_duration_seconds` 两个字段。

Codex CLI 用例为每次会话创建独立的 `HOME` 和 `CODEX_HOME`。在 Linux 和 macOS 上，每次 CLI 调用还使用独立进程组。命令完成、失败或超时后，夹具先终止本次调用遗留的子进程，再回收临时目录，避免插件后台下载与目录删除并发。目录删除使用有界重试，清理失败仍应使测试失败。

单独运行 Node 时，启动器会在本地 PostgreSQL 中创建 `tester_node_e2e_<随机后缀>` 数据库，由 Node 启动时执行迁移。每批生成一份临时加密 vault 和管理员钱包，供测试创建、审批和下线独立应用。断连用例只拒绝该临时库的连接，在同一实例中检查存活、就绪和恢复。批次退出会删除临时库和凭证。包含 Node API 的全量及跨项目批次也使用临时数据库。Router 用例在该库登记本轮回调。

Node API 与 Web 分别使用不同的回环端口。Node Web 和 WebAuthn 配置使用同一个 `localhost` 源。若历史配置将两者设为同一地址，启动器会保留 Node API 端口，并按开发默认端口和 offset 计算 Node Web 端口。Router 测试使用运行器生成的本地 API 地址。

Book 源码批次会为 `reader/` 安装依赖，并校验 VitePress 生成的首页和接口规范页面。Marketplace 的文件校验直接读取源码。需要从测试机核验已发布目录时，在私有环境中配置 `MARKETPLACE_BASE_URL`，可以使用固定 commit 的官方 GitHub Raw 地址。

### Warehouse Web 与钱包审批

Wallet 和 Warehouse 用例从本轮 Warehouse 源码构建 Web。启动器执行 `npm run build`，检查 `dist/index.html`，再用 `npm run preview` 在指定回环端口提供静态页面。Vite Preview 沿用本轮的 `/api` 和 `/dav` 同源代理。端口被占用时启动失败，避免浏览器访问其他批次。这样可以防止开发服务器在钱包等待用户批准 `eth_requestAccounts` 时因依赖优化刷新页面。

Node Web 和 Warehouse Web 在各自的工作树中缓存成功构建。源码提交、依赖锁文件、Vite 配置、构建环境或批次端口配置变化时重新构建。构建失败或缺少入口文件时停止启动，检查私有日志目录中的 `node-web-build.log` 或 `warehouse-web-build.log`。若静态资源缺失，可在该工作树停止使用后移除 `web/.tester-build`，下一批将重新构建。

## 前置条件

### npm 与 GitHub 依赖下载

普通 npm 包使用 `https://registry.npmmirror.com`。某些源码依赖直接引用 GitHub Release tarball，npm registry 镜像不会覆盖这类 URL。启动器为 npm 安装自动读取 `TESTER_NPM_PROXY`，没有显式值时复用当前用户的 Git 全局 `https.proxy` 或 `http.proxy`，并以 `HTTPS_PROXY`、`HTTP_PROXY` 和 `ALL_PROXY` 传给 npm。这样 SSH 的 `ProxyCommand` 本身不会被误认为 npm 代理，但同一代理配置可以被安全复用。

可以在受保护的 Tester 环境配置中显式指定：

```text
TESTER_NPM_PROXY=socks5h://localhost:1080
```

启动器默认对每次 npm 下载启用重试，并在完整安装失败后最多重新执行 3 次。每次尝试和最终错误保存在本批次私有目录的 `npm-*.log` 中。若代理不可用，应修复网络或代理配置，不能把直接 GitHub 依赖改成未经验证的固定 fixture。

- `/root/code` 下的产品仓库是可 fetch 的 Git checkout。默认需要社区 `main` remote 可访问（优先 `upstream`，没有时使用 `origin`）。为单个仓库设置 `TESTER_SOURCE_REMOTE_<REPOSITORY>` 时，指定的 remote 需要在该仓库中存在且可访问；批次设置 `TESTER_SOURCE_REMOTE` 时，remote 需要在所有依赖仓库中存在且可访问。
- PostgreSQL、Redis、MySQL、Mailpit 等项目依赖 middleware 已按依赖图启动，账号、数据库和 migration 完成。
- `/opt/deploy/tester/.env.local` 等私有配置有效且权限受限。
- Node `run/secrets.enc.json` 与解密口令、Router 配置已准备好。Node identity client 由源码启动器写入每批隔离数据库，不依赖预先创建的共享 Node 测试库。
- 被测浏览器依赖已装好，Node/npm、Go、Python/uv、Maven 和系统浏览器隔离依赖可用。
- 用 `local_test_readiness.py` 检查选定项目。一个项目预检通过不代表所有项目的依赖都齐备。

Orchestrator 源码批次会从本轮 Node API 下载公开的 issuer metadata 和 JWKS，在批次私有目录生成信任包。启动器要求 Rust stable、Cargo 和 C 编译工具链，在 `backend/` 执行 `cargo build --locked --bin orchestrator --target-dir target`。定时任务可从 PATH 或 Cargo 默认安装目录找到 cargo。使用 Tester 现有的本机 PostgreSQL 中间件创建批次专用库和独立登录角色，通过进程环境注入 `HUB_DATABASE_URL`。同一个原生二进制依次执行 `migrate` 和 `serve`。启动后检查 `/api/v1/public/ready` 返回数据库存储和迁移版本。排查失败时依次查看私有日志目录下的 `orchestrator-build.log`、`orchestrator-migrate.log` 和 `orchestrator-api.log`。启动异常或批次正常结束时清理测试库及角色。登录用例使用真实钱包扩展，通过 Mailpit 接收本轮 Node 发送的验证码，并由 Orchestrator 校验钱包出示的身份凭证。Social 使用环境中已配置的数据库，启动前须确认库用途、账号和迁移状态。

Chat 源码批次在隔离的 Node 数据库登记随机应用 UID 和本轮回调地址。启动器为该应用在本轮 Node 签发配置中加入 Router 的调用权限和 Warehouse 的读写权限，并让两个后端信任本轮签发者。Warehouse 同时接受本轮 Chat 的浏览器来源。钱包登录用例验证真实授权码兑换和工作区初始化。调用实际模型的用例仍需要可用的模型、路由和账号额度。

Chat 的本地源码模式由 Next.js 开发服务器提供 API。全量测试记录显示，当 Next.js 16 服务使用 Node.js 24 时，访问请求方法会触发 `Request` 私有状态异常并返回 500。`TESTER_CHAT_NODE_BIN` 指定 Chat 服务单独使用的 Node.js 执行文件，默认使用 Tester GPU 环境中已验证的 Node.js 22 路径 `/usr/local/bin/node`。Playwright runner 和其他服务继续使用 `TESTER_NODE_BIN`。

Marketplace 源码批次运行该版本的 `npm run build`，在回环端口提供生成的技能及工具目录，并校验 HTTP 返回与构建产物一致。部署模式使用 `MARKETPLACE_BASE_URL` 验证发布后的静态目录。

Social 源码批次用本轮 Web 地址设置身份服务的 `web3.auth.expectedDomain`，并将同一个域名交给 SIWE 用例签名。RTC 用例使用启动器分配的 RTC 地址。附件上传和读取使用同一批次启动的 Warehouse S3 服务，不依赖 MinIO。Tester 为 Warehouse 创建隔离数据库和短期测试账号，再通过 Warehouse 认证接口签发仅能访问 `/services/social/attachments` 的 S3 凭证。启动 Social 时将本地 S3 地址和凭证通过 `SOCIAL_WAREHOUSE_*` 环境变量注入，并通过 `SOCIAL_PUBLIC_API_URL` 将附件公开 URL 指向该批次 Social API 的 `/media/content` 路由。批次清理时会停止产品服务并销毁 Warehouse 数据库。

Project 源码批次使用 Deployer 的本地 `mysql` 容器。启动器创建 `tester_project_e2e_<随机后缀>` 数据库、仅能访问该数据库的 MySQL 账号，以及独立的 Redis 和缓存前缀。Project 通过标准启动脚本执行 Laravel migration。启动完成后加载测试所需的应用默认配置，调用注册接口创建普通测试成员，再通过 `./cmd ensure-admin --userid=成员ID` 指定该成员。用例登录后验证默认用户模式，并按需切换当前会话到管理员模式，测试退出后销毁批次数据库和 MySQL 账号。

Project 的 Composer 依赖必须按 detached worktree 自己的 `composer.lock` 安装到该 worktree 的 `vendor/`。不能把 `/root/code/project/vendor` 链接到批次 worktree，因为 Composer 生成的 autoload 路径会绑定生成它的旧源码 checkout。否则社区 main 新增的控制器可能无法自动加载，Laravel 会在 migration 前报 `Invalid route action`，整个批次会以环境启动失败结束。依赖安装日志保存在私有运行目录 `logs/composer-project.log`，相同 lock 文件在对应 worktree 中只需安装一次。安装默认最多重试 3 次，每次最多 600 秒，可用 `TESTER_COMPOSER_INSTALL_ATTEMPTS` 和 `TESTER_COMPOSER_INSTALL_TIMEOUT` 调整。

Project 的 Vite 构建生成 `public/manifest.json`，供 Laravel 加载界面资源。

### Project 的 Warehouse S3 与在线编辑

每个 Project 源码批次都使用配套 Warehouse。启动器通过本轮 Warehouse 的临时账号签发目录凭据，向 Project 后端注入 `FILE_STORAGE_DISK=s3`、`S3_BUCKET=services`、随机的 `S3_PREFIX=project/e2e-<随机后缀>` 和路径式 S3 地址。启动后用 Project 的 `PersistentStorage` 写入一个随机探测对象，核对大小、正文、目录和删除结果。任一环节失败即中止批次，SDK 原始错误不进入报告。共享 Warehouse 配置和旧对象保持不变。

默认跳过四项在线文档用例。若要启用，请先按[Project 在线文档](../integrations/project-dependency-map.md#project-在线文档)准备独立的 ONLYOFFICE Docs，再在启动批次前设置 `PROJECT_ONLYOFFICE_E2E=1`。该服务由部署方维护，测试结束时不会随临时产品进程停止。

### Project 的真实 AI 项目生成

新建项目向导以用户填写的目标调用真实模型生成项目配置。源码批次为此启动 `dootask/ai:0.5.4` 和 `redis:7.2.6-alpine` 两个临时容器。两者使用独立 Docker 网络，Redis 不发布主机端口，AI 服务只发布随机回环端口。测试机需要预先拉取这两个镜像，批次启动过程中不会隐式下载镜像。

启动器先检查 AI 服务 `/health` 确认 Redis 已连接，再将本轮安装信息写入受管理 Project worktree。共享 checkout 和既有应用安装信息保持不变。该夹具关闭与项目生成无关的知识库索引，不声明覆盖 RAG 场景。

模型配置复用私有 `.env.local` 中已有的 `ROUTER_PERSONAL_UPSTREAM_BASE_URL`、`ROUTER_PERSONAL_UPSTREAM_KEY` 和 `ROUTER_PERSONAL_UPSTREAM_MODEL`，三项必须完整。启动器使用本轮管理员测试成员登录、进入管理员模式，再通过 Project 设置 API 保存配置，随后退出会话。密钥仅写入本轮可销毁数据库，不进入公开报告或源码。同步生成由 Project 后端直接请求已配置的真实模型提供商。

Project 会在 API 基址后追加 `/chat/completions`。如果共用配置只填写服务根地址，Tester 在写入临时 Project 配置时补上 `/v1`。已有的 `/v1` 或其他供应商路径会保留，Router 和 Chat 继续读取原配置。遇到 `PJ-050` 的 `invalid_response` 时，先核对请求路径、HTTP 状态和返回类型，再检查模型生成内容。该错误可能发生在读取响应阶段，此时尚未开始校验项目配置。

```plantuml
@startuml
title Project 新建项目向导的真实依赖
participant "源码启动器" as Runner
component "本轮 AI Assistant" as AI
database "本轮 AI Redis" as Redis
component "本轮 Project API" as Project
database "本轮 Project MySQL" as DB
participant "真实模型提供商" as Provider
actor "Playwright 浏览器" as Browser
Runner -> AI : 启动真实容器
AI -> Redis : 连接
Runner -> AI : GET /health
AI --> Runner : healthy / redis connected
Runner -> Project : 登录、切换管理员模式、保存模型配置
Project -> DB : 保存本轮私有设置
Browser -> Project : 填写目标并提交创建项目
Project -> Provider : POST <API base>/chat/completions
Provider --> Project : 生成配置
Project -> DB : 创建项目
Project --> Browser : 返回项目并跳转面板
Runner -> AI : 批次退出后删除容器
Runner -> Redis : 删除容器和独立网络
Runner -> DB : 删除数据库和账号
@enduml
```

镜像缺失、模型配置不完整或真实生成失败都会保留为失败。用例不会用固定生成结果、拦截创建请求或跳过测试掩盖问题。私有启动日志为 `logs/project-ai.log`。正常退出和启动异常都会按逆序清理本轮安装信息、两个容器和独立网络。

Social 和 Project 的通行证用例在本轮 Node 数据库登记各自的应用及回调地址，由本轮 Node API 创建授权请求，浏览器访问本轮 Node Web 完成通行证页面交互。

## 操作步骤

在 Tester checkout 中先检查依赖：

```bash
cd /root/code/tester
export TESTER_PRODUCT_SOURCE_ROOT=/root/code
export TESTER_ENV_FILE=/opt/deploy/tester/.env.local

python3 scripts/local_test_readiness.py router \
  --source-root "$TESTER_PRODUCT_SOURCE_ROOT" \
  --env-file "$TESTER_ENV_FILE" \
  --require-services
```

运行单项目源码 E2E：

```bash
export TESTER_LOCAL_SOURCE_MODE=1
scripts/test-tester-main.sh --project router
```

运行本地源码模式安全全量（包含 Knowledge）：

```bash
export TESTER_LOCAL_SOURCE_MODE=1
scripts/test-tester-main.sh
```

Tester 控制服务的手动单项目/全量入口使用相同运行配置时也会调用本地源码启动器。输出的 source manifest 应随报告保留，以便知道实际测试了哪些 commit。若服务因配置、数据库或 middleware 未就绪而无法启动，应记为 blocked/preflight failure，不能记成产品用例失败或通过。

## 显式启停与恢复

需要单独观察启动过程时，可直接启动和停止一个项目：

```bash
python3 scripts/local-source-services.py start router \
  --source-root /root/code \
  --runtime /data/test-results-private/control/local-source \
  --env-file /opt/deploy/tester/.env.local

python3 scripts/local-source-services.py stop router \
  --source-root /root/code \
  --runtime /data/test-results-private/control/local-source \
  --env-file /opt/deploy/tester/.env.local
```

发生中断时先找到对应 `state.json`，核实其中记录的 PID、worktree、临时 DB 和 Node redirect 更新，再用同一 runtime/state 参数调用 `stop`。确认隔离端口已关闭、Router E2E 数据库已删除、本地 Node callback 已恢复后再重跑。

## Router 回归记录

2026-12-20 在以 Router `c79499eb`、Tester `80bb37f` 为基线、包含尚未发布修复的本地工作树执行限流专项回归。隔离 PostgreSQL、Redis、三台 Router API 与 Vite Web 共同提供真实服务，受控 HTTP 上游提供可重组的 Responses、Chat 和 Messages 流。`rate-limits.spec.ts`、`output-speed.spec.ts`、`responses-transport.spec.ts` 和 `token-ui.spec.ts` 共 24 项全部通过，零跳过，包含真实 Codex CLI 与浏览器配置保存。该结果属于候选代码专项验证，没有执行全部 Router 用例，也不表示 GPU 上已部署的 Tester 制品包含这些改动。

同一天对本次独占 Redis 容器执行中断和恢复，验证两台实例的已有流完整结束、新请求与 readiness 返回 503、Redis 恢复后新请求返回 200。该演练不操作共享或生产 Redis，尚未纳入常规 Playwright 套件。演练前须确认容器、端口及所有依赖进程都属于本次可销毁的环境，结束时恢复容器并清理私有运行目录。

2026-11-25 的历史源码回归使用隔离 Node API/Web、Router API/Web 与 Router E2E 数据库，109 项中 98 通过、0 失败、11 跳过。跳过项与当时测试配置或产品开关有关。不同批次的范围、源码版本和跳过原因分别保留，不能合并为当前全量通过的结论。

## 相关文件

- `local-test-dependencies.json`：项目到仓库和服务的依赖闭包。
- `scripts/local_test_readiness.py`：源码、配置和 middleware 预检。
- `scripts/local-source-services.py`：detached worktree、运行配置、服务启停和清理。
- `scripts/run-full-on-test-machine.sh`：单项目/全量 runner 与结果发布。
- `scripts/test_local_source_mode.py`：依赖闭包、配置隔离和启停规则测试。
- [测试环境核查](test-environment.md)：目标环境的就绪核验；[依赖关系](../integrations/project-dependency-map.md)：逻辑关系图。
