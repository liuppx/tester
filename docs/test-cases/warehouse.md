# 仓库 Warehouse — 端到端测试用例

> 测试人员视角整理的**应有** E2E 用例清单,作为实现依据。
> 状态说明:✅ 已实现(链接到 spec) / ⬜ 待实现。
> 端点:UI 5173 · admin/S3 6066 · WebDAV 6065 · 管理员凭据从测试机受保护配置读取
> 说明:一条逻辑用例可能对应多个 spec;"已实现"以逻辑用例是否被现有 spec 覆盖为准,而非 spec 中的 test 块数量。
> 最后更新:2026-12-28

## 覆盖总览

| 模块 | 用例数 | 已实现 | 待实现 |
| --- | --- | --- | --- |
| 一、鉴权与会话 | 16 | 16 | 0 |
| 二、WebDAV 文件访问协议 | 11 | 11 | 0 |
| 三、WebDAV 目录访问密钥(AccessKey) | 8 | 8 | 0 |
| 四、S3 凭证与 S3 协议 | 8 | 8 | 0 |
| 五、文件管理 UI | 11 | 11 | 0 |
| 六、回收站 | 13 | 13 | 0 |
| 七、公开分享 | 16 | 16 | 0 |
| 八、定向分享(给指定用户) | 13 | 13 | 0 |
| 九、配额 | 4 | 4 | 0 |
| 十、用户资料与密码 | 5 | 5 | 0 |
| 十一、通知 | 5 | 5 | 0 |
| 十二、分组管理 | 3 | 3 | 0 |
| 十三、管理员用户管理 | 6 | 6 | 0 |
| 十四、健康检查与冒烟 | 2 | 2 | 0 |
| 十五、集群副本同步 | 1 | 1 | 0 |
| **合计** | **122** | **122** | **0** |

**页面覆盖边界**

上表统计已登记的用例。审查改动时，先找出用户操作的入口、对象类型和身份，再检查结果所在的页面。比如分享目录时，要核对打开后的面包屑、目录中的文件和分享来源。仅检查导航入口或接口状态码无法发现跳错目录。

| 用户操作 | 已有验证 | 尚未覆盖的浏览器操作 |
| --- | --- | --- |
| 个人资产与传输 | WH-UI-005、009～013、035～036 验证文件操作、失败重试、双标签页上传与覆盖后的内容 | 大文件分片中断后跨浏览器重启续传 |
| 加密目录与回收站 | WH-API-080、WH-UI-015、028～029、039～041 验证同名重建、多级导航和真实钱包改名恢复后的读写 | 普通父目录中嵌套的旧版加密目录 |
| 分享链接、分享对象与收到的分享 | WH-UI-014、016～027、033～034 验证资源定位、匿名访问、撤销与重新授权后的读写行为 | 分享在访问过程中自然到期 |
| 通知与个人资料 | WH-UI-030、038 验证全部已读、角标持久化和修改密码后重新登录 | 多设备同时处理同一条消息 |
| 密钥管理 | WH-UI-004、007、031 验证 S3 凭证创建、WebDAV 目录密钥创建、使用、撤销和删除 | 密钥到期时正在进行的传输 |
| 用户与分组管理 | WH-UI-032、037 验证普通用户权限、管理员修改额度、邀请确认及移除成员后收回访问权限 | 分组授权与个人授权叠加时的部分撤销 |

**分享回归的运行条件**

WH-UI-016～027 使用 Chromium、Warehouse Web、真实 API、WebDAV 和 PostgreSQL。配置 `WAREHOUSE_BASE_URL` 和 `WAREHOUSE_WEBDAV_URL`，可用 `WAREHOUSE_WEBDAV_PREFIX` 指定 WebDAV 前缀。使用本地源码或隔离测试环境，允许临时钱包完成 SIWE 登录。登录辅助函数将真实会话写入浏览器，钱包扩展的交互不在本组验证范围内。

每条用例用独立账号和唯一目录，通过 API 准备分享与文件，再从页面核对结果。访客使用未登录的浏览器上下文。结束时按相反顺序撤销分享并删除本轮目录。没有拦截产品接口。修改分享功能时，可用 `npm run test:warehouse -- share-public-directory.spec.ts ui-share-location.spec.ts ui-share-directory.spec.ts --retries=0` 验证。修复缺陷时应在修复前后运行相同用例，核对失败位置是否对应用户报告的行为。

**真实钱包回归的运行条件**

WH-UI-039～041 需要本地 Warehouse 源码环境和指向本地 Wallet 扩展源码的 `WALLET_EXTENSION_PATH`。在该环境下运行 `npm run test:warehouse -- --grep 'WH-UI-0(39|4[01])' --retries=0`。三项各使用独立的 Chromium 配置和新建的临时钱包。禁用截图、视频和追踪，结束后关闭并销毁配置。阻断钱包默认外部 RPC 请求，连接审批、签名、加解密、WebDAV 和回收站使用真实扩展和本地服务。缺少本地环境标记或扩展路径时跳过。

**本地源码回归的运行条件**

WH-UI-028～038 需要 Chromium、Warehouse Web、真实 Go 服务、独立 PostgreSQL 数据库和文件目录。按[本地源码模式](../operations/local-source-mode.md)启动 Warehouse，使用本轮启动器导出的环境运行 `npm run test:warehouse -- --grep 'WH-UI-0(2[89]|3[0-8])' --retries=0`。缺少 `TESTER_LOCAL_SOURCE_MANIFEST` 时跳过这组测试，Web 或 WebDAV 地址指向非本机时停止测试。运行结束后由启动器销毁临时数据库和文件目录。

每条用例创建独立钱包，通过真实 SIWE 接口建立会话。管理员使用启动器创建的临时口令账号。密码登录调用产品接口并在新浏览器上下文恢复会话。涉及密钥、管理员和密码的测试关闭截图、视频和追踪。钱包插件交互和登录表单本身不在这组验证范围内。

WH-UI-032 控制请求顺序，让资产空间响应先于用户权限返回。WH-UI-035 只中断目标文件的首个 PUT，模拟连接断开。重试后的内容从真实 WebDAV 读回。WH-UI-036 暂缓第二个标签页的首次目录请求，检查按钮状态后放行，再从两个标签页同时发起上传。以上三项都不替换服务响应。

---

## 一、鉴权与会话

### WH-API-001 SIWE 挑战需要 checksum 地址
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/siwe.spec.ts
- 前置条件:warehouse admin 服务在 6066 可用
- 步骤:
  1. `POST /api/v1/public/auth/challenge`,传入全小写(非 checksum)钱包地址
  2. 观察响应
- 预期结果:返回 400,提示 `Address parameter is invalid`(必须为 EIP-55 checksum 格式)

### WH-API-002 SIWE 挑战→签名→验证换取 JWT
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/siwe.spec.ts
- 前置条件:准备一个测试钱包私钥
- 步骤:
  1. `POST /auth/challenge` 传入 checksum 地址,得到 `challenge` + `nonce`
  2. 用私钥对 challenge 消息做 `personal_sign`
  3. `POST /auth/verify` 提交签名
- 预期结果:返回 `{data:{token, address, expiresAt}}`,token 为绑定该钱包地址的 JWT

### WH-API-003 SIWE 验证拒绝错误签名
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/siwe.spec.ts
- 前置条件:已获取有效 challenge
- 步骤:
  1. 获取地址 A 的 challenge
  2. 用另一把私钥 B 对该 challenge 签名
  3. `POST /auth/verify` 提交
- 预期结果:返回 4xx,验证失败,不下发 token

### WH-API-004 SIWE nonce 一次性 / 防重放
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/siwe-replay.spec.ts
- 前置条件:已完成一次成功的 challenge→verify
- 步骤:
  1. 复用同一个 `nonce`/challenge 再次 `POST /auth/verify`
- 预期结果:返回 4xx,已消费的 nonce 不可重复验证

### WH-API-005 密码登录换取绑定地址的 JWT
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth.spec.ts
- 前置条件:测试环境已配置专用管理员账号；凭据从受保护配置读取。
- 步骤:
  1. `POST /api/v1/public/auth/password/login` 提交用户名+密码
- 预期结果:返回 `{data:{token, address, username, expiresAt}}`,token 可用于后续鉴权

### WH-API-006 密码登录错误口令被拒
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-negative.spec.ts
- 前置条件:存在账号 admin
- 步骤:
  1. `POST /auth/password/login` 提交正确用户名 + 错误密码
- 预期结果:返回 401/4xx,不下发 token

### WH-API-007 受保护接口缺少 JWT 返回 401
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-negative.spec.ts
- 前置条件:无
- 步骤:
  1. 不带 Authorization 头请求 `GET /api/v1/public/webdav/quota`(或 `/webdav/user/info`)
- 预期结果:返回 401,拒绝访问

### WH-API-008 受保护接口非法/过期 JWT 返回 401
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-token-refresh.spec.ts
- 前置条件:无
- 步骤:
  1. 携带伪造/已过期的 `Authorization: Bearer xxx` 请求 `GET /webdav/user/info`
- 预期结果:返回 401,拒绝访问

### WH-API-009 auth/refresh 刷新令牌
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-token-refresh.spec.ts
- 前置条件:已通过登录获得 refresh cookie/token
- 步骤:
  1. `POST /api/v1/public/auth/refresh` 携带刷新凭证
- 预期结果:返回新的访问 token,过期时间被延长

### WH-API-010 auth/logout 注销会话
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-session.spec.ts:41(单浏览器上下文:登录→refresh 200→logout 200→refresh 401)
- 前置条件:已登录
- 步骤:
  1. `POST /api/v1/public/auth/logout`
  2. 再用旧刷新凭证 `POST /auth/refresh`
- 预期结果:注销成功;注销后刷新失败(4xx)

### WH-API-011 邮箱验证码发送
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-session.spec.ts，验证非法邮箱、邮箱登录关闭契约与启用后的发送结果
- 前置条件:配置明确的邮箱登录开关。当前产品通过 Node 钱包身份验证邮箱，旧邮箱登录默认关闭
- 步骤:
  1. `POST /api/v1/public/auth/email/code` 提交邮箱
- 预期结果:非法邮箱返回 400。关闭时合法邮箱返回 403，响应为 `code=403`、`message=Email login is disabled`、`data=null`。启用时发送成功返回 200、`code=0` 和未来的到期时间。服务端错误导致用例失败

### WH-API-012 邮箱验证码登录
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-session.spec.ts:100(邮件通道不可用;断言错误/过期验证码的拒绝路径)
- 前置条件:已获取有效验证码
- 步骤:
  1. `POST /api/v1/public/auth/email/login` 提交邮箱+验证码
- 预期结果:验证码正确返回 token;错误/过期验证码返回 4xx

### WH-API-013 identity/UCAN 登录会话创建
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-session.spec.ts:118(identity/login/session 返回 issuerEndpoint/nonce/session_id)
- 前置条件:identity issuer(8100)可用
- 步骤:
  1. `POST /api/v1/public/auth/identity/login/session`
- 预期结果:返回包含 `issuerEndpoint` 的会话信息(完整 UCAN presentation 校验在 headless 中过于复杂,仅覆盖会话创建契约)

### WH-UI-001 落地页渲染钱包 + 护照两种登录入口
- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-wallet.spec.ts
- 前置条件:前端 5173 可用
- 步骤:
  1. 访问首页
  2. 观察登录区
- 预期结果:同时渲染"钱包登录"与护照/identity 登录两种入口

### WH-UI-002 点击钱包登录驱动 SDK identity 流程并优雅报错
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-wallet.spec.ts
- 前置条件:注入 EIP-1193 钱包 shim
- 步骤:
  1. 点击"钱包登录"
  2. 观察 SDK 对 `/auth/identity/login/session` 的 POST 及错误弹窗
- 预期结果:SDK 发起 identity 会话请求;UCAN 被拒时弹出 Element Plus 干净错误弹窗,页面无 JS 崩溃

### WH-UI-003 已认证会话渲染 AppHeader
- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/warehouse/tests/ui-authenticated.spec.ts
- 前置条件:在浏览器内完成 SIWE 并写入 SDK token(`localStorage['authToken']` 等)
- 步骤:
  1. 播种已认证会话并 reload
  2. 观察顶部 AppHeader
- 预期结果:渲染登录后的 AppHeader(用户区/退出等),`isAuth` 为 true

---

## 二、WebDAV 文件访问协议

### WH-API-014 PROPFIND 根返回 207 多状态
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav.spec.ts;products/warehouse/tests/auth.spec.ts
- 前置条件:使用受保护配置中的专用测试管理员凭据进行 Basic 认证；WebDAV 前缀 `/dav`。
- 步骤:
  1. 对 `/dav/` 发起 `PROPFIND`,`Depth: 1`
- 预期结果:返回 207 Multi-Status,含 XML `<multistatus>` 目录列表

### WH-API-015 PROPFIND /personal/<user> 列出用户空间
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth.spec.ts
- 前置条件:Basic 认证
- 步骤:
  1. 对 `/dav/personal/<user>/` 发起 `PROPFIND`
- 预期结果:返回 207,列出该用户个人空间条目

### WH-API-016 PUT 后 GET 往返保持字节一致
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav.spec.ts;products/warehouse/tests/auth.spec.ts
- 前置条件:Basic 认证(admin 只能写根集合,不能写他人 `/personal/<user>`)
- 步骤:
  1. `PUT /dav/test-<stamp>.txt` 写入已知内容
  2. `GET` 同一路径读取
- 预期结果:GET 返回体与写入字节完全一致

### WH-API-017 DELETE 文件后再 GET 返回 404
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-mutations.spec.ts
- 前置条件:已 PUT 一个测试文件
- 步骤:
  1. `DELETE /dav/test-<stamp>.txt`
  2. 再 `GET` 同一路径
- 预期结果:DELETE 返回 2xx;后续 GET 返回 404

### WH-API-018 MKCOL 创建目录
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-mutations.spec.ts
- 前置条件:Basic 认证
- 步骤:
  1. `MKCOL /dav/dir-<stamp>/`
  2. 对同一路径再次执行 `MKCOL`，然后用 `PROPFIND` 列出父集合。
- 预期结果:第一次创建返回 201，重复创建返回 405，父集合中仍能读取该目录。

### WH-API-019 MOVE 重命名/移动文件
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-mutations.spec.ts
- 前置条件:已 PUT 源文件
- 步骤:
  1. `MOVE /dav/a-<stamp>.txt`,`Destination: /dav/b-<stamp>.txt`
  2. `GET` 目标路径,`GET` 源路径
- 预期结果:MOVE 返回 201/204;目标存在且内容一致,源返回 404

### WH-API-020 COPY 复制文件
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-copy-options.spec.ts:39
- 前置条件:已 PUT 源文件
- 步骤:
  1. `COPY /dav/a-<stamp>.txt`,`Destination: /dav/a-copy-<stamp>.txt`
- 预期结果:返回 201;源与目标均存在且内容一致

### WH-API-021 OPTIONS 返回支持的方法与 DAV 头
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-copy-options.spec.ts:77
- 前置条件:无
- 步骤:
  1. `OPTIONS /dav/`
- 预期结果:响应头 `Allow` 含 GET/PUT/DELETE/PROPFIND/MKCOL/COPY/MOVE/LOCK 等,含 `DAV` 能力声明

### WH-API-022 无凭证访问 WebDAV 返回 401
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth-negative.spec.ts
- 前置条件:无
- 步骤:
  1. 不带 Authorization 发起 `PROPFIND /dav/`
- 预期结果:返回 401,带 `WWW-Authenticate` 提示

### WH-API-023 PUT 到他人个人空间返回 403
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-mutations.spec.ts
- 前置条件:admin 不拥有 `/personal/<otherUser>`
- 步骤:
  1. admin Basic 认证下 `PUT /dav/personal/<otherUser>/x.txt`
- 预期结果:返回 403,越权写入被拒

### WH-API-024 GET 不存在文件返回 404
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/webdav-copy-options.spec.ts:97
- 前置条件:Basic 认证
- 步骤:
  1. `GET /dav/does-not-exist-<stamp>.txt`
- 预期结果:返回 404

---

## 三、WebDAV 目录访问密钥(AccessKey)

### WH-API-025 创建 AccessKey 返回 keyId/keySecret
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys.spec.ts
- 前置条件:JWT 已登录
- 步骤:
  1. `POST /api/v1/public/webdav/access-keys/create`,指定绑定路径(如 `/personal`)
- 预期结果:返回 `{id, keyId, keySecret, ...}`(注意用 keyId/keySecret 而非 accessKeyId)

### WH-API-026 列表显示已创建的 AccessKey
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys.spec.ts
- 前置条件:已创建一个 AccessKey
- 步骤:
  1. `GET /api/v1/public/webdav/access-keys/list`
- 预期结果:返回 `{items:[...]}`,含刚创建的 keyId

### WH-API-027 AccessKey 认证 WebDAV PROPFIND
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys.spec.ts
- 前置条件:已创建绑定 `/personal` 的 AccessKey
- 步骤:
  1. 以 keyId/keySecret 作 Basic 认证对绑定路径 `PROPFIND`
- 预期结果:返回 207,鉴权通过

### WH-API-028 撤销并删除 AccessKey
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys.spec.ts
- 前置条件:已创建 AccessKey
- 步骤:
  1. `POST /webdav/access-keys/revoke`
  2. `POST /webdav/access-keys/delete`
  3. `GET /list`
- 预期结果:撤销/删除均成功;列表不再含该 key

### WH-API-029 撤销后 AccessKey 认证被拒
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys-revoked.spec.ts
- 前置条件:AccessKey 已被 revoke
- 步骤:
  1. 用已撤销的 keyId/keySecret 对绑定路径 `PROPFIND`
- 预期结果:返回 401/403,鉴权失败

### WH-API-030 AccessKey 访问未绑定路径被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys-scope.spec.ts
- 前置条件:AccessKey 仅绑定 `/personal`
- 步骤:
  1. 用该 key 对未绑定的其它路径 `PROPFIND`
- 预期结果:返回 403,越界访问被拒

### WH-API-031 bind 为 AccessKey 追加绑定路径
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/access-keys-bind.spec.ts:56(MKCOL→建 key 绑 /personal→PROPFIND 403→bind→列表含路径→PROPFIND 207)
- 前置条件:已创建 AccessKey
- 步骤:
  1. `POST /webdav/access-keys/bind` 追加新绑定路径
  2. 用该 key 访问新路径
- 预期结果:绑定成功;新路径访问通过

### WH-UI-031 目录密钥创建、读取、撤销与删除

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-account-controls.spec.ts
- 前置条件:本地独立账号拥有包含文本文件的目录。
- 步骤:
  1. 在目录内进入密钥管理，为当前目录创建 WebDAV 密钥。
  2. 刷新并核对绑定路径，用新凭证读取文件。
  3. 撤销后刷新列表，再次读取文件，最后删除密钥。
- 预期结果:撤销前文件内容正确，撤销后列表显示已撤销，读取返回 401 或 403，删除后列表为空。

---

## 四、S3 凭证与 S3 协议

### WH-API-032 S3 服务端点 6066 可达
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-credentials.spec.ts
- 前置条件:S3 服务在 6066 监听
- 步骤:
  1. 对 6066 发起未签名 GET
- 预期结果:返回 403 AccessDenied `<Error>`(证明已接线而非连接被拒)

### WH-API-033 创建 S3 凭证返回 accessKeyId/secret
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-credentials.spec.ts
- 前置条件:JWT 已登录
- 步骤:
  1. `POST /api/v1/public/s3/credentials/create`(如绑定 `/personal`)
- 预期结果:返回 `{id, accessKeyId, secret, warning, ...}`(注意用 secret 而非 secretAccessKey)

### WH-API-034 列出 S3 凭证
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-credentials.spec.ts
- 前置条件:已创建 S3 凭证
- 步骤:
  1. `GET /api/v1/public/s3/credentials/list`
- 预期结果:返回 `{items:[...]}`,含刚创建凭证(secret 不再明文回显)

### WH-API-035 撤销并删除 S3 凭证
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-credentials.spec.ts
- 前置条件:已创建 S3 凭证
- 步骤:
  1. `POST /s3/credentials/revoke`
  2. `POST /s3/credentials/delete`
- 预期结果:均成功;列表不再含该凭证

### WH-API-036 未签名 S3 请求返回 403 AccessDenied
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-sigv4-negative.spec.ts
- 前置条件:S3 服务可用
- 步骤:
  1. 对 6066 发起无 SigV4 签名的 `GET /`(ListBuckets)
- 预期结果:返回 403,XML `<Error><Code>AccessDenied</Code>`

### WH-API-037 SigV4 ListBuckets 成功
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-sigv4.spec.ts
- 前置条件:已创建有效 S3 凭证(accessKeyId/secret)
- 步骤:
  1. 用 AWS SigV4(region us-east-1)对 6066 发起 ListBuckets
- 预期结果:返回 200,XML `<ListAllMyBucketsResult>`,含用户可见 bucket

### WH-API-038 撤销后 SigV4 请求被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/s3-sigv4-negative.spec.ts
- 前置条件:S3 凭证已被 revoke
- 步骤:
  1. 用已撤销凭证做 SigV4 ListBuckets
- 预期结果:返回 403,鉴权失败

### WH-UI-004 UI 创建 S3 凭证并显示 AK/Secret
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-s3-credential.spec.ts
- 前置条件:已认证会话,进入密钥管理 S3 页签(`#pane-s3`)
- 步骤:
  1. 在 S3 页签点击"新建"
  2. 提交表单
  3. 展开/显示凭证
- 预期结果:创建成功,弹出并可显示 Access Key ID 与 Secret(仅创建时明文)

---

## 五、文件管理 UI

### WH-UI-005 新建文件夹→上传→下载→删除完整流程
- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/warehouse/tests/ui-files.spec.ts
- 前置条件:已认证会话
- 步骤:
  1. 新建文件夹
  2. 进入文件夹上传文件
  3. 下载该文件并校验
  4. 删除文件
- 预期结果:各步操作成功,文件表实时反映结果

### WH-UI-006 侧栏渲染四个导航分组
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-side-panel.spec.ts
- 前置条件:已认证会话
- 步骤:
  1. 观察左侧导航
- 展开的侧栏依次显示「资产」「分享」「管理」「帮助」四个分组。按分组标题核对顺序，再分别检查「分享」和「收到的分享」两个入口。

### WH-UI-007 点击密钥管理进入视图且不离开 SPA
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-side-panel.spec.ts
- 前置条件:已认证会话
- 步骤:
  1. 点击"密钥管理"
- 预期结果:对应导航项 `.active` 高亮,页面仍在 SPA 内(无整页跳转)

### WH-UI-008 首页渲染可识别标题
- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/smoke.spec.ts
- 前置条件:前端 5173 可用
- 步骤:
  1. 访问首页
- 预期结果:渲染出可识别的标题区域,冒烟通过

### WH-UI-009 上传大文件显示进度(分片上传)
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-large-upload-rename.spec.ts:51(66MiB 触发分片上传;任务面板 .task-panel 显示 .el-progress;前端 5173 不可达时按契约 test.skip)
- 前置条件:已认证会话,后端 `uploads/sessions` 分片上传可用
- 步骤:
  1. 上传较大文件
  2. 观察上传任务列表(UploadTaskListView)进度
- 预期结果:显示进度并最终完成;刷新后文件出现在列表

### WH-UI-010 文件预览对话框
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-preview-sort-conflict.spec.ts:70(前端不可达时 test.skip)
- 前置条件:已上传可预览文件(如文本/图片)
- 步骤:
  1. 点击文件打开预览(FilePreviewDialog)
- 预期结果:弹出预览对话框并正确渲染内容

### WH-UI-011 文件表视图/排序切换
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-preview-sort-conflict.spec.ts:102(前端不可达时 test.skip)
- 前置条件:目录含多个文件
- 步骤:
  1. 切换排序/视图(FileTableView)
- 预期结果:列表按所选方式重新排列,无报错

### WH-UI-012 重命名文件/文件夹
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-large-upload-rename.spec.ts:113(前端不可达时 test.skip)
- 前置条件:已存在文件/文件夹
- 步骤:
  1. 对条目执行重命名
  2. 刷新列表
- 预期结果:名称更新成功且持久化

### WH-UI-013 上传重名文件的冲突处理
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-preview-sort-conflict.spec.ts:147(同名再次上传→原地覆盖;仅一行;内容为最新;前端不可达时 test.skip)
- 前置条件:目录已存在同名文件
- 步骤:
  1. 再次上传同名文件
- 预期结果:给出覆盖/重命名/跳过等冲突处理,行为符合产品设计

### WH-UI-035 上传断网失败后从任务面板重试

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-upload-retry.spec.ts
- 前置条件:本地独立账号在空目录中上传小文件。
- 步骤:
  1. 中断首个文件 PUT，检查任务错误与失败计数，并确认文件不存在。
  2. 从任务面板重试，等待列表更新，重新读取文件。
- 预期结果:失败数从 1 变为 0，完成数为 1，任务错误消失，读回内容与上传内容一致。

### WH-UI-036 两个标签页并发上传后覆盖同名文件

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-upload-retry.spec.ts
- 前置条件:两个标签页使用同一本地账号和同一目录。
- 步骤:
  1. 暂缓第二个标签页的首次个人目录 PROPFIND，核对新建、上传文件和上传目录三个按钮后放行。
  2. 同时上传两个不同名称的文件，分别核对列表和个人目录中的文件内容。
  3. 在第二个标签页上传与第一个文件同名的新内容。
  4. 等待 PUT 成功，刷新第一个标签页并读回两个文件。
- 预期结果:加载完成前写入按钮都不可用。加载后文件写入个人目录，同名文件只有一行，内容为最后一次上传的版本，其他文件保持不变。

---

## 六、回收站

### WH-UI-014 侧栏在回收站/分享/资料视图间原地切换
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-nav.spec.ts
- 前置条件:已认证会话
- 步骤:
  1. 依次切换到回收站、分享、个人资料视图
- 预期结果:主区域原地切换对应视图,均在 SPA 内

### WH-API-039 删除文件进入回收站列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/recycle.spec.ts
- 前置条件:JWT 登录,已删除某文件
- 步骤:
  1. 删除文件后 `GET /api/v1/public/webdav/recycle/list`
- 预期结果:被删文件出现在回收站列表

### WH-API-040 从回收站恢复文件
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/recycle.spec.ts
- 前置条件:回收站中存在条目
- 步骤:
  1. `POST /webdav/recycle/recover` 指定条目
  2. 校验原路径可访问
- 预期结果:恢复成功,文件回到原位置

### WH-API-041 永久删除单个回收站条目
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/recycle.spec.ts
- 前置条件:回收站中存在条目
- 步骤:
  1. `POST /webdav/recycle/permanent` 指定条目
  2. `GET /recycle/list`
- 预期结果:该条目从回收站移除且不可恢复

### WH-API-042 清空回收站
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/recycle-clear.spec.ts:44
- 前置条件:回收站中存在多个条目
- 步骤:
  1. `POST /webdav/recycle/clear`
  2. `GET /recycle/list`
- 预期结果:回收站清空,列表为空

---


### WH-API-079 原路径冲突时改名恢复文件
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/recycle.spec.ts
- 前置条件:已删除文件,原路径重新创建了同名文件
- 步骤:
  1. `POST /webdav/recycle/recover` 只传 `hash`
  2. 使用 `newName` 再次恢复
  3. 读取原名称和新名称的文件内容
- 预期结果:第一次返回 `409`;第二次恢复成功;原同名文件内容不变,被删除文件以新名称恢复

### WH-API-080 加密目录冲突改名恢复保留 marker
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/recycle.spec.ts
- 前置条件:已删除包含 `.warehouse-crypto.json` 的加密目录,原路径重新创建了同名目录
- 步骤:
  1. `POST /webdav/recycle/recover` 只传 `hash`
  2. 使用 `newName` 恢复目录
  3. 读取新目录下的 `.warehouse-crypto.json`
- 预期结果:第一次返回 `409`;第二次恢复成功;新目录保留 `encrypted=true` 和原加密套件,原同名目录保持普通目录

### WH-UI-015 原路径冲突后输入新名称恢复
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/warehouse/tests/ui-recycle-restore-conflict.spec.ts
- 前置条件:已认证会话,已删除文件,原路径重新创建了同名文件
- 步骤:
  1. 进入回收站点击恢复
  2. 在冲突提示中输入新名称并确认
  3. 读取原名称和新名称的文件内容
- 预期结果:页面提示原路径冲突并打开改名输入框;恢复成功;原同名文件和恢复文件内容均正确

### WH-UI-028 同名重建与改名恢复隔离加密状态

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-directory-recovery.spec.ts
- 前置条件:本地独立账号可创建加密目录。
- 步骤:
  1. 创建加密目录并读取加密标记，删除后在原位置创建同名普通目录。
  2. 从回收站改名恢复旧目录，检查父目录中的加密标记和分享菜单。
  3. 向普通目录上传文本并读回，再打开恢复目录并刷新。
- 预期结果:普通目录无标记，文本可直接读回。恢复目录的标记与原值相同，恢复后列表禁止分享，进入目录刷新仍显示加密状态。

### WH-UI-029 多级目录浏览和改名恢复保留两份内容

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-directory-recovery.spec.ts
- 前置条件:本地独立账号已创建含两级子目录和文本文件的目录。
- 步骤:
  1. 删除目录，在原位置创建同名目录并写入不同内容。
  2. 在回收站逐级进入子目录，检查面包屑并逐级返回。
  3. 遇到名称冲突时改名恢复，从 WebDAV 读取两个目录中的文本。
- 预期结果:只能在回收站根列表恢复项目。恢复目录保留原结构和内容，同名目录中的新内容不变。

### WH-UI-039 真实钱包在改名恢复后解密原文件

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-wallet-recovery.spec.ts
- 前置条件:本地 Warehouse 源码环境和 Wallet 扩展可用。
- 步骤:
  1. 创建临时钱包，通过插件授权和签名登录，创建钱包加密目录，上传文本并预览。
  2. 删除目录并创建同名普通目录，改名恢复后刷新，核对密文和预览内容。
  3. 写入第二个文件，再次删除并改名恢复，重新预览两个文件。
- 预期结果:WebDAV 中保留密文，首次恢复前后原文件字节一致，两次恢复后均能读取原文，新增文件可读，目录上下文保持不变。

### WH-UI-040 旧版钱包目录改名恢复后继续读写

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-wallet-recovery.spec.ts
- 前置条件:本地 Warehouse 源码环境和 Wallet 扩展可用。
- 步骤:
  1. 使用真实扩展加密文件，通过 WebDAV 仅移除新建标记的 passwordContext 字段，构造旧版 v1 目录并重新验证原文。
  2. 删除、同名重建、改名恢复，刷新后核对密文和解密结果。
  3. 写入新文件，再次改名恢复并读取两个文件和目录标记。
- 预期结果:服务端为旧标记补写初始路径，后续恢复沿用该上下文。原密文不变，新旧文件均可解密。

### WH-UI-041 旧版钱包和额外密码在改名恢复后继续读写

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-wallet-recovery.spec.ts
- 前置条件:本地 Warehouse 源码环境及 Wallet 扩展可用，额外密码由测试临时生成。
- 步骤:
  1. 选择「钱包密钥 + 额外密码」创建目录，上传文本，构造缺少 passwordContext 的旧版标记并重新预览。
  2. 同名重建后将旧目录改名恢复，刷新页面并输入原额外密码，核对原文件内容。
  3. 再写入一个文件并再次改名恢复，刷新后使用相同钱包与额外密码读取新旧文件。
- 预期结果:两次恢复都保留初始上下文，原始密文不变。再次输入额外密码后两个文件均可解密。

---

## 七、公开分享

### WH-API-043 创建公开分享返回可访问链接
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-public.spec.ts
- 前置条件:JWT 登录,已存在待分享资源
- 步骤:
  1. `POST /api/v1/public/share/create`,设置 `mode`、`expiresValue/expiresUnit`
- 预期结果:返回分享标识/链接与 `expiresAt`

### WH-API-044 我的分享列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-public-lifecycle.spec.ts
- 前置条件:已创建至少一个分享
- 步骤:
  1. `GET /api/v1/public/share/list`
- 预期结果:返回分享列表,含刚创建项及过期时间

### WH-API-045 通过分享链接匿名访问
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-public.spec.ts
- 前置条件:已创建公开分享
- 步骤:
  1. `GET /api/v1/public/share/<shareId>`(无需登录)
- 预期结果:返回分享内容/元数据,可访问

### WH-API-046 过期分享访问返回 410 Gone
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-public-lifecycle.spec.ts（验证实际返回 410）
- 前置条件:创建一个立即/短期过期的分享
- 步骤:
  1. 过期后 `GET /share/<shareId>`
- 预期结果:返回 410 Gone,提示 share expired

### WH-API-047 撤销分享后访问被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-public-lifecycle.spec.ts
- 前置条件:已创建分享
- 步骤:
  1. `POST /api/v1/public/share/revoke`
  2. 再 `GET /share/<shareId>`
- 预期结果:撤销成功;后续访问返回 4xx/410

### WH-API-048 从收到的资源二次分享
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-extra.spec.ts
- 前置条件:由所有者创建本轮文件并定向分享给独立钱包
- 步骤:
  1. `POST /api/v1/public/share/create-from-resource` 指定 resourceId + relativePath
- 预期结果:受赠方创建公开分享，匿名读取返回原始文件内容

### WH-API-078 匿名浏览和下载公开目录分享
- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/warehouse/tests/share-public-directory.spec.ts
- 前置条件:已登录的分享者、WebDAV 目录写入能力、Warehouse Web 页面可访问
- 步骤:
  1. 分享者创建包含子目录和文件的目录，并创建公开链接
  2. 匿名访问者点击子目录链接，核对地址栏中的 path 和目标文件，再下载文件
  3. 尝试通过分享根目录之外的相对路径下载文件
  4. 分享者撤销链接后再次请求目录列表
- 预期结果:目录和文件可匿名只读访问；越界路径及撤销后的链接返回 404

### WH-UI-016 分享文件定位到父目录

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:分享者在 router 下创建并分享 release.txt。
- 步骤:
  1. 进入「分享」的「分享链接」列表。
  2. 点击 release.txt 行的「打开所在资产」。
- 预期结果:面包屑为个人资产、本轮目录、router，列表显示 release.txt。

### WH-UI-017 分享目录定位到目录自身

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:分享者公开分享 router，release.txt 只存在于该目录内。
- 步骤:
  1. 在分享链接列表找到 router。
  2. 点击「打开所在资产」。
- 预期结果:面包屑最后一级为 router，能看到 release.txt。停在上一级视为失败。

### WH-UI-020 通过 path 参数进入子目录并从错误路径返回

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-directory.spec.ts
- 前置条件:公开目录包含 router/v1/release.txt。
- 步骤:
  1. 匿名直接打开 /share/<token>?path=router/v1 并检查文件。
  2. 访问不存在的子目录，再点击「返回分享根目录」。
- 预期结果:直达时路径、面包屑与文件一致。无效路径显示错误并清空旧内容，返回后只展示根目录内容。

### WH-UI-021 多级路径链接支持刷新和面包屑导航

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-directory.spec.ts
- 前置条件:公开目录包含 router/v1/release.txt，Web 服务器支持前端路由回退。
- 步骤:
  1. 匿名直接打开 /share/<token>/router/v1 并刷新。
  2. 点击面包屑中的 router。
- 预期结果:刷新前后仍显示 v1 下的文件。点击后地址栏的 path 为 router，列表显示 v1。

### WH-UI-022 浏览器历史与当前目录同步

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-directory.spec.ts
- 前置条件:分享根目录中的 router 包含 release.txt。
- 步骤:
  1. 检查 router 的链接地址，点击进入并刷新。
  2. 使用浏览器后退、前进，再点击「返回上一级目录」。
- 预期结果:各步的地址、面包屑与内容一致，后退到根目录，前进回到 router，返回上一级后回到根目录。

### WH-UI-023 保留中文、空格和特殊字符

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-directory.spec.ts
- 前置条件:创建名为「版本 + #&%」的子目录并上传 release.txt。
- 步骤:
  1. 使用逐段编码的路径链接直达，再从面包屑返回 router。
  2. 点击特殊字符目录名，检查 path 后刷新。
- 预期结果:两种链接均保留原目录名，井号不会截断路径，刷新后能看到目标文件。

### WH-UI-025 在新窗口和独立访客会话打开复制的链接

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:分享者公开分享 router，Chromium 在安全上下文中可读写剪贴板。
- 步骤:
  1. 点击分享目录名称，验证新窗口地址和文件后关闭窗口。
  2. 点击「复制链接」，将剪贴板内容在全新匿名会话中打开。
- 预期结果:新窗口和复制的地址一致，访客可看到 router 和目标文件。

### WH-UI-027 定位时清除原资产搜索条件

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:分享者已分享 router/release.txt。
- 步骤:
  1. 在资产页输入与目标文件不匹配的搜索词。
  2. 进入分享链接列表，通过 release.txt 打开所在资产。
- 预期结果:搜索框为空，父目录面包屑正确，目标文件可见。

### WH-UI-033 创建目录链接、匿名读取与取消分享

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-lifecycle.spec.ts
- 前置条件:本地独立账号有一个带文本文件的目录，浏览器可写剪贴板。
- 步骤:
  1. 从个人资产创建「浏览器打开」目录链接。
  2. 访客从分享列表中的链接打开目录，并读取文件链接的内容。
  3. 所有者从列表取消分享，访客刷新并再次请求原文件地址。
- 预期结果:撤销前目录与文件内容正确，撤销后目录提示无法访问，原文件地址也拒绝访问。

---

## 八、定向分享(给指定用户)

### WH-API-049 创建定向分享给指定受众
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user.spec.ts
- 前置条件:JWT 登录,已知目标受众
- 步骤:
  1. `POST /api/v1/public/share/user/create`,指定资源、受众、`permissions`、有效期
- 预期结果:创建成功,返回分享项与权限集

### WH-API-050 我发起的定向分享列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-lifecycle.spec.ts
- 前置条件:已创建定向分享
- 步骤:
  1. `GET /api/v1/public/share/user/list`
- 预期结果:返回我作为分享者的列表

### WH-API-051 我收到的定向分享列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-lifecycle.spec.ts
- 前置条件:当前用户为某定向分享受众
- 步骤:
  1. `GET /api/v1/public/share/user/received`
- 预期结果:返回我收到的分享列表(对应 UI"收到的分享")

### WH-API-052 撤销定向分享
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-lifecycle.spec.ts
- 前置条件:已创建定向分享
- 步骤:
  1. `POST /api/v1/public/share/user/revoke`
  2. 受众再访问 entries
- 预期结果:撤销成功,受众不再可见/可访问

### WH-API-053 受众列表 audiences
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-extra.spec.ts:91
- 前置条件:JWT 登录
- 步骤:
  1. `GET /api/v1/public/share/user/audiences`
- 预期结果:返回可选受众列表

### WH-API-054 定向分享资源浏览 entries
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-lifecycle.spec.ts
- 前置条件:受众身份,存在收到的分享
- 步骤:
  1. `GET /api/v1/public/share/user/entries`(或 `/share/resource/entries`)
- 预期结果:返回分享目录条目列表

### WH-API-055 只读定向分享的写操作被拒
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user.spec.ts
- 前置条件:创建仅含只读 `permissions` 的定向分享
- 步骤:
  1. 受众尝试 `POST /share/user/upload`(或 `/share/resource/folder`、`/rename`、`/delete`)
- 预期结果:返回 403 permission denied,写操作被拒

### WH-API-056 可写定向分享的下载/上传/新建/重命名/删除
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/share-user-writable.spec.ts
- 前置条件:创建含写权限的定向分享
- 步骤:
  1. 受众依次调用 `share/user/download`、`upload`、`folder`、`rename`、`item`(删除)
- 预期结果:各操作按授予权限成功执行

### WH-UI-018 二次分享返回收到的子目录

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:甲向乙只读分享本轮目录，乙公开分享其中的 router/release.txt。
- 步骤:
  1. 乙登录并打开自己的分享链接列表。
  2. 点击二次分享文件的「打开所在资产」。
- 预期结果:面包屑从「收到的分享」开始，经过原分享目录到达 router，列出原文件。

### WH-UI-019 区分同名的个人目录与收到的目录

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:甲乙拥有相同目录路径，甲有 release.txt，乙有 personal-only.txt。
- 步骤:
  1. 甲分享目录给乙，乙对收到的 release.txt 创建公开链接。
  2. 乙在分享链接列表中定位该文件。
- 预期结果:进入「收到的分享」下的 router，只能看到甲的文件，个人目录的标识文件不出现。

### WH-UI-024 原分享被撤销后拒绝定位

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:乙对甲分享的文件创建公开链接，且乙的个人资产中存在同名目录。
- 步骤:
  1. 乙打开分享链接列表，甲随后撤销原分享。
  2. 乙点击「打开所在资产」并确认错误提示。
- 预期结果:提示原分享失效或没有读取权限，关闭提示后仍在分享列表，不进入个人同名目录。

### WH-UI-026 从分享对象进入所有者的目录

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-location.spec.ts
- 前置条件:所有者向另一个账号只读分享 router。
- 步骤:
  1. 在「分享对象」中找到标有「我分享的」的 router。
  2. 点击该目录名。
- 预期结果:进入所有者个人资产中的 router，显示 release.txt。

### WH-UI-034 撤销只读授权、重新授予上传权限并收回

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-share-lifecycle.spec.ts
- 前置条件:本地独立的分享者和接收者使用不同浏览器会话。
- 步骤:
  1. 向接收者地址分享只读目录，核对目录内容和操作按钮。
  2. 撤销后刷新接收列表，重新授予读取与上传权限。
  3. 接收者在共享目录上传文件，所有者读回并再次取消分享。
- 预期结果:只读时无写入入口，重新授权后文件写入所有者的目录。两次撤销后接收列表与接口都为空。

---

## 九、配额

### WH-API-057 带 JWT 查询配额返回结构
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth.spec.ts
- 前置条件:JWT 登录
- 步骤:
  1. `GET /api/v1/public/webdav/quota`
- 预期结果:返回 `{quota, used, available, percentage, unlimited}` 结构

### WH-API-058 配额百分比计算正确
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/quota-calc.spec.ts:42(全新钱包 1GiB;PUT 11MiB 后 used+available===quota 且 percentage===used/quota*100)
- 前置条件:已知 used 与 quota
- 步骤:
  1. 上传若干字节后查询 quota
- 预期结果:`used + available ≈ quota`,`percentage` 与 used/quota 一致

### WH-API-059 无限配额标记 unlimited
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/quota-calc.spec.ts:77(admin 无限配额 unlimited=true,available<0,percentage=0)
- 前置条件:为某账号配置无限配额
- 步骤:
  1. `GET /webdav/quota`
- 预期结果:`unlimited=true`,percentage 合理(如 0)

### WH-API-060 超配额上传被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/quota-enforcement.spec.ts(需管理员配额供给能力,非管理员身份下按能力降级跳过)
- 前置条件:账号配额接近上限
- 步骤:
  1. 上传超过剩余配额的文件
- 预期结果:返回配额不足错误(4xx/507),写入被拒

---

## 十、用户资料与密码

### WH-API-061 user/info 返回当前登录用户
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/auth.spec.ts
- 前置条件:JWT 登录
- 步骤:
  1. `GET /api/v1/public/webdav/user/info`
- 预期结果:返回当前用户资料(用户名/地址等)

### WH-API-062 修改密码成功
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/password-change.spec.ts
- 前置条件:已知当前密码的账号
- 步骤:
  1. `POST /webdav/user/password` 提交正确 oldPassword + 合法 newPassword
  2. 用新密码登录
- 预期结果:修改成功;新密码可登录,旧密码失效

### WH-API-063 新密码少于 6 位被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/password-change.spec.ts
- 前置条件:JWT 登录
- 步骤:
  1. `POST /webdav/user/password` 提交长度 < 6 的 newPassword
- 预期结果:返回 400 `New password is invalid`

### WH-API-064 旧密码错误被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/password-change.spec.ts
- 前置条件:账号已设置密码
- 步骤:
  1. `POST /webdav/user/password` 提交错误 oldPassword
- 预期结果:返回 4xx,密码未变更

### WH-UI-038 设置和修改密码后重新登录

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-account-controls.spec.ts
- 前置条件:本地独立账号尚未设置密码。
- 步骤:
  1. 在我的资料设置临时密码，刷新确认状态。
  2. 使用原密码设置新密码，用新密码从独立会话调用登录接口。
  3. 打开我的资料并核对用户名和密码状态。
- 预期结果:新会话对应同一用户并显示密码已设置。

---

## 十一、通知

### WH-API-065 通知列表
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/notifications.spec.ts:51
- 前置条件:JWT 登录
- 步骤:
  1. `GET /api/v1/public/notifications/list`
- 预期结果:返回通知列表结构

### WH-API-066 未读数量
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/notifications.spec.ts:59
- 前置条件:JWT 登录
- 步骤:
  1. `GET /api/v1/public/notifications/unread-count`
- 预期结果:返回未读数量

### WH-API-067 标记单条/全部已读
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/notifications.spec.ts:68(read {ids} + read-all;之后 unread-count=0)
- 前置条件:存在未读通知
- 步骤:
  1. `POST /notifications/read` 标记单条
  2. `POST /notifications/read-all` 标记全部
  3. `GET /unread-count`
- 预期结果:标记成功;未读数相应下降/归零

### WH-API-068 通知偏好设置
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/notifications.spec.ts:84(GET items[{Type,Enabled}];POST {type,enabled} 切换并回读校验)
- 前置条件:JWT 登录
- 步骤:
  1. `GET/POST /api/v1/public/notifications/preferences`
- 预期结果:可读取并更新通知偏好

### WH-UI-030 全部已读后角标和消息状态跨刷新保持一致

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-notifications-groups.spec.ts
- 前置条件:本地独立账号收到另一个账号发来的两条分组邀请。
- 步骤:
  1. 打开通知面板，核对未读角标和两条未读邀请。
  2. 点击「全部已读」，核对角标、消息样式和未读计数接口。
  3. 刷新后重新打开面板。
- 预期结果:计数为零，角标消失，两条消息仍可查看且都保持已读。

---

## 十二、分组管理

### WH-API-069 分组增删改查
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/groups.spec.ts:47(create→list→update PUT→delete DELETE)
- 前置条件:JWT 登录
- 步骤:
  1. `POST /webdav/group/groups/create` 创建分组
  2. `GET /webdav/group/groups` 列表
  3. `POST /groups/update` 更新
  4. `POST /groups/delete` 删除
- 预期结果:创建/列出/更新/删除全链路成功

### WH-API-070 分组成员管理与审批
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/groups.spec.ts:102(成员 create walletAddress→list→delete 真实覆盖;审批 approve/reject 需对端发起入组申请,无头 API 无法合成,已在 spec 注释说明)
- 前置条件:已存在分组
- 步骤:
  1. `POST /group/members/create` 添加成员
  2. `POST /members/approve` 或 `/members/reject` 审批
  3. `POST /members/delete` 移除
- 预期结果:成员创建/审批/拒绝/删除均生效

### WH-UI-037 创建分组、邀请确认与移除成员后收回访问权限

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-notifications-groups.spec.ts
- 前置条件:本地独立的分组创建者和受邀者分别登录。
- 步骤:
  1. 从分组管理新建分组并邀请成员，受邀者在通知中确认加入。
  2. 核对成员状态，通过分组分享目录，受邀者打开并核对文件。
  3. 创建者移除成员，受邀者刷新并核对收到的分享。
- 预期结果:成员确认后可浏览共享内容，移除后成员行消失，收到的分享接口和列表均为空。

---

## 十三、管理员用户管理

### WH-API-071 管理员列出用户
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/admin-users.spec.ts(需管理员身份,非管理员下按能力降级跳过)
- 前置条件:管理员 JWT(地址在 AdminAddresses 白名单)
- 步骤:
  1. `GET /api/v1/admin/users/list`
- 预期结果:返回用户列表

### WH-API-072 管理员创建用户
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/admin-users.spec.ts(需管理员身份,非管理员下按能力降级跳过)
- 前置条件:管理员 JWT
- 步骤:
  1. `POST /api/v1/admin/users/create` 提交新用户信息
  2. 在列表中确认
- 预期结果:创建成功,用户出现在列表

### WH-API-073 管理员重置用户密码
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/admin-users.spec.ts(需管理员身份,非管理员下按能力降级跳过)
- 前置条件:管理员 JWT,目标用户存在
- 步骤:
  1. `POST /api/v1/admin/users/reset-password`
  2. 用新密码登录该用户
- 预期结果:重置成功,新密码可登录

### WH-API-074 管理员更新/删除用户
- 优先级:P2
- 类型:API
- 状态:✅ 已实现(需管理员;当前 admin 钱包不在 Security.AdminAddresses,按契约降级 test.skip)— products/warehouse/tests/admin-users-mutate.spec.ts:45
- 前置条件:管理员 JWT,存在可操作的测试用户
- 步骤:
  1. `POST /admin/users/update` 更新资料
  2. `POST /admin/users/delete` 删除
- 预期结果:更新与删除均成功,列表相应变化

### WH-API-075 非管理员访问 admin 接口返回 403
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/admin-authz.spec.ts
- 前置条件:普通用户 JWT(不在 AdminAddresses)
- 步骤:
  1. 携带普通用户 JWT 请求 `GET /api/v1/admin/users/list`
- 预期结果:返回 403,管理员权限校验拦截

### WH-UI-032 管理员列表与普通用户权限隔离

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/ui-account-controls.spec.ts
- 前置条件:本轮临时管理员和独立普通账号分别使用不同会话。
- 步骤:
  1. 核对普通用户的管理能力、菜单及用户列表接口。
  2. 用管理员打开用户管理，按普通账号的用户名定位并将额度改为 37 MB。
  3. 刷新时让资产空间请求先完成，再核对列表和普通账号的配额接口。
- 预期结果:普通账号无管理入口且访问列表返回 403。管理员刷新仍在用户管理，目标用户额度为 37 × 1024 × 1024 字节。

---

## 十四、健康检查与冒烟

### WH-API-076 心跳检查
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/health.spec.ts
- 前置条件:服务已启动
- 步骤:
  1. `GET /api/v1/public/health/heartbeat`
- 预期结果:返回 200,服务存活

### WH-API-077 就绪检查确认数据库
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/warehouse/tests/health.spec.ts
- 前置条件:服务与 PostgreSQL 已连接
- 步骤:
  1. `GET /api/v1/public/health/readiness`
- 预期结果:返回 200,确认依赖(数据库)就绪;依赖不可用时返回非 2xx

## 十五、集群副本同步

### WH-CLUSTER-001 双节点 generation 增量副本收敛

- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/warehouse/tests/replica-generation.spec.ts
- 前置条件:准备隔离双节点 Warehouse 集群、共享测试 PostgreSQL、独立测试 owner 和节点本地副本目录。owner 的负责节点和副本节点必须分别等于 `WAREHOUSE_CLUSTER_SOURCE_NODE_ID` 和 `WAREHOUSE_CLUSTER_TARGET_NODE_ID`。禁止对 staging 或 production 执行本用例。
- 配置:设置 `WAREHOUSE_CLUSTER_E2E=1`、`WAREHOUSE_CLUSTER_SOURCE_URL`、`WAREHOUSE_CLUSTER_TARGET_URL`、`WAREHOUSE_CLUSTER_SOURCE_NODE_ID`、`WAREHOUSE_CLUSTER_TARGET_NODE_ID`、`WAREHOUSE_CLUSTER_OWNER_ID`、`WAREHOUSE_CLUSTER_OWNER_TOKEN`、`WAREHOUSE_CLUSTER_REPLICA_DIRECTORY`。`TEST_ENV` 只允许 `local`、`ci` 或 `test`。可用 `WAREHOUSE_WEBDAV_PREFIX` 指定 WebDAV 前缀。
- 步骤:
  1. 从副本本地的 `current.v2` 和对应 generation manifest 读取现有基线，并确认源节点、目标节点与隔离 owner 匹配。
  2. 在负责节点创建一个 512 KiB 测试文件，等待副本 manifest 收敛并核对 SHA-256。
  3. 创建一个小文件，等待副本 manifest 以原基线为 `base_archive_version`、以先前 generation 为 `parent_version` 发布新 sequence。核对未变化文件的内容引用保持不变，新文件由内容 blob 提供，副本 blob 字节匹配。
  4. 重命名小文件，再删除它进入回收站。等待副本 manifest 分别移除旧路径、创建新路径并移除活动路径，将文件内容纳入回收站状态。
  5. 清理本轮创建的资产和回收站项目。
- 预期结果:副本节点本地 manifest 与源端写入状态一致。小文件变化不会替换完整基线，移动和删除反映为完整目标 manifest 的路径状态。测试不通过读取目标节点路由接口来推断复制完成，因为该请求可能被转发回负责节点。
- 运行: `npm run test:warehouse -- replica-generation.spec.ts --retries=0`
- 环境说明:没有显式配置上述双节点隔离变量时用例会跳过。单节点本地源码模式不能作为副本收敛证据。generation 合并、损坏 delta 后全量重建和接管水位由 Warehouse 的 HTTP 集成测试覆盖。
