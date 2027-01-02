# YeYing 项目与 E2E 依赖图

这份关系图面向 Agent、Tester 维护者和社区成员，概览每个 Playwright 项目连接的产品服务、本地仓库、共享中间件和外部软件。它描述测试可能需要的运行依赖，不表示 Tester 会自动启动这些服务，也不代表每条用例都需要全部依赖。

在线只读关系图：`/architecture`。它不要求 Tester 控制台登录；页面只展示经过整理的项目名称和依赖说明，不包含主机地址、部署路径、凭据或环境状态。测试用例脑图位于 `/cases`，需要钱包身份登录。

## 关系总览

```mermaid
flowchart LR
  T[Tester Playwright + Chromium]
  subgraph Suites[Tester 项目]
    BOOK[Book]
    MARKET[Marketplace]
    WALLET[Wallet]
    NODE[Node]
    ROUTER[Router]
    WH[Warehouse]
    CHAT[Chat]
    SOCIAL[Social]
    PROJECT[Project]
    HUB[Orchestrator]
    KNOW[Knowledge]
  end
  subgraph Services[产品服务 / 本地仓库]
    EXT[Wallet MV3 扩展]
    NODEAPI[Node API / Identity]
    NODEWEB[Node Web / Identity authorization]
    ROUTERAPI[Router API / Web]
    WHAPI[Warehouse API / WebDAV / S3]
    CHATWEB[Chat Web]
    SOCIALWEB[Social Platform / Web]
    IDENTITY[web3-identity]
    PROJECTWEB[Project API / Web]
    HUBWEB[Orchestrator Backend / Web]
    REPOS[Book / Marketplace 文件仓库]
    KNOWAPI[Knowledge Service]
  end
  subgraph Middleware[共享中间件 / 外部软件]
    PG[(PostgreSQL)]
    REDIS[(Redis)]
    MYSQL[(MySQL)]
    MAIL[Mailpit]
    SEARCH[Manticore]
    OBJECT[对象存储，可选]
    OFFICE[OnlyOffice，可选]
    UML[PlantUML Server，可选]
  end

  T --> BOOK & MARKET & WALLET & NODE & ROUTER & WH & CHAT & SOCIAL & PROJECT & HUB & KNOW
  BOOK & MARKET --> REPOS
  WALLET --> EXT
  WALLET -. dApp 测试 .-> NODEAPI & ROUTERAPI & WHAPI
  NODE --> NODEAPI
  NODE --> NODEWEB
  ROUTER --> ROUTERAPI
  WH --> WHAPI
  CHAT --> CHATWEB
  SOCIAL --> SOCIALWEB
  PROJECT --> PROJECTWEB
  HUB --> HUBWEB
  KNOW --> KNOWAPI
  ROUTERAPI --> NODEAPI
  ROUTERAPI -. 通行证授权 .-> NODEWEB
  CHATWEB --> ROUTERAPI & WHAPI
  SOCIALWEB --> IDENTITY & WHAPI
  HUBWEB -. 按配置 .-> ROUTERAPI & WHAPI
  NODEAPI --> PG
  NODEAPI -. 可选 .-> REDIS
  ROUTERAPI --> PG
  ROUTERAPI --> REDIS
  WHAPI --> PG
  SOCIALWEB --> MYSQL & REDIS
  PROJECTWEB --> MYSQL & REDIS
  PROJECTWEB --> PROJECTAI[AI Assistant / 真实模型配置]
  PROJECTWEB --> MODEL[真实模型提供商]
  PROJECTWEB -. 搜索 .-> SEARCH
  PROJECTWEB -->|源码批次 S3| WHAPI
  PROJECTWEB -. 文档 .-> OFFICE
  PROJECTWEB -. 图表 .-> UML
  WHAPI -. 持久文件 .-> OBJECT
  NODEAPI -. 邮件验证码 .-> MAIL
```

图中实线表示产品或测试路径中的主要关系；虚线表示按具体测试场景或部署配置启用的可选关系。Node 身份凭证发行服务属于 Node，不与 Social 使用的独立 `web3-identity` 服务混为一谈。

## 项目依赖速查

| Tester 项目 | 主要目标 | 测试中可能需要的其他服务 | 常见共享依赖 |
| --- | --- | --- | --- |
| Book | Book 文档仓库 | 无 | 无 |
| Marketplace | Marketplace 技能与 Tool Server 仓库 | 在线站点冒烟时需要 Marketplace Web | 无 |
| Wallet | Wallet MV3 扩展 | Node、Router、Warehouse dApp 页面，按测试文件而定 | Chromium；对应服务自己的中间件 |
| Node | Node API 与 Web | Mailpit 支持邮件验证码用例 | PostgreSQL；Redis 可选 |
| Router | Router API 与 Web | Node API/JWKS；通行证授权还需 Node Web；真实邮箱身份流程还需 Mailpit | PostgreSQL、Redis |
| Warehouse | API、WebDAV、S3 与 Web 管理界面 | 可选持久对象存储 | PostgreSQL |
| Chat | Chat Web 应用 | Router 模型/令牌；Warehouse WebDAV 文件同步 | 依赖服务使用的中间件 |
| Social | Platform API 与 Web | `web3-identity`、Warehouse S3 附件存储 | MySQL、Redis、Warehouse 使用 PostgreSQL |
| Project | Project API 与 Web | Node 通行证、源码批次的 Warehouse S3、AI Assistant 与真实模型。ONLYOFFICE 文档、PlantUML 图表按用例启用 | MySQL、Redis、Warehouse 和 Node 所用的 PostgreSQL。源码批次另建 AI Redis，Manticore 可选 |
| Orchestrator | Backend 与 Web | Router 模型目录、Warehouse 资产按配置启用 | 配置 PostgreSQL 时使用 PostgreSQL |
| Knowledge | 知识检索服务 | 以 Knowledge 产品配置为准 | 制品安全全量排除；本地源码模式包含 |

## 谁负责启动

Tester 负责排队和运行用例。共享中间件由 Deployer middleware 或相应运维流程启动；制品模式连接已运行的产品服务，本地源码模式可由 Tester 启动已实现适配器的产品服务。启动顺序和逐项核验步骤见[测试环境手册](../operations/test-environment.md)及[本地源码测试模式](../operations/local-source-mode.md)。

关系图的数据源是 [project-dependency-map.json](../project-dependency-map.json)。新增项目、调整 E2E 集成或改变产品中间件依赖时，应同时更新数据源和本页速查表，并验证在线图能呈现新关系。

## Project 在线文档

Project 源码批次在已有 PostgreSQL 和 MySQL 上创建临时数据库，独立启动 Warehouse 与 Project。启动器用临时账号和密码登录 Warehouse，通过 API 签发仅限本轮 `/services/project/e2e-<随机后缀>` 的 S3 凭据，仅传给 Project 后端。启动时用 Project 实际存储客户端签名读写和删除探测对象。浏览器、测试报告和状态清单不保存这组凭据。退出时回收服务、临时数据库和文件目录。

`PJ-OFFICE-001` 至 `004` 使用真实的 Project Web、API、MySQL、Redis、Warehouse S3 和 ONLYOFFICE Docs。文档服务需要能通过 `host.docker.internal` 下载文件并回调 Project 的本轮端口，Project 也需能下载文档服务返回的文件。两端配置相同的 Office 专用密钥，浏览器不读取密钥。请使用隔离数据库、独立端口和临时 S3 前缀。

Linux Docker Bridge 环境按[回调接入手册](../operations/onlyoffice/README.md)配置容器到回环 Project 的通路。先在 Deployer 的 `middleware/onlyoffice` 下运行 `./status.sh`，确认字体初始化完成且编辑器脚本版本正确。Tester 的依赖预检只检查端口连通性，默认探测 18088。其他端口可通过 `PROJECT_ONLYOFFICE_URL` 指定回环地址，测试页面仍按 Project 的实际设置加载文档服务。若仅使用同源代理，浏览器通过 Project 域下的 `/office/` 加载编辑器。

在[本地源码模式](../operations/local-source-mode.md)下，启动服务前设置 `PROJECT_ONLYOFFICE_E2E=1`，让启动器注入本轮下载和回调地址，运行器自动提供 `PROJECT_BASE_URL` 与 `WAREHOUSE_ADMIN_URL`。后者是 Warehouse 的 S3 监听地址，沿用 Tester 的配置名称。它与暴露授权接口的 `WAREHOUSE_WEBDAV_URL` 是两个端口。

也可以在已准备隔离服务、Chromium 和 Python 3 的 Tester 根目录只执行这四条用例。在部署包中执行时，先设置 `export PLAYWRIGHT_BROWSERS_PATH="$PWD/browsers"`，并按环境设置 Node 的路径。下方端口是示例，需改为本批次实际值。直接运行 Playwright 不负责创建或清理服务，也不会启动后台签名探测，请先确认 Project 使用同一批次的 Warehouse。

```bash
PROJECT_BASE_URL=http://127.0.0.1:12222 WAREHOUSE_ADMIN_URL=http://127.0.0.1:16066 \
  PROJECT_ONLYOFFICE_E2E=1 \
  bash scripts/browser-runtime.sh node node_modules/@playwright/test/cli.js test --config=playwright.safe.config.ts --project=project \
  onlyoffice.spec.ts --workers=1 --retries=0 --repeat-each=3
```

开发机直接运行时若未设置 `PROJECT_ONLYOFFICE_E2E=1`，这四项跳过。受管本地源码批次缺少开关、健康检查失败或编辑器脚本不可用时，相关用例记录为环境异常，其他项目继续执行。开启后服务不可达、回调没有落盘、文件内容不匹配或历史预览失败均判失败。浏览器只放行本机请求，不模拟编辑器、回调或存储。用例创建临时账号，通过 API 新建文档，在界面编辑后独立下载并解包核对。结束后调用文件删除接口，临时账号、回收站和测试数据由本轮隔离环境统一回收。
