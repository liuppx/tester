# Social 跨设备扫码登录运行手册

`SO-UI-011` 从桌面生成真实的 Social 登录二维码，在 Android 上完成扫码和 Node Passkey 验签，最后检查原桌面进入聊天页。手机执行器作为 Tester 的同机子进程运行。常规 Tester 批次缺少 `SOCIAL_PASSPORT_PHONE_WORKER` 时会跳过该用例。

## 执行机准备

- 已验证的平台是独立 Windows 执行机，Edge 用于桌面测试，Node.js 24.18.1 运行 Tester。Android Emulator 37.3.10 使用 Android 15（API 35）镜像，Appium 4.0.2 使用 UiAutomator2 10.4.2。Android 中装 Brave 1.100.62 和 KeePassDX Libre 4.5.9，界面语言用英文。
- 在隔离环境启动 Social、Node 及其数据库和 Mailpit。允许 Android 访问二维码中的 Node 授权域与 Social 回调域。以下示例把同机的回环端口转给 Android，端口可根据部署调整。服务地址应使用 `localhost` 或符合 WebAuthn 要求的 HTTPS 域名，已注册的 RP ID 必须与实际注册和授权页兼容。
- 在 Android 启用屏幕锁、测试指纹 `1` 和 KeePassDX 凭据提供方，创建仅供这条测试使用的金库。在隔离 Node 注册专用测试身份，用 Mailpit 确认邮箱，在同一个 Android Brave 中为该身份登记 Passkey。确认 Node 注册成功，记录该测试身份 DID，并用同一金库重复登录。桌面浏览器的虚拟认证器只能用于单端检查，无法在此 Android 中提供已登记的凭据。
- 从 Tester 仓库根目录执行 `npm install`。启动 Appium 并将其监听地址限制到 `127.0.0.1`，日志等级使用 `warn`，避免把截图数据写进调试日志。使用同一端口、同一台 emulator 调度单个批次。

## 运行

以下是 Windows PowerShell 示例。填写你实际部署的地址、设备与专用测试 DID。先启动 Brave，再设置 CDP 端口转发。密码如需自动解锁，通过受保护的执行环境提供 `TESTER_PHONE_VAULT_PASSWORD`，只允许英数字、下划线和短横线。也可以在批次开始前解锁测试金库。

```powershell
$env:SOCIAL_BASE_URL = 'http://localhost:18888'
$env:SOCIAL_WEB_URL = 'http://localhost:19453'
$env:TESTER_PHONE_NODE_ORIGIN = 'http://localhost:19411'
$env:TESTER_PHONE_SERIAL = 'emulator-5568'
$env:TESTER_PHONE_ADB = 'C:\Android\platform-tools\adb.exe'
$env:TESTER_PHONE_IDENTITY_DID = '<已登记的测试身份 DID>'
$env:TESTER_PHONE_VAULT_LABEL = '<Android 文件选择器中的金库文件名>'
$env:SOCIAL_PASSPORT_PHONE_WORKER = (Resolve-Path .\products\social\phone\passport-worker.cjs).Path

& $env:TESTER_PHONE_ADB -s $env:TESTER_PHONE_SERIAL get-state
& $env:TESTER_PHONE_ADB -s $env:TESTER_PHONE_SERIAL forward tcp:14729 localabstract:chrome_devtools_remote
Invoke-RestMethod http://127.0.0.1:14723/status | Select-Object -ExpandProperty value
npx playwright test --config products/social/phone/playwright.config.ts --repeat-each=3
```

Appium 示例命令为 `appium --address 127.0.0.1 --port 14723 --log-level warn`。更换 Appium 或 CDP 端口时，用 `TESTER_PHONE_APPIUM_URL` 或 `TESTER_PHONE_CDP_URL` 填完整的回环 HTTP origin。手机扫码页固定使用本机 `14730`，同时只能跑一轮。端口 `19411` 示例指 Node 前端，通过它访问 Node API。`19453` 是 Social 前端，`18888` 是这套隔离环境的 Social 后端。执行器会为扫码页和 URL 中的显式 `localhost` 端口建立 `adb reverse`。

## 判定和排查

| 现象 | 检查 |
| --- | --- |
| 用例显示跳过 | 检查手机执行器的绝对路径，以及 `SOCIAL_WEB_URL` 是否已加载 |
| Android QR scan failed | 查 `adb get-state`、Appium `/status`、Brave 调试端口、手机的相机权限、扫码页端口及 Node 授权地址是否匹配 |
| Node Passkey approval failed | 确认该 Android 能打开批准页，测试身份与 DID 一致，金库已能解锁，英文凭据界面及指纹 `1` 可用，核对 Node 的 WebAuthn 注册来源和 RP ID |
| Social callback failed | 确认 Android 能访问二维码对应的 Social 测试服务，且授权完成后保留手机页面直到回调成功 |
| 已回调但桌面超时 | 在原桌面会话检查 Social 的登录轮询与 `GET /api/user/self`，确认此次授权与桌面使用同一个会话 |

一轮通过要求执行器依次报告 `QR_DECODED`、`PASSKEY_APPROVED`、`SOCIAL_CALLBACK_ACCEPTED`，原桌面进入 `/#/home/chat` 并读到用户资料业务码 `200`。每次新跑使用 Playwright 的新浏览器上下文和新二维码。用例关闭 Playwright 截图留存、trace 和视频，只把本轮二维码在内存中交给执行器。设备、浏览器和认证方式升级后，先重新跑三轮再用于回归。

## 试点范围

当前仓库提供用例、已登记身份的运行执行器和独立 Playwright 配置。试点接手需先准备 Android 测试身份。隔离机原型注册脚本留作联调参考，首次初始化仍需按本手册登记。设备分配、失联重试、GPU 定时批次和报告汇总由后续部署评审决定。暂停试点时取消 `SOCIAL_PASSPORT_PHONE_WORKER`，常规批次继续运行其余用例。
