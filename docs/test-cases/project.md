# 项目管理 Project(夜莺 YeYing / DooTask)— 端到端测试用例

> 测试人员视角整理的**应有** E2E 用例清单,作为实现依据。
> 状态说明:✅ 已实现(链接到 spec) / 🧪 已编写待整页执行（计入已实现） / ⬜ 待实现。
> 服务地址由 `PROJECT_BASE_URL` 指定。自动化配置和交付关卡用例使用可注册临时账号的隔离实例。
> 说明:后端为 Laravel/LaravelS + Vue2 单页应用;API 统一响应信封 `{ret, msg, data}`,`ret=1` 成功、`ret=0` 业务错误、`ret=-1` 未登录/身份失效;登录 token 位于 `data.token`,后续请求以请求头 `token`(或 `dootask-token`)回传。
> 说明:一条逻辑用例可能对应多个 spec;"已实现"以逻辑用例是否被现有 spec 覆盖为准,而非 spec 中的 test 块数量。覆盖表按下方用例登记统计，实际通过情况以对应批次为准。
> 最后更新为 2027-01-02

## 覆盖总览

| 模块 | 用例数 | 已实现 | 待实现 |
| --- | --- | --- | --- |
| 一、鉴权与会话守卫 | 20 | 20 | 0 |
| 二、仪表盘 | 11 | 11 | 0 |
| 三、导航与 SPA 布局 | 7 | 7 | 0 |
| 四、项目管理 | 15 | 15 | 0 |
| 五、任务列表(看板列) | 7 | 7 | 0 |
| 六、任务管理 | 17 | 17 | 0 |
| 七、工作流与状态流转 | 10 | 10 | 0 |
| 八、项目成员与权限 | 7 | 7 | 0 |
| 九、任务标签与日志 | 5 | 5 | 0 |
| 十、文件管理(文件柜) | 12 | 12 | 0 |
| 十一、消息与对话 | 5 | 5 | 0 |
| 十二、工作汇报 | 4 | 4 | 0 |
| 十三、个人设置与账号安全 | 7 | 7 | 0 |
| 十四、自动化访问令牌 | 7 | 7 | 0 |
| 十五、团队/会员管理(管理员) | 9 | 9 | 0 |
| 十六、搜索 | 4 | 4 | 0 |
| 十七、系统、健康与错误异常 | 6 | 6 | 0 |
| 十八、Agent 协作与自动化配置 | 29 | 29 | 0 |
| **合计** | **182** | **182** | **0** |

---

## 一、鉴权与会话守卫

### PJ-001 登录页正常渲染(冒烟)
- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/smoke.spec.ts;products/project/tests/user-flow.spec.ts
- 前置条件:服务在 20833 可用
- 步骤:
  1. 访问 `/`
  2. 观察页面 body 文本
- 预期结果:落地(登录)页正常渲染,body 有非空可见内容,冒烟通过

### PJ-002 登录页暴露账号/邮箱输入框
- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/smoke.spec.ts
- 前置条件:服务可用
- 步骤:
  1. 访问 `/`
  2. 定位 text/email/account 类输入框
- 预期结果:至少一个账号/邮箱输入框可见,支持后续输入

### PJ-003 落地页可发现登录/交互控件
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/user-flow.spec.ts
- 前置条件:服务可用
- 步骤:
  1. 访问 `/`
  2. 统计 input/button/a/[role] 控件
- 预期结果:存在可交互的登录/连接入口(输入框、按钮或链接),数量 > 0

### PJ-004 导航呈现至少一个入口
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/user-flow.spec.ts
- 前置条件:服务可用
- 步骤:
  1. 访问 `/`
  2. 统计 `a[href]`、`[role=link]`、`[role=menuitem]`
- 预期结果:页面至少呈现一个可导航入口(DOM 已挂载)

### PJ-005 邮箱+密码登录成功签发 token
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:存在账号 PROJECT_USER/PROJECT_PASS
- 步骤:
  1. `GET/POST api/users/login`,`type=login`,提交 `email`、`password`
- 预期结果:`ret=1` `登录成功`,`data` 为用户对象且含 `data.token`(不回显 password/encrypt)

### PJ-006 错误密码登录被拒且触发验证码
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:存在账号,该邮箱当前未强制验证码
- 步骤:
  1. `api/users/login` 提交正确 email + 错误 password
  2. 再次 `api/users/login/needcode` 查询该邮箱
- 预期结果:第 1 步 `ret=0` `帐号或密码错误`,`data.code` 变为 `need`;第 2 步返回需要验证码(后续该邮箱登录必须带 `code`)

### PJ-007 账号/密码超 32 位被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:无
- 步骤:
  1. `api/users/login` 提交长度 > 32 的 email 或 password
- 预期结果:`ret=0`,登录返回 `帐号或密码错误`(注册路径返回 `账号密码最多可输入32位字符`)

### PJ-008 login/needcode 反映验证码要求
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:无
- 步骤:
  1. `api/users/login/needcode` 传入未触发过失败的 email
  2. 再对已失败过的 email 查询
- 预期结果:正常邮箱 `ret=0`(`no` 无需验证码);失败过的邮箱 `ret=1`(`need` 需要验证码)

### PJ-009 codejson 返回图形验证码
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p2.spec.ts
- 前置条件:无
- 步骤:
  1. `GET api/users/login/codejson`
- 预期结果:`ret=1`,`data` 含 base64 图片(`img`)与 `key`,可用作登录的 `code_key`

### PJ-010 注册(type=reg)创建账号
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:系统开放注册(`reg=open`)
- 步骤:
  1. `api/users/login`,`type=reg`,提交唯一 email + password
- 预期结果:开放邮箱验证时 `ret=0` 且 `data.code=email`(`注册成功，请验证邮箱后登录`);否则 `ret=1` `注册成功` 并直接签发 token

### PJ-011 注册关闭/需邀请码校验
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/admin.spec.ts
- 前置条件:源码模式隔离实例及获授权的测试成员。分别配置 `reg=close` 与 `reg=invite`
- 步骤:
  1. `reg=close` 时提交注册
  2. `reg=invite` 时提交空/错误 `invite`
- 预期结果:分别返回 `ret=0` `未开放注册` 与 `请输入正确的邀请码`

### PJ-012 未带 token 访问受保护接口返回 ret=-1
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:无
- 步骤:
  1. 不带任何 token 请求 `GET api/users/info`
- 预期结果:HTTP 200,信封 `ret=-1`,`msg` 为 `请登录后继续...`

### PJ-013 非法/过期 token 访问返回身份失效
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:无
- 步骤:
  1. 携带伪造/过期的请求头 `token: xxx` 请求 `GET api/users/info`
- 预期结果:HTTP 200,`ret=-1`,`msg` 为 `身份已失效,请重新登录`

### PJ-014 token/expire 查询过期时间
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:已登录持有有效 token
- 步骤:
  1. `GET api/users/token/expire`
- 预期结果:`ret=1`,`data` 含 `expired_at`、`remaining_seconds`、`expired`、`server_time`

### PJ-015 token/expire refresh 临近过期时轮换
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p2.spec.ts (仅断言充足有效期/不轮换分支;临近过期轮换需 DB 时钟不可强制)
- 前置条件:token 剩余有效期低于总时长 1/3(或构造该场景)
- 步骤:
  1. `GET api/users/token/expire?refresh=1`
- 预期结果:`ret=1`,`data.token` 返回新 token;剩余充足时不返回新 token

### PJ-016 logout 退出登录使会话失效
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/users/logout`
  2. 用旧 token 再请求 `api/users/info`
- 预期结果:退出 `ret=1` `退出成功`;旧 token 再访问返回 `ret=-1`

### PJ-017 登录页切换到注册显示确认密码/邀请码
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:登录页可用
- 步骤:
  1. 点击"注册帐号"切到 `loginType=reg`
  2. 观察表单
- 预期结果:出现"确认密码"输入框;当系统需要邀请码时出现邀请码输入框

### PJ-021 passport 登录会话创建(未配置降级)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p1.spec.ts
- 前置条件:通行证 Node 服务未配置(默认环境)
- 步骤:
  1. `POST api/passport/login/session`
- 预期结果:未配置时 `ret=0` `data.code=passport_not_configured`;配置后 `ret=1` 返回 `session_id`、`qrcode_url`、`status=pending`

### PJ-022 passport 登录状态轮询
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-session-p2.spec.ts (断言空/过期分支;真实待确认态需线下扫码通行证)
- 前置条件:已创建通行证会话
- 步骤:
  1. `GET api/passport/login/status?session_id=<id>`
- 预期结果:待确认时 `ret=1` `data.status=pending`;过期 `data.code=expired`;确认后 `data.status=approved` 且含 `token`

### PJ-142 首次 Wallet Identity 登录创建 Project 账号并在重复登录时复用
- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/project/tests/wallet-identity-login.spec.ts
- 前置条件:Tester 本地源码模式已启动隔离 Project、Node、Mailpit 和真实 Wallet 扩展；Project 与 Node 均使用回环地址。测试使用随机钱包身份、账号、邮箱和用户名。
- 步骤:
  1. 在真实 Wallet 扩展中创建钱包和 Wallet Identity。
  2. 通过本地 Node 完成钱包地址绑定，并经 Mailpit 完成邮箱、用户名和头像凭证验证。
  3. 通过真实 Wallet Identity presentation 调用 Project 的 `identity/login/session` 和 `identity/login/verify`。
  4. 使用同一 DID 和钱包地址再次创建登录会话并完成 presentation 登录。
- 预期结果:首次登录返回 Project token 并自动创建账号，返回的 DID 和钱包地址与 presentation 一致；能够查询到钱包绑定；重复登录成功且复用首次登录的 `userid`。该用例禁止连接生产 Node 或真实邮箱，核心凭证链路不使用 stub。

---

## 二、仪表盘

### PJ-023 登录后进入仪表盘并显示任务统计
- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/dashboard-ui.spec.ts
- 前置条件:已登录会话
- 步骤:
  1. 登录后进入 `/manage/dashboard`
  2. 观察任务统计区
- 预期结果:渲染"仪表盘"标题与"你当前的任务统计数据",三类计数正常加载

### PJ-302-004 Agent 工作台布局和默认分类
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — `products/project/tests/dashboard-ui.spec.ts`
- 前置条件:Tester 创建隔离用户、自动化项目和任务，并通过真实执行接口将任务置为运行中
- 步骤:
  1. 创建项目、任务、排队执行记录和项目受限的自动化令牌
  2. 使用真实签名领取运行记录，再通过浏览器登录项目负责人账号
  3. 查看个人任务统计下方的 Agent 工作台，并切换任务分类
- 预期结果:工作台与任务统计内容同宽，显示用途说明，并默认选择有任务的「Agent 执行中」分类

### PJ-302-005 无自动化事项时隐藏 Agent 工作台
- 优先级:P2
- 类型:E2E
- 状态:✅ 已实现 — `products/project/tests/dashboard-ui.spec.ts`
- 前置条件:已登录，当前用户没有可见自动化任务和待审核配置
- 步骤:
  1. 登录后打开仪表盘
- 预期结果:不显示空的 Agent 工作台，首页直接呈现个人任务统计

### PJ-302-006 请求进行中切换工作台分类仍显示最新结果
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — `products/project/tests/dashboard-ui.spec.ts`
- 前置条件:已登录；工作台接口响应由浏览器测试分别延迟和返回分类结果
- 步骤:
  1. 打开仪表盘，确认工作台首个分类内容出现
  2. 在「需要我审核」分类请求仍未返回时，立即切换到「等待与异常」
  3. 释放先前的审核分类响应并等待工作台加载完成
- 预期结果:工作台保留最新选择的「等待与异常」分类，并显示该分类对应事项。较早的响应不会覆盖当前分类，也不会丢弃后续筛选请求

### PJ-302-007 工作台标明待审核关卡类型
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — `products/project/tests/dashboard-ui.spec.ts`
- 前置条件:已登录；当前用户有待审核的方案、部署或最终验收关卡
- 步骤:
  1. 登录后打开仪表盘
  2. 查看 Agent 工作台中待审核任务
- 预期结果:任务行直接标出方案评审、部署确认或最终验收，审核人无需先打开任务才能区分待办类型

### PJ-024 仪表盘展示今日到期/超期/待办三类计数
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:已登录
- 步骤:
  1. 观察仪表盘顶部计数块
- 预期结果:显示"今日到期""超期任务""待办"三块,数字与 `today_count/overdue_count/todo_count` 一致

### PJ-025 仪表盘欢迎语显示用户昵称
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:已登录
- 步骤:
  1. 观察欢迎语
- 预期结果:显示"欢迎您,<昵称>"(或系统自定义欢迎语,含当前用户昵称)

### PJ-026 仪表盘搜索快捷入口
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/ui-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. 点击仪表盘"搜索"入口(快捷键 Cmd/Ctrl+F)
- 预期结果:弹出全局搜索,可输入关键词

### PJ-027 仪表盘任务分组点击滚动定位
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 先创建一条属于当前用户的待完成任务，在仪表盘收起「待完成任务」分组，确认任务已离开可视区域。
- 点击「待完成任务」统计卡片，应展开分组，并使刚创建的任务进入可视区域。

### PJ-028 user/tasks 返回我参与的任务
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:已登录且参与若干任务
- 步骤:
  1. `GET api/project/user/tasks`(仪表盘数据源)
- 预期结果:`ret=1`,返回我负责/协助的任务列表,含到期与完成状态字段

### PJ-029 user/counts 返回项目/任务数量
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/project/user/counts`
- 预期结果:`ret=1`,返回参与的项目/任务数量统计

---

## 三、导航与 SPA 布局

### PJ-030 侧栏渲染五个主入口
- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-ui.spec.ts
- 前置条件:已登录进入 `/manage`
- 步骤:
  1. 观察左侧基础菜单
- 预期结果:依次渲染"仪表盘/日历/消息/文件/应用"五个主入口

### PJ-031 点击侧栏各入口在 SPA 内原地切换且高亮
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:已登录
- 步骤:
  1. 依次点击日历、消息、文件、应用
- 预期结果:主区域在 SPA 内原地切换对应视图,当前项高亮(active),无整页跳转

### PJ-032 侧栏项目列表渲染并可进入项目
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:已登录且至少有一个项目
- 步骤:
  1. 在侧栏项目列表点击某项目
- 预期结果:进入 `/manage/project/:projectId`,加载该项目面板

### PJ-033 未读消息/超期任务角标显示
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/ui-p2.spec.ts
- 前置条件:存在未读消息或超期任务
- 步骤:
  1. 观察"仪表盘""消息""应用"入口角标
- 预期结果:超期任务/今日/待办及未读消息以 Badge 形式显示数量或红点

### PJ-034 主菜单下拉展现设置/团队管理/工作报告
- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:已登录(团队管理项需管理员)
- 步骤:
  1. 点击顶部标题打开主菜单下拉
- 预期结果:展现"团队管理""工作报告""导出任务统计"等入口,管理员可见管理项

### PJ-035 访问未知路由渲染 404 页面
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/ui-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. 访问一个不存在的前端路由
- 预期结果:渲染 404 页面(`pages/404.vue`),不白屏

### PJ-036 未登录访问 /manage 跳转登录
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/dashboard-nav.spec.ts
- 前置条件:清空会话
- 步骤:
  1. 直接访问 `/manage/dashboard`
- 预期结果:被守卫拦截,重定向到登录页(或渲染登录入口)

---

## 四、项目管理

### PJ-037 创建项目返回项目与默认列表
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:已登录且有建项目权限
- 步骤:
  1. `api/project/add` 提交 `name`(2-32 字)、可选 `columns`、`flow`
- 预期结果:`ret=1` `添加成功`,返回项目;创建者为负责人,按 `columns` 建列表,`flow=open` 时预置 5 个默认流程状态

### PJ-038 项目名称少于2字/超32字被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:已登录
- 步骤:
  1. `api/project/add` 提交 1 字或 33 字 name
- 预期结果:`ret=0`,分别 `项目名称不可以少于2个字` / `项目名称最多只能设置32个字`

### PJ-039 获取项目列表含任务统计
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/project/lists`
- 预期结果:`ret=1`,分页返回项目,含 `owner`、`task_num`、`task_complete`、`task_percent` 等统计字段

### PJ-040 获取单个项目信息
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:已登录且是某项目成员
- 步骤:
  1. `GET api/project/one?project_id=<id>`
- 预期结果:`ret=1`,返回项目详情与 `project_user[]`;非成员/不存在返回 `ret=0` `项目不存在或不在成员列表内`

### PJ-041 修改项目(负责人权限)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:以项目负责人登录
- 步骤:
  1. `api/project/update` 提交 `project_id` + 新 `name`/`desc`
- 预期结果:`ret=1` `修改成功`,返回更新后项目,并写入变更日志

### PJ-042 非负责人修改项目被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:以普通成员登录
- 步骤:
  1. `api/project/update` 修改他人项目
- 预期结果:`ret=0` `仅限项目负责人操作`

### PJ-043 归档项目与恢复
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:以负责人登录
- 步骤:
  1. `api/project/archived?project_id=<id>&type=add`
  2. `api/project/archived?project_id=<id>&type=recovery`
- 预期结果:归档 `ret=1` `操作成功`,`archived_at` 被设置;恢复后项目回到未归档列表

### PJ-044 删除项目(仅负责人)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:以负责人登录(deputy 不可)
- 步骤:
  1. `api/project/remove?project_id=<id>`
- 预期结果:负责人 `ret=1` `删除成功`;非负责人 `ret=0` `仅限项目负责人操作`

### PJ-045 退出项目(负责人禁止)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:分别以普通成员、负责人登录
- 步骤:
  1. `api/project/exit?project_id=<id>`
- 预期结果:成员 `ret=1` `退出成功`;负责人 `ret=0` `禁止项目负责人操作`

### PJ-046 移交项目负责人
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-p2.spec.ts
- 前置条件:以负责人登录,目标为项目成员
- 步骤:
  1. `api/project/transfer?project_id=<id>&owner_userid=<uid>`
- 预期结果:`ret=1` `移交成功`;目标不存在返回 `成员不存在`

### PJ-047 项目置顶/取消置顶
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-p2.spec.ts
- 前置条件:已登录且是成员
- 步骤:
  1. `api/project/top?project_id=<id>` 连调两次
- 预期结果:`ret=1`,`data.top_at` 在有值/为空间切换(仅影响当前用户)

### PJ-048 项目列表排序
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-p2.spec.ts
- 前置条件:已登录且有多个项目
- 步骤:
  1. `POST api/project/user/sort` 提交 `list` 为项目 id 数组
- 预期结果:`ret=1` `排序已保存`;非数组返回 `参数错误`

### PJ-049 生成邀请链接并通过邀请加入
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-crud.spec.ts
- 前置条件:功能已开放,负责人生成邀请,另一账号加入
- 步骤:
  1. 负责人 `api/project/invite?project_id=<id>` 取 `code`
  2. B 账号 `api/project/invite/info?code=<code>` 查看
  3. B 账号 `api/project/invite/join?code=<code>`
- 预期结果:info 返回项目;join `ret=1` `加入成功`(重复加入 `已加入`);功能关闭返回 `未开放此功能`

### PJ-050 UI 新建项目走完创建向导
- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/project-ui.spec.ts
- 前置条件:已登录，真实 AI Assistant 已就绪并配置可用的真实模型
- 步骤:
  1. 点击新建项目并填写项目目标
  2. 提交后读取创建接口返回的项目 ID 与名称
  3. 读取已保存的配置版本，核对原始目标、生成名称、验收条件、AI 来源和请求配置模型标识
  4. 核对每次成功模型响应的关联编号、usage 来源和响应模型标识。未返回或无法识别 Token 字段时用量应为空，并区分来源
  5. 确认配置 provenance 中不含供应商费用或原始响应内容
  6. 等待界面进入该项目面板
- 预期结果:真实 AI 项目生成接口创建项目并保存配置。每个成功模型响应的记录与请求次数对应，未知用量不会伪装为零，返回的项目名称出现在侧栏，浏览器进入对应项目面板
- 失败诊断会保留原创建失败。若响应包含 `failure_diagnostics`，报告最多导出三次尝试的受限审计 ID、阶段、错误码、请求编号、请求配置模型和 HTTP 状态，并以同一测试用户查询本人创建失败列表核对审计 ID。查询限时五秒，不读取其他用户记录、不调用模型、不增加生成重试。缺少诊断、查询不可用或未匹配记录时分别标记，供应商原始错误、提示词和凭据不会进入摘要。
- 诊断 helper 的独立回归可运行 `node --import tsx --test scripts/tests/project-ai-failure.test.ts`。它验证白名单和关联逻辑，不代表真实浏览器或模型链路已通过。

### PJ-051 UI 项目面板加载看板视图
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/project-ui-p1.spec.ts
- 前置条件:已存在项目
- 步骤:
  1. 进入某项目
- 预期结果:加载看板面板(ProjectPanel),显示任务列表列与"添加任务""添加列表"入口

---

## 五、任务列表(看板列)

### PJ-052 添加任务列表
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:成员且具 `task_list_add` 权限
- 步骤:
  1. `api/project/column/add?project_id=<id>&name=<name>`
- 预期结果:`ret=1` `添加成功`,返回列(含空 `project_task` 与自动 `sort`)

### PJ-053 空列表名被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/columns.spec.ts
- 前置条件:有权限
- 步骤:
  1. `api/project/column/add` 提交空 name
- 预期结果:`ret=0` `列表名称不能为空`;超 50 个列时返回 `项目列表最多不能超过50个`

### PJ-054 修改列表名称/颜色
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/columns.spec.ts
- 前置条件:具 `task_list_update` 权限
- 步骤:
  1. `api/project/column/update?column_id=<id>&name=<新名>&color=<色>`
- 预期结果:`ret=1` `修改成功`;不存在返回 `列表不存在`

### PJ-055 删除列表(权限)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/columns.spec.ts
- 前置条件:具 `task_list_remove` 权限(默认仅负责人)
- 步骤:
  1. `api/project/column/remove?column_id=<id>`
- 预期结果:`ret=1` `删除成功`;无权限返回"仅限…操作";不存在返回 `列表不存在`

### PJ-056 获取任务列表(column/lists)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/columns.spec.ts
- 前置条件:已登录且是成员
- 步骤:
  1. `GET api/project/column/lists?project_id=<id>`
- 预期结果:`ret=1`,按 `sort,id` 分页返回列表

### PJ-057 列表排序(sort only_column)
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-p2.spec.ts
- 前置条件:具 `task_list_sort` 权限
- 步骤:
  1. `POST api/project/sort` 传 `project_id`、`sort`(JSON)、`only_column=1`
- 预期结果:`ret=1` `调整成功`,列顺序更新

### PJ-058 UI 看板"添加列表"创建列
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/project-ui-p1.spec.ts
- 前置条件:进入项目面板
- 步骤:
  1. 点击"添加列表",输入名称回车
- 预期结果:新列出现在看板末尾

---

## 六、任务管理

### PJ-059 添加任务返回任务详情
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:成员且具 `task_add` 权限
- 步骤:
  1. `api/project/task/add` 提交 `project_id`、`column_id`(id 或名)、`name`,可选 `times`、`owner[]`
- 预期结果:`ret=1` `添加成功`,返回完整任务(列不存在按名自动创建返回 `new_column`)

### PJ-060 任务描述为空/超长被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:有权限
- 步骤:
  1. 提交空 name 或 >255 字 name
- 预期结果:`ret=0`,`任务描述不能为空` / `任务描述最多只能设置255个字`

### PJ-061 获取任务列表(过滤/分页)
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/project/task/lists?project_id=<id>&keys[status]=uncompleted`
- 预期结果:`ret=1`,返回任务并含 `percent`、`sub_num`、`today`、`overdue` 等计算字段,受可见性约束

### PJ-062 获取单个任务信息
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:对任务有可见权限
- 步骤:
  1. `GET api/project/task/one?task_id=<id>`
- 预期结果:`ret=1`,返回任务 + `project_name`、`column_name`

### PJ-063 无权限查看任务返回无任务权限
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:任务受限可见,当前用户非负责人/参与人
- 步骤:
  1. `GET api/project/task/one?task_id=<id>`
- 预期结果:`ret=0` `无任务权限`,`data` 含 `{task_id, force:1}`

### PJ-064 添加子任务(继承父任务)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:父任务未完成,具 `task_add` 权限
- 步骤:
  1. `api/project/task/addsub?task_id=<父>&name=<子任务>`
- 预期结果:`ret=1` `添加成功`,子任务继承父任务列/时间/可见性

### PJ-065 主任务已完成禁止加子任务
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:父任务已完成
- 步骤:
  1. `api/project/task/addsub` 添加子任务
- 预期结果:`ret=0` `主任务已完成无法添加子任务`;子任务超 50 返回 `每个任务的子任务最多不能超过50个`

### PJ-066 修改任务(名称/负责人/时间)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:具 `task_update`/`task_time` 权限
- 步骤:
  1. `POST api/project/task/update` 提交 `task_id` + `name`/`owner[]`/`times`
- 预期结果:`ret=1` `修改成功`;负责人/协助人超 10 分别返回 `任务负责人最多不能超过10个`/`任务协助人员最多不能超过10个`

### PJ-067 完成任务与取消完成
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:具 `task_status` 权限,任务无多重开始/结束状态
- 步骤:
  1. `POST api/project/task/update` 传 `complete_at=<时间>` 完成
  2. 再传 `complete_at=false` 取消完成
- 预期结果:分别置为完成/未完成;存在多个结束状态时返回 `存在多个结束状态，请选择要使用的状态`(附 `flow_items[]`)

### PJ-068 任务移动到其它列表/项目
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:具 `task_move` 权限,客户端版本 ≥0.42.0
- 步骤:
  1. `GET api/project/task/move` 传 `task_id`、目标 `project_id`/`column_id`、`flow_item_id`
- 预期结果:`ret=1` `移动成功`;目标列不存在 `列表不存在`;有流程未选状态 `请选择移动后状态`

### PJ-069 复制任务到目标项目
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-p2.spec.ts
- 前置条件:源具 `task_move`、目标具 `task_add`
- 步骤:
  1. `POST api/project/task/copy` 指定目标 `project_id`/`column_id`
- 预期结果:`ret=1` `复制成功`,复制内容/文件/标签/子任务

### PJ-070 归档任务与恢复
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:主任务,具 `task_archived` 权限
- 步骤:
  1. `api/project/task/archived?task_id=<id>&type=add`
  2. `...&type=recovery`
- 预期结果:`ret=1` `操作成功`;子任务返回 `子任务不支持此功能`

### PJ-071 删除任务与恢复
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-crud.spec.ts
- 前置条件:具 `task_remove` 权限
- 步骤:
  1. `api/project/task/remove?task_id=<id>&type=delete`
  2. `...&type=recovery`
- 预期结果:删除 `ret=1` `删除成功`;恢复 `操作成功`

### PJ-072 创建/获取任务聊天室
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-p2.spec.ts
- 前置条件:主任务
- 步骤:
  1. `GET api/project/task/dialog?task_id=<id>`
- 预期结果:`ret=1`,返回 `dialog_id`;子任务返回 `子任务不支持此功能`

### PJ-073 任务负责人/协助人超 10 个被拒
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tasks-p2.spec.ts
- 前置条件:具修改权限
- 步骤:
  1. `task/update` 提交 11 个 `owner[]`
- 预期结果:`ret=0` `任务负责人最多不能超过10个`

### PJ-074 UI 新建任务出现在看板列
- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/project-ui.spec.ts
- 前置条件:进入项目面板
- 步骤:
  1. 点击"添加任务",填写任务名提交
- 预期结果:新任务卡片出现在对应列表列

### PJ-075 UI 勾选完成任务并归档
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/project-ui-p1.spec.ts
- 前置条件:存在未完成任务
- 步骤:
  1. 在任务卡上点击"完成"
  2. 对该任务执行"归档"
- 预期结果:任务标记完成,随后从活动看板移除进入归档

---

## 七、工作流与状态流转

### PJ-076 获取任务工作流可流转状态
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:项目已启用工作流
- 步骤:
  1. `GET api/project/task/flow?task_id=<id>`
- 预期结果:`ret=1`,返回当前 `flow_item_id` 与全部工作流状态；每个状态含自己的 `turns[]` 目标状态 ID 列表。当前任务允许流转到的状态由当前状态的 `turns[]` 确定。

### PJ-077 通过 flow_item_id 流转任务状态
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:具 `task_status` 权限,存在合法流转目标
- 步骤:
  1. 使用 `task/flow` 返回的当前状态及其 `turns[]`，逐步选择允许的目标状态。
  2. `POST api/project/task/update` 传 `task_id` + 当前状态允许的目标 `flow_item_id`。
- 预期结果:`ret=1` `修改成功`;流向 `status=end` 的状态自动置 `complete_at=now`

### PJ-078 非法状态流转被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/workflow.spec.ts
- 前置条件:目标状态不在当前状态 `turns` 允许列表
- 步骤:
  1. `task/update` 传入非法 `flow_item_id`
- 预期结果:`ret=0` `当前状态[X]不可流转到[Y]`;相同状态返回 `任务状态未发生改变`

### PJ-079 多个结束状态需选择
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/workflow.spec.ts
- 前置条件:项目存在多个结束状态
- 步骤:
  1. `task/update` 仅传 `complete_at`
- 预期结果:`ret=0` `存在多个结束状态，请选择要使用的状态`,返回 `flow_items[]` 供选择

### PJ-080 保存工作流(至少一开始一结束)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/workflow.spec.ts
- 前置条件:以负责人登录
- 步骤:
  1. `POST api/project/flow/save` 提交 `flows[]`
- 预期结果:合法 `ret=1` `保存成功`;缺开始/结束返回 `至少需要1个开始状态`/`至少需要1个结束状态`;超 10 返回 `流程状态最多不能超过10个`

### PJ-081 删除工作流
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-p2.spec.ts
- 前置条件:以负责人登录
- 步骤:
  1. `GET api/project/flow/delete?project_id=<id>`
- 预期结果:`ret=1` `删除成功`,项目流程清空

### PJ-082 状态负责人限制流转
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/workflow.spec.ts
- 前置条件:某状态设置了 `userlimit`+`userids`,当前用户不在其中
- 步骤:
  1. 非授权用户尝试流转到该状态
- 预期结果:`ret=0` `当前状态[X]仅限状态负责人或项目负责人修改`

### PJ-157-001 完整模板初始化并持久化
- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-delivery-workflow.spec.ts
- 前置条件:隔离 Project 环境已部署项目模板与关卡迁移；注册独立项目负责人账号。
- 步骤:
  1. 使用 `template_id=continuous` 创建项目。
  2. 从 `project/one` 重新读取项目模板快照，从 `flow/list` 读取工作流，从 `task/template_list` 读取任务模板。
  3. 清理阶段删除本用例创建的项目。
- 预期结果:项目保存持续维护模板快照，初始化六个有向状态及一个默认交付任务描述模板；接口重新读取后数据一致。

### PJ-157-002 关卡权限、修订与状态门禁
- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-delivery-workflow.spec.ts
- 前置条件:隔离 Project 环境已部署关卡迁移；使用项目负责人、指定确认人和另一项目成员三个独立账号。
- 步骤:
  1. 创建持续维护项目及任务，由负责人配置方案评审确认人。
  2. 验证方案未通过时不能开始，也不能跨项目移动到执行状态；非指定成员不能确认；旧修订不能覆盖新结论。
  3. 方案通过后推进到待验收，验证部署和验收关卡分别阻止成功结束。
  4. 通过两项关卡并完成任务，清理项目。
- 预期结果:仅指定确认人或项目负责人可记录证据结论；当前修订关卡通过后才允许对应状态流转，正常流程完成后写入 `complete_at`。

### PJ-157-003 重开任务后重新确认部署与验收
- 优先级:P1
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-delivery-workflow.spec.ts
- 前置条件:隔离 Project 环境已部署关卡迁移；项目中有方案、部署和验收关卡且均已通过的任务。
- 步骤:
  1. 按合法状态路径完成任务，再由负责人重新打开。
  2. 从关卡列表接口重新读取当前记录。
  3. 清理阶段删除本用例创建的项目。
- 预期结果:方案评审仍为已通过，部署确认和最终验收变为待确认，旧证据保留在任务日志中。

执行记录（2026-12-04）：Playwright 用例清单、目标 spec ESLint 与 TypeScript 诊断检查已完成。E2E 未进入断言阶段，本地 Project 服务连接被拒绝；待包含本次迁移的隔离环境可访问后重跑。

---

## 八、项目成员与权限

### PJ-083 修改项目成员列表
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-task-api.spec.ts
- 前置条件:以负责人/管理员登录
- 步骤:
  1. `POST api/project/user` 提交 `project_id` + 最终 `userid[]`
- 预期结果:`ret=1` `修改成功`,新增/移除成员按差异生效

### PJ-084 成员列表必须含负责人
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/members-perms.spec.ts
- 前置条件:以负责人登录
- 步骤:
  1. `POST api/project/user` 提交不含负责人的 `userid[]`
- 预期结果:`ret=0` `项目成员列表必须包含项目负责人`

### PJ-085 任命/罢免项目管理员(仅负责人)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/members-perms.spec.ts
- 前置条件:以负责人登录,目标为成员
- 步骤:
  1. `POST api/project/adddeputy` 任命
  2. `POST api/project/deldeputy` 罢免
- 预期结果:分别 `ret=1` `任命成功`/`罢免成功`;非成员任命返回 `该用户不是项目成员`

### PJ-086 成员数超 100 被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/members-perms.spec.ts
- 前置条件:以负责人登录
- 步骤:
  1. `POST api/project/user` 提交 >100 个 userid
- 预期结果:`ret=0` `项目人数最多100个`

### PJ-087 获取项目权限设置
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/members-perms.spec.ts
- 前置条件:成员
- 步骤:
  1. `GET api/project/permission?project_id=<id>`
- 预期结果:`ret=1`,返回各操作对应的角色 id 数组(默认权限自动初始化)

### PJ-088 更新项目权限设置
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/members-perms.spec.ts
- 前置条件:成员
- 步骤:
  1. `api/project/permission/update` 提交各权限键的角色数组(如 `task_add=[1,2]`)
- 预期结果:`ret=1`,返回合并后权限;非成员返回 `项目不存在`

### PJ-089 部门只读视角查看项目
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/admin.spec.ts
- 前置条件:源码模式隔离实例及获授权的测试成员。部门负责人对下属部门项目开放只读视角
- 步骤:
  1. 以部门负责人 `api/project/one`/`column/lists` 读取
- 预期结果:可只读查看,写操作仍被 `userProject` 拦截

---

## 九、任务标签与日志

### PJ-090 创建/更新任务标签
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/labels-logs.spec.ts
- 前置条件:成员
- 步骤:
  1. `POST api/project/tag/save` 提交 `project_id`、`name`、`color`(id=0 创建)
- 预期结果:`ret=1` `保存成功`,重命名/改色会同步到已打标任务

### PJ-091 标签名/颜色必填校验
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/labels-logs.spec.ts
- 前置条件:成员
- 步骤:
  1. `tag/save` 缺 name 或 color
- 预期结果:`ret=0`,`请输入标签名称` / `请选择标签颜色`;缺 project_id 返回 `参数错误`

### PJ-092 标签数超 100 被拒
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/project-p2.spec.ts
- 前置条件:项目已有 100 个标签
- 步骤:
  1. `tag/save` 创建第 101 个
- 预期结果:`ret=0` `每个项目最多添加100个标签`;重名返回 `标签已存在`

### PJ-093 删除标签(权限)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/labels-logs.spec.ts
- 前置条件:标签创建者或负责人
- 步骤:
  1. `GET api/project/tag/delete?id=<id>`
- 预期结果:`ret=1` `删除成功`;非创建者/负责人返回 `没有权限删除标签`

### PJ-094 获取项目/任务操作日志
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/labels-logs.spec.ts
- 前置条件:成员
- 步骤:
  1. `GET api/project/log/lists?project_id=<id>`(或 `task_id`)
- 预期结果:`ret=1`,分页返回操作日志(最新在前,含 `detail`、`time`、`record.change[]`)

---

## 十、文件管理(文件柜)

### PJ-095 获取文件列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/file/lists`
- 预期结果:`ret=1`,返回文件/文件夹列表

### PJ-096 新建文件/文件夹
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files.spec.ts
- 前置条件:已登录
- 步骤:
  1. `api/file/add` 提交名称与类型(folder/document 等)
- 预期结果:`ret=1`,返回新建文件(夹)

### PJ-097 复制/移动文件
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files.spec.ts
- 前置条件:已存在文件
- 步骤:
  1. `api/file/copy` 复制
  2. `api/file/move` 移动到目标目录
- 预期结果:均 `ret=1`,目标位置出现文件

### PJ-098 删除文件
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files.spec.ts
- 前置条件:已存在文件
- 步骤:
  1. `api/file/remove` 删除
- 预期结果:`ret=1`,文件从列表移除

### PJ-099 保存与获取文件内容
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files-p2.spec.ts
- 前置条件:已存在文档文件
- 步骤:
  1. `api/file/content/save` 保存内容
  2. `api/file/content` 读取
- 预期结果:保存成功,读取内容与保存一致

### PJ-100 文件共享设置与退出共享
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files-p2.spec.ts
- 前置条件:已存在文件
- 步骤:
  1. `api/file/share/update` 设置共享成员/权限
  2. `api/file/share/out` 退出共享
- 预期结果:共享设置生效;退出后不再共享

### PJ-101 分片上传 init/chunk/merge
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/files.spec.ts
- 前置条件:已登录
- 步骤:
  1. `POST api/upload/init` 启动会话
  2. `POST api/upload/chunk` 上传分片
  3. `POST api/upload/merge` 合并入库
- 预期结果:各步 `ret=1`,合并后文件可访问;`api/upload/cancel` 可取消会话

### PJ-102 UI 文件页上传下载文件
- 优先级:P1
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/project-ui-p1.spec.ts
- 前置条件:已登录进入文件页
- 步骤:
  1. 上传一个文件
  2. 下载并校验
- 预期结果:上传成功出现在列表,下载内容与上传一致

### PJ-OFFICE-001 Word 编辑、回写和重开
- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/project/tests/onlyoffice.spec.ts
- 前置条件:显式开启 `PROJECT_ONLYOFFICE_E2E=1`。本地隔离 Project、临时 Warehouse S3 和真实 ONLYOFFICE 双向可达，使用测试数据库与专用 Warehouse 路径凭据，详见[服务依赖](../integrations/project-dependency-map.md#project-在线文档)。
- 步骤:
  1. 在登录页登录，通过文件接口新建 docx，记录初始历史版本。
  2. 在浏览器中打开文件并用键盘写入唯一标记，等待编辑器确认变更，关闭页面。
  3. 等待回调新增版本，从 Project 下载，校验压缩包及正文，重开文件并以只读模式查看历史版本。
- 预期结果:下载的 docx 包含输入标记，大小与历史记录一致，重开和历史预览均加载成功，版本只增加一条。用例结束清理文件。

### PJ-OFFICE-002 Excel 编辑、回写和重开
- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/project/tests/onlyoffice.spec.ts
- 前置条件:显式开启 `PROJECT_ONLYOFFICE_E2E=1`。本地隔离 Project、临时 Warehouse S3 和真实 ONLYOFFICE 双向可达，使用测试数据库与专用 Warehouse 路径凭据，详见[服务依赖](../integrations/project-dependency-map.md#project-在线文档)。
- 步骤:
  1. 在登录页登录，通过文件接口新建 xlsx，记录初始历史版本。
  2. 在浏览器中打开文件并用键盘写入唯一标记，等待编辑器确认变更，关闭页面。
  3. 等待回调新增版本，从 Project 下载，校验压缩包、单元格和共享字符串，重开文件并以只读模式查看历史版本。
- 预期结果:下载的 xlsx 包含输入标记，大小与历史记录一致，重开和历史预览均加载成功，版本只增加一条。用例结束清理文件。

### PJ-OFFICE-003 PowerPoint 编辑、回写和重开
- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/project/tests/onlyoffice.spec.ts
- 前置条件:显式开启 `PROJECT_ONLYOFFICE_E2E=1`。本地隔离 Project、临时 Warehouse S3 和真实 ONLYOFFICE 双向可达，使用测试数据库与专用 Warehouse 路径凭据，详见[服务依赖](../integrations/project-dependency-map.md#project-在线文档)。
- 步骤:
  1. 在登录页登录，通过文件接口新建 pptx，记录初始历史版本。
  2. 在浏览器中打开文件并用键盘写入唯一标记，等待编辑器确认变更，关闭页面。
  3. 等待回调新增版本，从 Project 下载，校验压缩包及首页标题，重开文件并以只读模式查看历史版本。
- 预期结果:下载的 pptx 包含输入标记，大小与历史记录一致，重开和历史预览均加载成功，版本只增加一条。用例结束清理文件。

### PJ-OFFICE-004 Word 双人协作和最后关闭回写
- 优先级:P0
- 类型:E2E local
- 状态:✅ 已实现 — products/project/tests/onlyoffice.spec.ts
- 前置条件:与 PJ-OFFICE-001 一致，允许创建两个临时账号。
- 步骤:
  1. 所有者新建 DOCX，授予第二个账号读写权限，两个独立浏览器上下文同时打开。
  2. 所有者输入标记，确认同步后关闭。第二位成员继续输入另一标记，核对历史没有变化。
  3. 最后一位成员关闭后，等待回写。下载并解包，核对两个标记，重开并只读预览。
- 预期结果:仅新增一条历史，两个标记同时出现在该版本中，重开和预览均成功。

---

## 十一、消息与对话

### PJ-103 获取对话列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/messages-reports.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/dialog/lists`
- 预期结果:`ret=1`,返回会话列表

### PJ-104 发送文本消息
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/messages-reports.spec.ts
- 前置条件:已登录且存在会话
- 步骤:
  1. `POST api/dialog/msg/sendtext` 指定 `dialog_id` + 文本
- 预期结果:`ret=1`,消息发送成功并出现在消息列表

### PJ-105 消息已读/未读统计
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/messages-groups-p2.spec.ts
- 前置条件:存在未读消息
- 步骤:
  1. `GET api/dialog/msg/unread`
  2. `GET api/dialog/msg/read` 标记已读
- 预期结果:未读数正确返回,标记后相应下降

### PJ-106 新建群组与成员管理
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/messages-groups-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. `api/dialog/group/add` 新建群
  2. `api/dialog/group/adduser` / `deluser` 增删成员
- 预期结果:群组创建成功,成员增删生效

### PJ-107 UI 消息页发送消息
- 优先级:P2
- 类型:E2E
- 状态:✅ 已实现 — products/project/tests/messages-groups-p2.spec.ts
- 前置条件:已登录进入消息页
- 步骤:
  1. 打开一个会话,输入并发送文本
- 预期结果:消息即时出现在会话窗口

---

## 十二、工作汇报

### PJ-108 保存并发送工作汇报
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/messages-reports.spec.ts
- 前置条件:已登录
- 步骤:
  1. `api/report/store` 提交汇报内容与接收人
- 预期结果:`ret=1`,汇报保存并发送给接收人

### PJ-109 我发送/我接收的汇报列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/messages-reports.spec.ts
- 前置条件:已有汇报
- 步骤:
  1. `GET api/report/my`
  2. `GET api/report/receive`
- 预期结果:分别返回我发送/我接收的汇报列表

### PJ-110 汇报标记已读与未读数
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/reports-p2.spec.ts
- 前置条件:存在未读汇报
- 步骤:
  1. `GET api/report/unread`
  2. `GET api/report/read` 标记已读
- 预期结果:未读数返回;标记后未读数下降

### PJ-111 生成汇报模板
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/reports-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/report/template`
- 预期结果:`ret=1`,返回周报/日报模板内容

---

## 十三、个人设置与账号安全

### PJ-112 获取当前用户信息
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/users/info`
- 预期结果:`ret=1`,返回当前用户资料(userid/email/nickname/department 等)并刷新 token

### PJ-113 修改个人资料(昵称校验)
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/account.spec.ts
- 前置条件:已登录
- 步骤:
  1. `api/users/editdata` 提交合法 `nickname`
  2. 提交 1 字昵称
- 预期结果:合法 `ret=1` `修改成功`;过短返回 `昵称不可以少于2个字`,过长返回 `昵称最多只能设置20个字`

### PJ-114 修改密码成功并使旧 token 失效
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/account.spec.ts
- 前置条件:已登录且知道当前密码
- 步骤:
  1. `api/users/editpass` 提交正确 `oldpass` + 合法 `newpass`
  2. 用旧 token 访问 `users/info`,再用新密码登录
- 预期结果:`ret=1` `修改成功`;旧 token 失效(`ret=-1`),新密码可登录

### PJ-115 旧密码错误/新旧一致被拒
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/account.spec.ts
- 前置条件:已登录
- 步骤:
  1. `editpass` 提交错误 `oldpass`
  2. 提交与旧密码相同的 `newpass`
- 预期结果:分别 `ret=0` `请填写正确的旧密码` / `新旧密码一致`

### PJ-116 修改邮箱发送验证
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/account-p2.spec.ts (断言 email/send 校验分支 + email/edit 成功轮换 token;发信通道未断言)
- 前置条件:已登录,邮件通道可用
- 步骤:
  1. `api/users/email/send` 发送验证码
  2. `api/users/email/edit` 提交新邮箱+验证码
- 预期结果:验证码发送成功;正确验证码更新邮箱,错误/过期被拒

### PJ-117 设备列表与登出设备
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/account-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/users/device/list`
  2. `GET api/users/device/logout` 登出某设备
- 预期结果:返回设备列表;登出后对应设备会话失效

### PJ-118 删除账号
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/account-p2.spec.ts
- 前置条件:测试专用账号已登录
- 步骤:
  1. `api/users/delete/account` 按流程确认删除
- 预期结果:账号删除成功,后续登录失败

---

## 十四、自动化访问令牌

### PJ-119 创建访问令牌返回密钥
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tokens.spec.ts
- 前置条件:已登录(网页登录态)
- 步骤:
  1. `POST api/token/create` 提交名称与授权项目范围
- 预期结果:`ret=1`,返回 AK/SK(密钥仅创建时明文,沿用当前用户在项目/文件柜权限)

### PJ-120 令牌列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tokens.spec.ts
- 前置条件:已创建令牌
- 步骤:
  1. `GET api/token/lists`
- 预期结果:`ret=1`,列表含刚创建令牌(SK 不再明文)

### PJ-121 轮换令牌密钥
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tokens.spec.ts
- 前置条件:存在 active 令牌
- 步骤:
  1. `POST api/token/rotate`
- 预期结果:`ret=1`,返回新密钥,旧密钥失效

### PJ-122 禁用/删除令牌
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tokens.spec.ts
- 前置条件:存在令牌
- 步骤:
  1. `POST api/token/disable` 禁用
  2. `POST api/token/delete` 删除
- 预期结果:禁用后不可用;删除后列表不再含该令牌

### PJ-123 令牌审计记录
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — `products/project/tests/admin.spec.ts`，使用源码批次中获授权的测试成员
- 前置条件:管理员已登录，且加入了测试项目
- 步骤:
  1. 创建一个限定测试项目的令牌
  2. 调用 `GET api/token/admin/audits` 查询当前管理员的 `token.create` 记录
- 预期结果返回审计记录，关联新令牌的 ID 和名称，操作结果为成功

### PJ-124 使用 AK/SK 头鉴权调用受限接口
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/tokens-p2.spec.ts
- 前置条件:已创建有效令牌
- 步骤:
  1. 携带 `X-YY-AK`/签名头调用授权范围内接口
- 预期结果:鉴权通过并在授权范围内可访问;越权/失效令牌被拒

### PJ-125 UI 设置页创建令牌并显示密钥
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/tokens-p2.spec.ts
- 前置条件:已登录进入设置-自动化令牌
- 步骤:
  1. 点击"创建令牌",填写名称与项目范围提交
- 预期结果:创建成功并弹出/显示 Access Key 与 Secret(仅创建时明文)

---

## 十五、团队/会员管理(管理员)

### PJ-126 管理员获取会员列表
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — `products/project/tests/admin.spec.ts`，使用源码批次中获授权的测试成员
- 前置条件:已获授权的成员登录后切换到管理员模式
- 步骤:
  1. `GET api/users/lists`
- 预期结果:`ret=1`,返回会员分页列表

### PJ-127 管理员创建用户
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — `products/project/tests/admin.spec.ts`，使用源码批次中获授权的测试成员
- 前置条件:已获授权的成员登录后切换到管理员模式
- 步骤:
  1. `POST api/users/createuser` 提交新用户信息
  2. `api/users/lists` 确认
- 预期结果:`ret=1`,新用户出现在列表

### PJ-128 管理员批量导入预览/导入
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — `products/project/tests/admin.spec.ts`，使用源码批次中获授权的测试成员
- 前置条件:已获授权的成员登录后切换到管理员模式
- 步骤:
  1. `POST api/users/import/preview` 上传表格预览
  2. `POST api/users/import` 确认导入
- 预期结果:预览返回可导入行;导入后用户入库

### PJ-129 部门列表增删改
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — `products/project/tests/admin.spec.ts`，使用源码批次中获授权的测试成员
- 前置条件:已获授权的成员登录后切换到管理员模式
- 步骤:
  1. `api/users/department/add` 新建部门
  2. `api/users/department/list` 查看
  3. `api/users/department/add` 携带部门 ID 更名
  4. `api/users/department/del` 删除，并确认列表中已移除该部门
- 预期结果:部门增删改全链路成功

### PJ-130 非管理员访问管理员接口被拒
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:以普通用户登录
- 步骤:
  1. `GET api/users/lists`(或 `createuser`)
- 预期结果:`ret=0`,权限校验拦截(仅管理员可操作)

### PJ-131 会员搜索
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/users/search?keys[key]=<关键词>`
- 预期结果:`ret=1`,返回匹配会员列表

### PJ-302-001 成员角色和登录会话隔离
- 优先级 P0，API，✅ 已实现于 `products/project/tests/admin.spec.ts`
- 在隔离实例创建普通成员，验证不能切换。授权后在两个登录会话中分别切换，检查用户 ID、个人资料、管理接口和切回后的权限。
- 撤销角色后两个会话均不能管理。再次授权不会恢复之前的管理员模式。

### PJ-302-002 管理员交接保护
- 优先级 P0，API，✅ 已实现于 `products/project/tests/admin.spec.ts`
- 验证本人撤权、将管理员设为临时成员或离职、向临时成员授予管理员均被拒绝。

### PJ-302-003 头像菜单切换
- 优先级 P0，UI，✅ 已实现于 `products/project/tests/admin.spec.ts`
- 登录已获授权的成员，确认默认普通模式。从头像菜单切换后核对管理员标识和系统设置，切回后确认管理入口消失。

---

## 十六、搜索

### PJ-132 搜索项目
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-system.spec.ts
- 前置条件:已登录且有可见项目
- 步骤:
  1. `GET api/search/project?key=<关键词>`
- 预期结果:`ret=1`,返回匹配项目

### PJ-133 搜索任务
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-system.spec.ts
- 前置条件:已登录且有可见任务
- 步骤:
  1. `GET api/search/task?key=<关键词>`
- 预期结果:`ret=1`,返回匹配任务

### PJ-134 搜索联系人
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-p2.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/search/contact?key=<关键词>`
- 预期结果:`ret=1`,返回匹配联系人

### PJ-135 搜索文件/消息
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-p2.spec.ts
- 前置条件:已登录且有相关数据
- 步骤:
  1. `GET api/search/file` 与 `GET api/search/message`
- 预期结果:`ret=1`,分别返回匹配文件与消息

---

## 十七、系统、健康与错误异常

### PJ-136 获取系统版本号
- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/project/tests/auth-api.spec.ts
- 前置条件:服务已启动
- 步骤:
  1. `GET api/system/version`
- 预期结果:HTTP 200,`ret=1`,返回版本号(可作服务存活探针)

### PJ-137 获取系统设置
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-system.spec.ts
- 前置条件:已登录
- 步骤:
  1. `GET api/system/setting`
- 预期结果:`ret=1`,返回系统配置(注册开关、登录验证码策略等)

### PJ-138 非法方法名返回 404 not found
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-system.spec.ts
- 前置条件:无
- 步骤:
  1. 请求一个不存在的方法,如 `api/users/nonexist`(带 `Content-Type: application/json`)
- 预期结果:`ret=0`,`msg` 形如 `404 not found (users/nonexist).`

### PJ-139 缺少必填参数返回参数错误
- 优先级:P1
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-system.spec.ts
- 前置条件:已登录
- 步骤:
  1. `api/project/tag/list` 不传 `project_id`
- 预期结果:`ret=0` `参数错误`

### PJ-140 访问不存在页面渲染 404
- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/project/tests/ui-p2.spec.ts
- 前置条件:服务可用
- 步骤:
  1. 访问一个不存在的前端路径
- 预期结果:渲染 404 页面,不白屏、无 JS 崩溃

### PJ-141 获取演示账号(demo)
- 优先级:P2
- 类型:API
- 状态:✅ 已实现 — products/project/tests/search-p2.spec.ts (自适应:演示账号开启时返回 account/password,否则 ret=0 No demo account)
- 前置条件:系统开启演示模式
- 步骤:
  1. `GET api/system/demo`
- 预期结果:开启时返回演示账号;未开启返回相应提示

## 十八、Agent 协作与自动化配置

本组用例使用真实 Project 服务。测试环境、版本和结果见[工作台回归记录](../reports/project-automation-2026-12-17.md)。

### PJ-AUTO-001 自动建项持久化与配置审核

- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离部署已应用 2026-12-17 自动化迁移，开放测试账号注册并允许建项，PROJECT_BASE_URL 指向隔离环境。提交结构化配置以隔离模型服务，不验证真实模型生成。
- 步骤:
  1. 注册隔离账号并通过自动化建项 API 创建带仓库和验收条件的项目。
  2. 从独立读取接口确认配置持久化和八个稳定状态。
  3. 新增分类，验证自动应用。修改目标，验证待审核且生效版本保持不变。
  4. 人工审核后重新读取，确认目标变更已生效，旧基线提交被拒绝。
  5. 在旧分类创建任务，提案合并分类。缺失目标映射时审批被拒，补充映射后核对实际分类顺序和任务保留。
  6. finally 删除本用例项目，隔离账号由测试环境统一回收。
- 预期结果:配置版本不会被过期请求覆盖，重大变更只有审批后应用，分类迁移保留任务。

### PJ-AUTO-002 执行、证据与暂停门禁

- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:与 PJ-AUTO-001 相同，接口支持执行请求及任务关卡。
- 步骤:
  1. 创建自动化项目及任务，从读取接口核对中风险、PR/CI 缺失和默认验收关卡。
  2. 请求 Agent 执行，从独立读取接口核对排队记录。
  3. 使用普通网页登录身份尝试领取，验证身份限制。缺证据时尝试验收，验证拒绝。
  4. 人工暂停后重新读取，确认修订递增、运行撤销、旧版本执行请求被拒绝。
  5. finally 删除本用例项目，隔离账号由测试环境统一回收。
- 预期结果:普通会话不能冒充 Agent，缺失证据无法验收，暂停和版本校验持久化生效。

### PJ-AUTO-003 非成员隔离与旧流程写入保护

- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:与 PJ-AUTO-001 相同，可注册两个互不隶属的隔离用户。
- 步骤:
  1. 负责人创建自动化项目并读取初始配置。非成员访问时返回 `-4001` 和对应提示，数据仅含请求的项目 ID。
  2. 负责人调用旧流程保存接口 `POST /api/project/flow/save`，核对返回“工作流由 Agent 维护”的拒绝原因。
  3. 调用旧分类新增、改名、删除和排序接口，均因必须提交配置变更而被拒。
  4. 独立读取，确认生效配置、分类、八个状态和版本数都未改变。
  5. finally 删除本用例项目，隔离账号由测试环境统一回收。
- 预期结果:非成员不可读取，旧入口不能改写受管理的流程状态。

### PJ-AUTO-004 负责人从工作台审核目标变更

- 优先级:P0
- 类型:UI
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离 Project 实例、匹配的 Web 静态资源、Chromium、独立 MySQL 和 Redis 可用。通过真实 API 准备临时账号、项目和结构化提案，不调用模型。
- 步骤:
  1. 负责人通过浏览器登录，在仪表盘打开对应的待审版本，核对目标变更前后的内容。
  2. 留空审核理由并提交，检查提示和原生效版本。
  3. 输入审核理由，通过并应用。核对页面目标，重新读取配置与审核人记录。
  4. 等待工作台刷新后重载仪表盘，检查接口和页面中均不再出现该提案。删除临时项目并由隔离环境回收账号。
- 预期结果:无理由时版本不变。批准后新目标、理由、审核人持久化，待审项消失。整个路径不拦截核心请求。

### PJ-AUTO-005 过期配置不能挤占工作台待审名额

- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离 Project 实例允许注册和建项，MySQL、Redis 与自动化迁移就绪。
- 步骤:
  1. 在同一基线上提交 50 条待审提案，新增分类并自动应用，使旧提案失效。
  2. 提交新目标，读取指定项目工作台，确认只返回新提案。
  3. 再提交 30 条同基线提案，核对全局工作台与项目详情的版本列表。清理本次项目和隔离账号。
- 预期结果:过期提案不占名额，31 条可审核提案均可从工作台和详情访问。工作台按编号升序返回，详情按降序去重。

### PJ-AUTO-006 Agent 领取可恢复且权限受限

- 优先级:P0
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离 Project 实例已应用 Agent 执行令牌和领取恢复迁移，开放测试账号注册和建项。测试通过普通隔离账号创建仅含 `agent_execution` scope 的临时令牌。
- 步骤:
  1. 创建自动化项目与负责人任务，按当前修订号请求 Agent 执行。
  2. 创建受限 Agent 令牌，用签名请求领取运行并保存完整请求内容和 `claim_id`。
  3. 使用完全相同的请求再次领取，模拟客户端未收到首次 HTTP 响应后的重试，核对运行 ID 和运行密钥一致。
  4. 回报 `waiting`，从任务执行读取接口核对等待原因和复查时间；再回报 `running`，确认两项等待信息已清空。
  5. 回报 `failed` 并核对失败原因和复查时间。负责人按当前修订号请求新一轮运行，确认生成新运行且清除上次等待信息。
  6. Agent 领取重试运行并回报 `succeeded`，确认运行状态保存。使用 Agent 令牌尝试修改任务，确认接口白名单拒绝。
  7. 负责人读取项目默认工作台，核对成功报告进入等待分类且没有过期、复查或可审批标记。用受限令牌读取同一任务摘要，核对关联 PR 的下一步与负责人。
  8. 用受限令牌、负责人携旧运行编号分别尝试关联，回读确认目标未变。负责人提交当前运行编号和测试目标，回读新修订与关卡。使用隔离环境并关闭对外 GitHub 核验调度，无需真实 PR。
  9. 删除临时令牌和项目，隔离环境统一回收账号。
- 预期结果:相同领取请求重试返回同一运行和密钥。成功回报后，工作台与摘要给出交付提示。受限身份和旧运行不能关联目标。负责人关联后修订递增，旧报告退出当前摘要，最终验收仍待确认。

### PJ-AUTO-007 工作台分类在分页前筛选

- 优先级:P1
- 类型:API
- 证据分类:API integration
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离 Project 实例已应用 Agent 工作台接口，测试账号可创建自动化项目、任务和仅含 `agent_execution` scope 的临时令牌。
- 步骤:
  1. 创建自动化项目和第一个任务，请求并领取 Agent 运行，使其状态为 `running`。
  2. 在同一项目中再创建 50 条普通任务。依次查询未筛选的前两页，确认第一页有 50 条任务且不包含目标任务，第二页包含该任务。
  3. 请求工作台第一页并指定 `filter=running`，从接口返回结果核对筛选值、总数和任务 ID。
  4. 删除本批次项目和临时数据。
- 预期结果:服务端先按分类筛选再分页，第一页仍返回唯一执行中任务，总数为 1。分类筛选不会受其他事项占据前 50 条的影响。

### PJ-AUTO-008 负责人在任务详情暂停并恢复自动化

- 优先级:P0
- 类型:UI
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离 Project 实例已应用 Agent 执行和自动化配置迁移，开放临时账号注册、允许建项。浏览器静态资源与隔离 API 对应同一版本，MySQL 和 Redis 可用。
- 步骤:
  1. 使用隔离负责人创建自动化项目和任务，为任务排入一条 Agent 执行请求。
  2. 通过真实登录表单进入项目看板，打开任务详情，检查自动化启用状态和排队运行。
  3. 打开暂停对话框，确认理由为空时不能提交。填写理由后暂停自动化。
  4. 检查页面显示已暂停且隐藏执行请求按钮。从独立读取接口核对修订递增、排队运行已取消、暂停理由进入审计记录。
  5. 填写恢复理由并恢复自动化，核对页面按钮和状态恢复。从读取接口确认再次递增的修订、保留的已取消运行以及暂停和恢复审计理由。
  6. finally 删除临时项目，隔离账号由测试环境统一回收。
- 预期结果:负责人可以在任务详情中以有理由的操作暂停和恢复 Agent 协作。暂停会取消尚未领取的运行并阻止新执行，恢复不会重新激活旧运行。

### PJ-AUTO-009 暂停后已领取的运行不能继续回报

- 优先级:P0
- 类型:UI + API
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-automation.spec.ts
- 前置条件:隔离 Project 实例已应用 Agent 执行和自动化配置迁移，开放临时账号注册、允许建项。浏览器静态资源与隔离 API 对应同一版本，MySQL 和 Redis 可用。通过负责人创建仅含 `agent_execution` scope 的临时访问令牌。
- 步骤:
  1. 创建自动化项目和负责人任务，请求 Agent 运行并使用受限令牌领取，使运行进入 `running`。
  2. 通过浏览器真实登录并打开任务详情，确认显示当前已领取运行。
  3. 在页面填写暂停理由并暂停自动化，从执行读取接口确认修订递增、运行变为 `cancelled` 且记录审计理由。再以 Agent 执行令牌读取同一接口，确认 Agent 可发现暂停标志、当前修订和旧运行取消状态。
  4. 使用暂停前的运行密钥回报 `running`，确认服务端拒绝。再次读取运行仍为 `cancelled`。
  5. 填写恢复理由并恢复自动化，按新修订请求新的运行。确认新运行进入 `queued`，原运行保持 `cancelled`。
  6. 删除临时令牌和项目，隔离账号由测试环境统一回收。
- 预期结果:人工暂停会撤销已领取运行的服务端凭据，旧客户端不能再提交运行状态。恢复自动化只允许创建新的运行。此用例不声称能够终止已在用户设备上启动的模型或 shell 进程。

### PJ-AUTO-010 新建项目向导显示个人 AI 失败记录入口

- 优先级:P1
- 类型:UI
- 证据分类:E2E local
- 状态:🧪 已编写，待执行 — products/project/tests/project-ui.spec.ts
- 前置条件:隔离 Project 实例已应用 AI 生成失败记录迁移和只读查询接口，开放隔离账号注册。浏览器资源与 API 对应同一版本。
- 步骤:
  1. 注册隔离用户并通过真实登录表单进入项目管理首页。
  2. 打开新建项目向导，等待 `GET /api/project/automation/failures?project_id=0` 返回。
  3. 检查接口成功、个人未关联项目的失败列表为空、保留期限为 90 天，并检查界面显示失败记录标题和空状态。
  4. 为意外的模型生成请求设置网络阻断，并断言没有发出创建或配置生成请求。
  5. 用例结束时关闭浏览器上下文，隔离账号由测试环境统一回收。
- 预期结果:新建项目失败记录入口能安全加载并显示空状态。浏览器不会因为查看入口触发项目创建或模型调用。项目负责人和副负责人授权、失败数据分页及清理由 Project 的隔离 Feature 测试覆盖。
- 最近验证:2026-12-23 尚未运行浏览器。本机缺少包含新组件的前端服务，按 Project 约束未主动启动或构建前端。

### PJ-AUTO-011 累计预算、最终用量与人工续额

- 优先级:P0
- 类型:API integration
- 状态:✅ 已实现 — products/project/tests/project-execution-budget.spec.ts
- 前置条件:已迁移的隔离 Project 开放临时注册，可签发常规和 Agent 两类令牌，无模型调用。
- 步骤:
  1. 并发请求同一任务，核对仅建立一个运行且只占一次次数，验证缺少截止、停止能力或对应指标时领取被拒绝。
  2. 分别上传用量快照、执行终态、退出回执和最终累计值，独立读取确认未知与已知部分、最终累计值及审计事件。
  3. 使用常规 AK/SK 尝试扩大额度，再由实际用户增加次数。提交旧修订预算并确认被拒绝、最新额度不变，领取新运行后核对剩余额度。
  4. 在清理阶段删除本次令牌和项目。
- 预期结果:并发请求幂等，最终确认前保持未知及已知部分，确认后累计正确，相同停止字段不重复生成事件。只有实际用户可以扩大已有额度，旧修订写入不能覆盖最新额度，新运行保留全部历史消耗。

2026-12-25 隔离专项通过，范围见[预算专项报告](../reports/project-execution-budget-2026-12-25.md)。该用例验证真实 HTTP、签名、权限与持久化，浏览器预算控件和真实模型停止另行验收。

### PJ-AUTO-012 暂停后受限回执、幂等与凭据隔离

- 优先级:P0
- 类型:API integration
- 状态:✅ 已实现 — products/project/tests/project-execution-budget.spec.ts
- 前置条件:已迁移的隔离 Project 开放临时注册，实际用户和原领取 Agent 令牌均有效。
- 步骤:
  1. 领取预算运行，再由实际用户暂停，核对普通密钥不能回报状态。
  2. 使用观察凭据提交有限回执，分别验证错误密钥、不同令牌、跨运行及冲突序号，同内容重试后独立读取事件。
  3. 确认退出后尝试改写停止声明，再补交最终累计用量，独立读取任务和运行状态。
  4. 实际用户恢复任务并请求新运行，在清理阶段删除本次令牌和项目。
- 预期结果:受限观察仍可用且凭据隔离，同序号同内容幂等。停止声明在退出后固定，可补交一次最终用量，任务保持暂停、旧运行保持取消，恢复后使用不同 ID 的新运行。

2026-12-25 隔离专项通过。此处进程退出为测试客户端声明，未启动模型或操作系统受监督命令。

### PJ-AUTO-013 授权到期后仍累计时间且可补交停止回执

- 优先级:P0
- 类型:API integration
- 状态:✅ 已实现 — products/project/tests/project-execution-budget.spec.ts
- 前置条件:已迁移的隔离 Project 开放临时注册，服务端时间正常，支持带时区截止和独立观察。
- 步骤:
  1. 设置两秒累计授权和三次请求上限，领取后核对时区、剩余授权和 `task_runtime` 截止来源。
  2. 有界轮询至剩余授权为零，尝试普通状态回报，再提交独立退出观察和最终用量。
  3. 独立读取累计时间和阻塞原因，实际用户将总上限增加为四秒，再次领取并核对剩余额度。
  4. 在清理阶段删除本次令牌和项目。
- 预期结果:授权耗尽后拒绝普通回报，观察窗口仍可补交，累计时间为二秒且新请求受阻。增加总上限后历史消耗保留，新运行只获得剩余两秒。

2026-12-25 隔离专项通过。不修改服务端时钟，不以零替代未知费用，不调用模型。新预算界面的浏览器验收另行进行。

### PJ-AUTO-014 非参与审核人收件、退回、重发与权限回收

- 优先级:P0
- 类型:API integration
- 状态:🧪 已编写待整页执行 — products/project/tests/project-review.spec.ts
- 前置条件:已具备方案预览和工作台分流的隔离 Project，临时用户可注册并结构化建项，负责人和普通成员各一人。
- 步骤:
  1. 负责人建任务并上调风险，读取摘要确认原风险、调整原因和验收缺少证据，检查待发起方案归入等待列表，未提交时不进入审核列表。
  2. 将方案评审指派给未参与任务的项目成员。以该成员读取自动分类、摘要和审核权限，退回方案并重放旧修订。
  3. 独立读取负责人等待列表和成员待审列表。普通成员尝试重发，负责人按最新版本重新发起。
  4. 移除成员，验证其待审入口消失且摘要读取被拒，核对负责人收到改派提示。最后删除项目，由隔离环境回收账号。
- 预期结果:明确指派后才能收件，审核权不包含管理权。旧修订不能重复决定，重新发起后待办正确切换，移除成员后提示重新指派。

旧流程于 2026-12-26 通过隔离 API 验证，详见[审核与跟进报告](../reports/project-review-2026-12-26.md)。

### PJ-AUTO-015 跟进并发写入、版本复核和暂停保护

- 优先级:P0
- 类型:API integration
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-014，使用支持并发请求的隔离 Project、MySQL 和 Redis。
- 步骤:
  1. 尝试提交无时区的时间和无权限指派，再以同一任务修订、跟进版本并发提交两个不同原因。
  2. 跟进人独立读取摘要与等待列表，确认指派人、权限、下一步和复查时刻。
  3. 负责人暂停任务。跟进人先按旧版本处理，再按新版本记录处理结果。
  4. 回读任务，核对跟进版本、暂停状态、运行列表、事件数和处理人。最后删除临时项目并回收账号。
- 预期结果:只有一次并发提交成功。暂停后原跟进需复核，旧版本不能关闭新版本的跟进，记录结果不会恢复自动化或新建运行。

2026-12-26 隔离 API 验证通过。

### PJ-AUTO-016 预算编辑、微美元精度、清空上限与旧版本保护

- 优先级:P0
- 类型:UI
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同版 Web 与已迁移的隔离 API 可用，可注册并真实登录负责人账号。使用结构化建项。
- 步骤:
  1. 登录项目看板，打开任务详情与预算弹窗，检查理由为空或金额超过六位小数时不能保存。
  2. 填写理由、0.000001 美元和两次请求上限，保存后从接口核对一个微美元和两次请求。重新打开检查回显。
  3. 清空金额并点击保存，暂时保留网页发出的请求。用相同修订在另一请求中把次数上限改为三次，再放行原请求。检查服务端拒绝旧修订，网页告警并禁用保存，回读仍为一微美元和三次。
  4. 重新载入并清空费用上限，核对次数上限仍为三次。最后删除项目并回收账号。
- 预期结果:金额准确换算，过期窗口无法移除额度。新窗口仅清除明确选择的上限。

2026-12-28 整页验收通过，见[关联 PR 浏览器验收报告](../reports/project-delivery-target-2026-12-28.md)。

### PJ-AUTO-017 从工作台退回方案并完成跟进

- 优先级:P0
- 类型:UI
- 证据分类:E2E local
- 状态:🧪 已编写待整页执行 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-016，通过隔离负责人创建一项需方案评审的高风险任务。
- 步骤:
  1. 登录仪表盘，用键盘打开审核摘要，检查验收条件和证据缺失提示。确认尚不能审核，预览任务标题与摘要后发起评审。
  2. 核对空结论或缺少依据时不能提交。填写退回意见，检查默认分类切换、行内退回提示和接口结论。
  3. 安排跟进并回读负责人、下一步和恢复条件。提交处理结果，确认跟进结束且退回结论保留。
  4. 重新发起时核对同文重发提示，填写依据后通过方案，独立核对方案和验收关卡、修订和收件箱。删除临时项目并回收账号。
- 预期结果:审核、跟进和重新发起各自生效。方案通过后待办消失，最终验收仍未通过，任务修订不因跟进而变化。

旧流程于 2026-12-28 通过整页验收，见[关联 PR 浏览器验收报告](../reports/project-delivery-target-2026-12-28.md)。

### PJ-AUTO-018 窄屏普通成员只读查看审核摘要

- 优先级:P1
- 类型:UI
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-016，项目内另有一名能查看任务但没有管理权和审核权的普通成员。
- 步骤:
  1. 使用普通成员登录，从项目看板打开高风险任务详情，将视口调整为 390 × 844。
  2. 检查验收条件可见，审核、重新发起、改派、预算、暂停、跟进及请求运行入口均隐藏。
  3. 检查摘要横向溢出并保存截图，独立读取成员权限。最后删除项目并回收账号。
- 预期结果:可读信息完整，摘要无横向溢出，管理、关卡配置和跟进权限均关闭。

2026-12-28 整页验收通过，见[关联 PR 浏览器验收报告](../reports/project-delivery-target-2026-12-28.md)。

### PJ-AUTO-019 从工作台关联最新成功报告的 PR

- 优先级:P0
- 类型:UI
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-016。隔离实例可创建仅含 `agent_execution` scope 的令牌，项目仓库固定为 `yeying-community/project`，不用真实模型或 GitHub 请求。
- 步骤:
  1. 使用负责人创建项目和任务，建立并领取 Agent 运行，回报成功。负责人从仪表盘「等待与异常」工作台打开该任务摘要。
  2. 在 390 × 844 视口打开「关联 PR」表单，确认当前仓库和运行编号。填写其他仓库 PR 链接，检查出现校验提示且不能提交。改为当前仓库链接后填写不足 40 位的 SHA，确认仍不能提交。
  3. 填写合法 PR 和 SHA 后，在同一任务修订下再请求并回报一条成功运行。提交原表单，确认旧运行被拒绝且目标未变。点「重新读取」，核对摘要已切换到最新报告。
  4. 重新打开表单，以 PR 编号和完整 SHA 提交。确认页面显示目标且关闭表单，从独立摘要读取接口核对修订加一、旧报告不再作为当前报告、验收关卡仍待人工审核，并检查窄屏无横向溢出。
  5. 删除临时 Agent 令牌和项目。测试环境统一回收账号。不调用周期 GitHub 核验入口。
- 预期结果:负责人从工作台即可补交交付目标。仓库、SHA 和运行编号均经过核对。同修订中出现较新报告时，旧表单不能覆盖目标，重新读取后可关联最新报告。关联目标不会自动批准验收。

2026-12-28 整页验收通过，见[关联 PR 浏览器验收报告](../reports/project-delivery-target-2026-12-28.md)。

### PJ-AUTO-020 多轮方案评审查看对应版本快照

- 优先级:P0
- 类型:UI
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-016。隔离 API 和 Web 均已包含发起预览、评审差异和版本时间线。使用独立的任务负责人和指定确认人。
- 步骤:
  1. 负责人先预览高风险任务，再发布第一版讨论方案。用旧预览提交，核对拒绝且修订未变。重读并提交给另一位成员。
  2. 确认人从工作台查看详情，核对方案原文和版本，填写回滚要求后退回。
  3. 负责人发布第二版并重发。确认人刷新页面，对照上轮意见与新增、移除的内容，打开历史退回版本和当前方案。
  4. 核对自动关联版本的提示，填写人工依据并通过。弹窗消失后核对时间线中的姓名和依据，打开通过记录，独立回读四条记录的快照和自动附加的方案标识。逐段核对起始日志 ID、事件时间差与网页标签。最后删除临时项目，账号由隔离环境回收。
- 预期结果:预览过期不能发起。每次决定关联正确的正文、来源消息、版本和确认人，重发不会改写先前的方案。本人决定时同一人只列为决定人，页面显示人工意见，API 保留完整标识。首次提交没有等待区间。两次决定都显示「提交至决定」，重提显示「退回至重提」。

### PJ-AUTO-021 结构化方案退回、修订并按原文确认

- 优先级 P0
- 类型 UI 与签名 API 集成
- 证据分类 E2E local
- 状态 本地隔离浏览器已使用 v0.0.62 正式 Web 和同版服务复测通过。用例位于 `products/project/tests/project-review.spec.ts`。
- 前置条件 同 PJ-AUTO-016，隔离服务包含 `2027_01_01_000001_create_project_task_proposals` 和对应 Web。任务正文通过隔离 Warehouse 存储。任务负责人使用常规项目令牌，项目负责人登录网页审核。
- 步骤
  1. 提交带背景、流程、范围、风险、回滚、成本、验收 ID 和测试映射的方案，重放相同请求，验证版本未重复创建。用令牌尝试代审并核对拒绝原因。
  2. 确认人在工作台检查待决定问题、等待时间、流程、费用和验收项，退回并要求补充停止条件。负责人用独立账号登录，核对退回意见与下一步，先尝试过期关卡修订，再使用正确修订提交。
  3. 用新关卡修订和旧方案 ID 提交结论，核对拒绝。重新打开工作台，确认列表已显示本轮回应，用键盘展开差异，在 390 像素宽度核对流程、反馈和回应。打开历史退回节点查看第一版原文。
  4. 人工通过第二版，核对方案关卡四条时间线记录、两份完整原文、实际决定人、依据及 SHA-256。再次覆盖已批准方案应被拒绝。
  5. 删除临时令牌和项目，由隔离环境统一回收账号。
- 预期结果 两次提交和两次决定各自关联对应原文，旧版没有当前决定。其他关卡的失效日志不计入方案轮次。无需手填版本标记，待审时不能用旧编号批准新版。

### PJ-AUTO-022 站内方案提醒按版本流转并在撤权后隐藏

- 优先级:P0
- 类型:UI 与 API 集成
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-021，服务已运行 `2027_01_01_000002_create_project_proposal_alerts` 迁移，LaravelS 任务进程可投递消息，Web 支持方案提醒。使用独立项目负责人、任务负责人账号和隔离 Warehouse S3。
- 步骤:
  1. 任务负责人提交同一结构化方案两次。确认人登录消息页，从「任务提醒」打开唯一一条方案消息，核对流程图和方案。用另一个账号查询此消息。
  2. 从消息填写意见并退回。任务负责人在独立会话中打开退回消息，核对原文和退回意见，提交修订说明。
  3. 确认人重进消息页，先打开旧消息核对只读原文，再打开新消息核对上轮意见、回应和修改后的回滚条件，填写结论并批准。
  4. 独立读取任务摘要核对版本号、摘要和决定人。移除任务负责人的项目权限，重新打开原退回消息并查询详情接口。清理临时项目，账号随环境回收。
- 预期结果:同一次提交只投递一条方案消息。消息体没有任务标题、正文或意见。旧消息无法审批新版本。跨账号和撤权后查询均返回空列表，网页不再展示意见。

### PJ-AUTO-023 已打开的方案在改派后禁止原确认人提交

- 优先级:P0
- 类型:UI 与 API 集成
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-022，使用任务讨论中的生命周期方案，视口为 390 × 844。
- 步骤:
  1. 发布并重复保存同一待审版本。原确认人登录消息页，核对提醒正文、版本、数量和窄屏可见范围。
  2. 原确认人打开评审并填写通过依据。在提交前由项目负责人把同一版本改派给自己。
  3. 从旧表单提交并重新读取。用新确认人账号核对收到的消息、快照 SHA-256 和关卡决定状态。清理临时项目，账号随环境回收。
- 预期结果:重复保存保留原修订。提醒不显示传输标记，窄屏不溢出。旧表单提交被拒，重读后仅可查阅。新确认人收到同版待审提醒，关卡保持待审且没有决定人。

### PJ-AUTO-024 方案待办按当前处理人分流并在通过后清空

- 优先级:P1
- 类型:UI 与 API 集成
- 证据分类:E2E local
- 状态:✅ 已实现 — products/project/tests/project-review.spec.ts
- 前置条件:同 PJ-AUTO-020，隔离 Project 服务及 Web 已包含方案待办筛选，使用独立的负责人和确认人。
- 步骤:
  1. 创建高风险任务，核对负责人未提交方案时的「等我处理」。提交方案，分别读取负责人和确认人的归属、数量与等待起点。
  2. 刷新手动选中的分类，检查空列表，切到「等他人处理」查看当前建议。用服务端时间核对本轮等待秒数。
  3. 确认人退回方案，在 390 × 844 视口切回「等我处理」，检查意见、等待起点和布局。修订后由有权代审的项目负责人通过方案，检查空分类和「查看全部」。
  4. 从「查看摘要」核对确认人和决定人的姓名、批准意见与 API 记录。检查时间线宽度，再删除临时项目，账号由隔离环境回收。
- 预期结果:两个账号看到相同的处理人和等待起点，提交、退回、重提时归属随之变化。通过后两类均清空，仍能查看原任务。代审时同时显示确认人和实际决定人，窄屏无横向溢出。列表不携带完整方案。

### PJ-AUTO-025 按需查看最长等待并核对审核和修订用时

- **优先级** P1
- **类型** UI 与 API 集成
- **证据分类** E2E local
- **状态** ✅ 已实现，见 `products/project/tests/project-review.spec.ts`
- **前置条件** 同 PJ-AUTO-024，隔离服务支持评审用时视图，Web 资源包含「评审用时」入口。
- **步骤**
  1. 高风险任务发布方案，分别读取负责人和确认人的项目统计。用负责人登录，检查初始请求，按回车展开「评审用时」。
  2. 点击等待最久的方案。检查处理人和下一步的位置，由项目负责人代为退回。核对新的处理人、审核次数、无修订样本时的显示。
  3. 重提后核对两类用时和 390 × 844 布局。确认人通过后，使用独立的关卡日志时间计算两次审核和一次修订的中位数和最长时间。
  4. 收起面板并刷新，验证请求数量。再展开时仅一次移除请求的视图参数，检查普通列表被拒绝，重新读取后还原统计。移除确认人的成员身份，重新读取指定项目和跨项目的统计，清理临时项目。
- **预期结果** 面板按需读取，审批后同步更新，摘要先展示下一步。两人看到同一等待起点和不同归属。统计不含原文或审批依据。无样本显示横线，窄屏不横向溢出。通过后两类待办清空，完整区间仍可核对。撤权后指定项目返回 `-4001`，个人视图不再包含相关事件。

### PJ-AUTO-026 连续审核重新选取待审任务并隔离每次决定

- **优先级** P1
- **类型** UI 与 API 集成
- **证据分类** E2E local
- **状态** ✅ 已实现，见 `products/project/tests/project-review.spec.ts`
- **前置条件** 同 PJ-AUTO-024，隔离服务支持 `review_queue` 和 `daily`，Web 已包含「审核下一项」。
- **步骤**
  1. 负责人给同一位确认人提交三个不同的方案。核对个人每日摘要中的任务顺序、数量与工作台一致，且没有方案正文、审批依据或会话标识。
  2. 确认人退回第一项。仅一次移除队列请求的视图参数，验证普通列表被拒绝。点击「重新读取」，检查决定、剩余数量和读写次数。
  3. 负责人改派第二项。确认人用回车打开下一项，核对标题焦点、方案、关卡状态、空白表单与提交按钮。独立填写依据并通过。
  4. 在 390 × 844 视口检查完整结果栏和返回入口，分别核对三条关卡记录，清理临时项目。
- **预期结果** 重读仅查询数量，点击下一项直接打开第三项。没有重复成功浮层和额外写入，下一项不沿用旧结论或依据。第一项退回，第二项仍待新确认人处理，第三项获批，原确认人的待审数量归零。

### PJ-AUTO-027 关闭后忽略迟到的审核摘要并识别队列清空

- **优先级** P1
- **类型** UI 与 API 集成
- **证据分类** E2E local
- **状态** ✅ 已实现，见 `products/project/tests/project-review.spec.ts`
- **前置条件** 同 PJ-AUTO-026。
- **步骤**
  1. 退回第一项后点击「审核下一项」。暂缓转交服务端选中第二项的真实响应，核对按钮已禁用。关闭摘要，手动打开第三项。
  2. 放行第二项的响应，确认第三项仍可见，填写本次意见并退回。
  3. 项目负责人代审通过唯一剩余的第二项。原确认人点击「审核下一项」，核对当前结果、队列数量与实际决定人。清理临时项目。
- **预期结果** 迟到的响应无法覆盖重新打开的任务。队列清空时保留第三项的退回结果，下一项入口消失。第二项的决定人仍是项目负责人。

### PJ-AUTO-028 退回意见逐项回应与人工对照复审

- **优先级** P1
- **类型** UI 与签名 API 集成
- **证据分类** E2E local
- **状态** ✅ 已实现，见 `products/project/tests/project-review.spec.ts`
- **前置条件** 隔离服务和页面均支持退回结构化方案时要求逐项回应。任务负责人使用常规项目凭据，项目负责人在工作台审核。
- **步骤**
  1. 提交高风险方案，在网页选「退回」并勾选「要求逐项回应」。测试空白、重复和超长意见，切换结论后再取消重开，核对选项已清空。
  2. 提交两条不同意见，核对原文与决定修订号。签名提交只含总说明或擅改原意见的版本，核对拒绝后原版未变化。
  3. 分别填写一项修改与一项保留原方案的理由和依据，重提后在桌面和 390 像素窄屏核对原文、处理方式和依据。
  4. 回看首版，人工确认修订版后再次检查时间线、完整方案和决定人，清理临时凭据及项目。
- **预期结果** 重提后仍需人工审核，列表不包含逐项正文。首版没有新回应，修订版可完整回看，窄屏没有横向溢出。普通退回见 PJ-AUTO-021。

### PJ-AUTO-029 退回跟进拒绝旧表单并在重提后保留原始出处

- **优先级** P1
- **类型** UI 与 API 集成
- **证据分类** E2E local
- **状态** ✅ 已实现，见 `products/project/tests/project-review.spec.ts`
- **前置条件** 隔离 Project 服务和 Web 都支持关联退回的结构化方案。项目负责人审核，任务负责人在工作台处理退回意见。
- **步骤**
  1. 用超过 500 字的理由退回。任务负责人展开原文并填入摘要，在保存跟进前由另一请求重提方案。确认旧表单被拒绝，没有新增跟进。
  2. 再次退回并要求逐项回应。检查默认处理人、原意见和恢复条件，修改下一步并保存。回读来源版本。
  3. 回应两条意见并提交第三版。复核工作台标记及 390 像素窄屏原始出处，人工记录处理结果，检查当前审核状态并清理项目。
- **预期结果** 长意见可完整查看，跟进关联第二版。第三版提交后保留原跟进和复查时间，任务修订不变。人工结束跟进后第三版仍待确认人审核。
