# Project 审核与跟进专项验证

2026-12-26，正式 API 集成专项 11 项通过，用时 13.9 秒，0 失败、0 重试、0 跳过。另在 Chromium 中执行 5 个隔离组件场景，用时 13.0 秒。正式 PJ-AUTO-016 至 018 的同版整页流程尚未运行，不计入 API 通过数。

## 受测范围

| 项目 | 版本和条件 |
| --- | --- |
| Project | 基线 `285f584590de5bf2b6d11a48a89858d8b92259a6` 加本次审核与跟进增量，见 [Project PR #76](https://github.com/yeying-community/project/pull/76) |
| API 受测源码快照 | 复制的工作树文件 SHA-256 为 `347353f0ca5cf6d3cb9a3ddfdcbe75e8fbbafe92b2d7b35015e61dc9a0f84956`，含未提交增量 |
| Tester | 基线 `086bd84c099a62059fc624540cbd9c103cdedfd9` 加[审核用例](../../products/project/tests/project-review.spec.ts)，该文件 SHA-256 为 `81b18a3af6432d31149540cdd8e5b059bf80e0cdf902973cde293fc9e1210532`，见 [Tester PR #110](https://github.com/yeying-community/tester/pull/110) |
| 运行模式 | 本地隔离 LaravelS 双 HTTP worker，PHP 8.4.23、MySQL 8.4.10、Redis 7.2.6。只监听回环地址临时端口，关闭定时器，使用一次性账号、凭据和结构化项目配置 |
| 浏览器 | Node.js 24.18.0，Playwright 1.63.0，Chromium 153.0.8010.12，无头，单 worker，禁用重试及录屏 |

正式用例由[用例目录](../test-cases/project.md)登记。当前 169 条逻辑用例，Playwright 发现 172 个测试，其中既有登录和导航的 4 条登记对应两个文件里的 7 个测试。发现数量不表示执行通过。PJ-AUTO-014 至 018 各发现一次。

## 结果

| 证据类型 | 用例和观察 |
| --- | --- |
| API integration | PJ-AUTO-001 至 003、005 至 007 共 6 项通过，覆盖配置、安全边界、执行与领取、关卡和跨页筛选 |
| API integration | PJ-AUTO-011 至 013 共 3 项通过，覆盖累计上限、暂停后观察、授权过期与人工续额 |
| API integration | PJ-AUTO-014 通过。非参与人被指派后收到待办，可退回但不能重发。重新指派、成员移除、失权拒绝与负责人的改派提示均经独立回读 |
| API integration | PJ-AUTO-015 通过。双请求只有一次更新成功，跟进跨修订提示复核，原版本处理被拒绝，人工记录结果后仍保持暂停且没有新运行 |
| 组件与真实 API | 复用 PJ-AUTO-016 至 018 的操作与断言，分别覆盖预算精度和版本冲突、键盘审核与跟进、390 像素只读布局。另测 360 像素长文本与并发、暂停恢复和乱序及失败重试，合计 5 项通过 |

浏览器验证用 Tester 本地临时入口挂载 Vue 2 源组件，使用隔离的真实 Project 接口和独立回读，头像、项目配置及部分宿主方法为替身，另注入网络失败和乱序响应。早期失败暴露了弹窗移除时的 DOM 插入错误，修复后复测通过。[Project 验证记录与截图](https://github.com/liuppx/project/tree/main/tests/playwright-results/2026-12-26)记录边界。没有启动前端开发服务器或构建制品，登录、整站路由、全局样式与真实成员选择器联动仍待匹配版本验收。

## 复跑

仅在明确配置 `PROJECT_BASE_URL` 的隔离实例上运行。先完成相关迁移和种子初始化，再执行 API 专项。浏览器命令需要同版本 Web 静态制品和登录入口。

```bash
./node_modules/.bin/playwright test --config=products/project/playwright.config.ts project-execution-budget.spec.ts project-automation.spec.ts project-review.spec.ts --grep 'PJ-AUTO-(00[123567]|01[12345])\b' --workers=1 --retries=0
./node_modules/.bin/playwright test --config=products/project/playwright.config.ts project-review.spec.ts --grep 'PJ-AUTO-01[678]\b' --workers=1 --retries=0
```

本次未跑完整 Project 批次，未访问生产或调用模型、GitHub 证据回调、真实 Tester 签名回调或 Deployer。用例清理项目，隔离服务、临时数据库、Redis 及凭据已回收。仅保留脱敏说明和选取的组件截图。
