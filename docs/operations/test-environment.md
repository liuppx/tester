# 测试环境核查

本文是核对 Tester 主机和 E2E 前置条件的操作手册，不承诺某台机器当前处于特定版本或服务状态。每次判断环境是否可用，都应在目标机器重新执行本手册中的检查，并以命令结果和实际批次为证据。Tester 自身 readiness 通过不表示各产品服务全部就绪。

## 核对 Tester 服务

```bash
readlink -f /opt/deploy/tester
/opt/deploy/tester/scripts/health-check.sh --level readiness --format json
/opt/deploy/tester/scripts/health-check.sh --level all --format json
systemctl is-active tester-control.service
```

systemd 单元为可选配置。以当前环境实际进程管理方式为准。若 readiness 失败，先查 Tester 日志和部署手册；`all` 级检查覆盖更多本机依赖，但不逐项执行产品测试。

## 核对入口与共享中间件

在 Tester 部署机执行：

```bash
nginx -t
curl -sS -o /dev/null -w '%{http_code}\n' https://<tester-domain>/
curl -sS -o /dev/null -w '%{http_code}\n' https://<tester-domain>/api/auth/status
docker ps --format '{{.Names}} {{.Status}}'
ss -ltn
```

匿名认证状态返回 `401` 是预期结果。容器处于运行状态只证明进程存在，不代表数据库、账号、schema、bucket 或产品配置可用。核对具体产品前置条件时使用本地源码测试的 readiness 命令和依赖关系图。

## 核对产品 E2E 前置条件

产品依赖闭包的权威定义是仓库根目录 [`local-test-dependencies.json`](../../local-test-dependencies.json)。逻辑关系见[依赖关系说明](../integrations/project-dependency-map.md)和 [`project-dependency-map.json`](../project-dependency-map.json)。该清单说明源码模式所需仓库和服务，不表示本机已安装或启动这些服务。

制品模式连接预先启动的产品。启动共享中间件、初始化产品数据库与迁移、按依赖顺序启动 API/Web 后，按项目执行：

```bash
python3 scripts/local_test_readiness.py <project> --require-services
```

命令需从仓库根目录执行。先跑一个项目的 smoke 和代表性场景，再运行完整套件。报告中的 `skipped`、preflight 阻塞和未执行项目应单独核查，不能计为通过。

本地源码模式从所选社区 main 提交构建并启动有适配器的服务。它使用已准备好的共享中间件，且不会自动补齐任意产品所需的秘密配置或破坏性初始化。具体流程见[本地源码测试模式](local-source-mode.md)。

## 配置与数据位置

配置模板与部署文件位置见[配置说明](configuration.md)。公开报告目录、私有运行数据、PostgreSQL 控制数据和服务配置应分开核对。禁止将私有状态目录通过 Nginx 直接暴露。

```bash
grep -n 'TESTER_REPORT_DIR\|TESTER_PRIVATE_REPORT_DIR\|TESTER_DATABASE_URL_FILE' /opt/deploy/tester/runtime.json
```

不要把命令输出中的密钥、测试账户或连接凭据粘贴到公开 issue、文档或报告中。主机地址、服务版本和最近报告时间等易变快照记录在有日期的运行记录中，不作为本手册的长期事实。

## 记录一次核查

核查记录至少包含 UTC 或明确时区下的时间、Tester service/Web 制品版本、readiness 结果、共享中间件检查、目标项目前置检查、所用源码 SHA 和代表性批次链接。版本升级或配置变更后重新核查；用例全量是否通过以实际全量批次报告为准。
