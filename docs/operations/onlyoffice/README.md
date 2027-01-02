# 在 Linux 测试机接入 ONLYOFFICE 10

适用于 Docker 中的文档服务、宿主机 Nginx 和由 Tester 启动的 Project 源码实例。文档服务由 [Deployer](https://github.com/yeying-community/deployer/tree/main/middleware/onlyoffice) 常驻管理，测试只创建临时业务数据。测试机使用独立实例、卷和 JWT 密钥，不连接生产服务。

## 请求路径

```plantuml
@startuml
actor "测试用户" as User
participant "浏览器" as Browser
participant "Project" as Project
participant "ONLYOFFICE Docs" as Docs
participant "容器内 Nginx" as Inner
participant "宿主机 Nginx" as Outer
database "Warehouse S3" as S3
User -> Browser : 打开、编辑文档
Browser -> Project : 读取文档并申请编辑器签名
Browser -> Docs : 加载编辑器并建立文档连接
Docs -> Inner : 下载文件
Inner -> Outer : Unix 套接字
Outer -> Project : GET /api/file/content/
User -> Browser : 最后一位编辑者关闭文档
Docs -> Inner : 保存回调
Inner -> Outer : Unix 套接字
Outer -> Project : POST /api/file/content/office
Project -> Docs : 验签后下载编辑结果
Project -> S3 : 写入新版本
Browser -> Project : 核对历史、下载内容并重开
@enduml
```

## 首次接入

1. 按 Deployer 手册将 `middleware/onlyoffice` 部署到 `/opt/deploy/onlyoffice`。保留固定摘要、字体健康检查和 PowerPoint 兼容修复。使用独立的 Compose 项目名和回环端口 18088。升级已有服务前先排空编辑会话并备份。下列配置需要支持 `!override` 的 Compose 2.24.4 或更新版本。
2. 在文档服务的私有 `.env` 中生成 `ONLYOFFICE_JWT_SECRET`，将同一值写入 Tester 产品源码根目录下的 `project/.env` 中的 `OFFICE_JWT_SECRET`。两个文件权限设为 0600。不要将密钥写入 Tester 的公共环境变量、浏览器或日志。每次创建 Project 工作树时，启动器复制 Project 的私有配置。
3. 使用下方模板。Project 默认端口 2222 加源码偏移 10000 得到 12222。修改任一项时同步修改两份 Nginx 模板里的端口及套接字名。只挂载套接字所在目录，避免容器读取宿主机其他文件。宿主机 Nginx 创建套接字，父目录仅供管理员访问。容器内的回调主机名指向容器自己的回环监听器。宿主机只转发文件柜读取和保存请求。两端关闭此入口的请求日志以免记录签名参数。
4. 将 [Compose 覆盖文件](docker-compose.override.yml) 和 [容器回调配置](project-callback.conf) 放到文档服务目录，将[宿主机回调配置](onlyoffice-project.conf) 放到 `/etc/nginx/conf.d/`。已存在同名文件时先检查并合并差异。测试实例通过 `PLUGINS_ENABLED=false` 停用启动时的默认插件更新任务，防止 `pluginsmanager` 持续占用单核。插件市场功能不在这四条用例范围内。

```bash
cd /opt/deploy/onlyoffice
install -d -m 0700 private
install -d -m 0755 private/relay
docker compose config --quiet
nginx -t && systemctl reload nginx
./start.sh
./status.sh
```

验证宿主机的文档服务健康检查、编辑器构建版本和字体初始化。在容器中访问 `http://host.docker.internal:12222/api/users/info` 应返回 404。只有本轮 Project 运行期间，文件入口才有后端。此时 502 表示需要检查端口、套接字和监听器。未带身份请求的 HTTP 200 也不能证明签名或文件保存成功。

## 批次验收

在 Tester 的 `.env.local` 中配置以下值。新批次自动读取。

```dotenv
PROJECT_ONLYOFFICE_E2E=1
PROJECT_ONLYOFFICE_URL=http://127.0.0.1:18088
```

先执行 `python3 scripts/local_test_readiness.py project --local-source --require-services`。然后按[在线文档专项](../../integrations/project-dependency-map.md#project-在线文档)执行连续三轮，核对 12 次执行均通过且无重试，再检查正式 Project 报告和全量报告中的 Project 分组。各批次串行复用同一文档服务实例，避免不同临时数据库生成相同的文档会话键。并发环境使用独立的文档服务、端口和回调入口。

维护回退时先停止接收新编辑会话，核对保存记录。按 Deployer 手册恢复原实例和相应的密钥、端口及转发配置，执行 `nginx -t` 后重载。确认回退成功前保留原卷。受管源码批次缺少必需服务会记录环境异常，其他项目继续执行。
