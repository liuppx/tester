# 钱包 Wallet — 端到端测试用例

> 测试人员视角整理的**应有** E2E 用例清单,作为实现依据。
> 状态说明:✅ 已实现(链接到 spec) / ⬜ 待实现 / 🐞 已实现但被真实产品缺陷阻塞(`test.fixme`,产品修复后即恢复真跑)。
> 形态:浏览器扩展(popup + service worker + dApp provider)。基于 MV3,名称「夜莺钱包 / YeYing Wallet」,rdns `io.github.yeying`。
> 最后更新:2026-12-28

## 覆盖总览

| 模块                     | 用例数 | 已实现 | 待实现 |
| ------------------------ | ------ | ------ | ------ |
| 一、钱包创建与初始化     | 6      | 6      | 0      |
| 二、钱包导入             | 6      | 6      | 0      |
| 三、账户管理             | 5      | 5      | 0      |
| 四、网络管理             | 5      | 5      | 0      |
| 五、安全与锁定恢复       | 5      | 5      | 0      |
| 六、转账与交易           | 10     | 10     | 0      |
| 七、消息签名与授权       | 5      | 5      | 0      |
| 八、dApp 连接与 Provider | 13     | 13     | 0      |
| 九、错误、异常与安全边界 | 4      | 4      | 0      |
| 十、云端密钥托管与恢复   | 17     | 17     | 0      |
| 十一、身份验证与通行密钥 | 4      | 4      | 0      |
| 十二、MPC 多方签名       | 10     | 10     | 0      |
| **合计**                 | **90** | **90** | **0**  |

> Wallet 登录交互验收见 `products/wallet/LOGIN_ACCEPTANCE.md`，云端密钥托管验收见 `products/wallet/CUSTODY_ACCEPTANCE.md`。本表列出的 17 条托管用例覆盖配置、启停、密文完整性、恢复原 DID、跨设备写入冲突、旧版钱包重新关联与改密保护。Node 授权和托管接口使用测试替身。真实 Node、通行密钥、UCAN 权限校验和远端持久化仍需单独联调。

> 编号说明:`WL-UI-*` 为 popup 内交互;`WL-DAPP-*` 为经 `window.ethereum` / 审批窗的 dApp 交互;`WL-E2E-*` 为跨真实链/网络的端到端流程。
> 通用前置(除特别说明外均适用):已通过 `WALLET_EXTENSION_PATH` 指向钱包源码目录;用 `loadWalletContext()` 启动带扩展的持久化 Chromium;`stubPublicEndpoints` 屏蔽 YeYing 公共端点以保证用例可离线运行。
> 现有 dApp 相关用例(WL-DAPP-006/007/008)在 node/router/warehouse 三个站点各有一份等价实现,链接列出三处;Router 使用 `ROUTER_WEB_URL` 指向独立 SPA,未配置时兼容回退 `ROUTER_BASE_URL`。缺少对应站点环境变量时自动跳过。

---

## 一、钱包创建与初始化

### WL-UI-001 欢迎页 → 新建钱包 → 设置密码 → 进入主页

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-create.spec.ts
- 前置条件:全新安装、无既有钱包。
- 步骤:
  1. 打开 `chrome-extension://<id>/html/popup.html`,标题应为「夜莺钱包」。
  2. `#welcomePage` 可见,`#welcomeCreateWalletBtn` 文案为「新建钱包」,点击。
  3. `#setPasswordPage` 可见,填写 `#setWalletName`,点击 `#setPasswordBtn`。
  4. 在 `#passwordPromptInput` 填入密码,点击 `#passwordPromptConfirm`。
- 预期结果:`#walletPage` 在 30s 内可见;`#accountAddress` 为截断地址形式 `0x1234…abcd`(`…` 或 `...`)。

### WL-UI-002 创建后关闭并重开弹窗仍停留主页(状态持久化)

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-create.spec.ts
- 前置条件:已按 WL-UI-001 创建钱包。
- 步骤:
  1. 关闭 popup 页面(不销毁浏览器上下文)。
  2. 重新打开 popup URL。
- 预期结果:直接落在 `#walletPage`,无需重新创建,说明钱包状态已持久化到 `chrome.storage`。

### WL-UI-003 设置密码页自动填充 `hd-NNNN` 钱包名且可编辑

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-create.spec.ts
- 前置条件:处于 `#setPasswordPage`。
- 步骤:
  1. 观察 `#setWalletName` 默认值,应匹配 `^hd-\d{4}$`。
  2. 覆盖填入自定义名称并继续。
- 预期结果:默认名格式正确;自定义名生效并沿用到主页账户名。

### WL-UI-004 popup 视口与上下文形态符合预期

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-create.spec.ts
- 前置条件:无。
- 步骤:
  1. 断言 popup 默认视口为 380×600。
  2. 断言 `loadWalletContext()` 返回的 `extensionId` 匹配 `^[a-z]{32}$`、`userDataDir` 含 `yeying-wallet-e2e-`、`context` 有效。
- 预期结果:形态稳定,契约不漂移。

### WL-UI-005 设置密码时两次输入不一致 / 空密码被拒绝

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-set-password-validation.spec.ts
- 前置条件:处于设置密码流程。
- 步骤:
  1. 提交空密码,或(若有确认框)两次输入不一致。
  2. 观察提示。
- 预期结果:不进入 `#walletPage`,给出明确错误提示(toast 或字段校验),密码未被设置。

### WL-UI-036 钱包存储读取失败时可安全重试并解锁原账户

- 优先级:P0
- 类型:UI 回归
- 状态:✅ 已实现于 [popup-storage-retry.spec.ts](../../products/wallet/tests/popup-storage-retry.spec.ts)
- 前置条件:独立 Chromium 配置，加载 Wallet 源码并拦截外部网络。
- 步骤:
  1. 创建钱包并记录账户标识和地址，锁定钱包并关闭弹窗。
  2. 让扩展后台下一次读取 `wallets` 失败，重新打开弹窗。
  3. 检查错误提示和可用操作，点击“重新读取”，再输入正确密码解锁。
- 预期结果:读取失败时显示请勿卸载插件的提示，隐藏欢迎页、导入页和密码框。重试后进入解锁页，解锁后的账户标识和地址与原账户一致。
- 故障只注入一次。测试结束关闭临时浏览器并清理配置。该用例模拟读取失败，不模拟浏览器实际删除数据库。

---

## 二、钱包导入

### WL-UI-006 助记词导入并派生正确地址

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-import.spec.ts
- 前置条件:无既有钱包;使用已知助记词 `test test ... junk`(Hardhat/Anvil 账户 #0)。
- 步骤:
  1. 欢迎页点击 `#welcomeImportWalletBtn` 进入 `#importPage`。
  2. 确认默认 tab 为助记词(`.import-tab.active[data-type=mnemonic]`)。
  3. 填 `#importMnemonic`、`#importAccountName`、`#importWalletPassword`,点击 `#importBtn`。
- 预期结果:落在 `#walletPage`;`#accountAddress` 截断形式包含 `0xf39`…`92266`。

### WL-UI-007 私钥导入得到对应账户

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-import-privatekey.spec.ts
- 前置条件:准备一个已知私钥及其期望地址。
- 步骤:
  1. 进入 `#importPage`,点击「私钥」tab(`.import-tab[data-type=privateKey]`)。
  2. 在 `#importPrivateKey` 填入私钥,填账户名与密码,点击 `#importBtn`。
- 预期结果:落在 `#walletPage`,`#accountAddress` 为该私钥对应地址的截断形式。

### WL-UI-008 备份文件 / Keystore 导入

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-import-file.spec.ts
- 前置条件:准备一份包含钱包账户和 Wallet Identity 的加密备份文件及其解密口令。
- 步骤:
  1. 进入 `#importPage`,点击外层「备份文件」来源 tab(`.import-source-tab[data-source=file]`),`#fileImportSection` 显示。
  2. 选择备份文件、输入口令并提交(「导入备份」)。
  3. 在全新扩展上下文查询恢复后的 Wallet Identity。
- 预期结果:成功恢复其中账户,落在 `#walletPage`,账户列表与备份一致；`walletIdentityId` 与导出设备保持一致。
- **任务 239 回归**:导出会校验并重新包裹 Wallet Identity 私钥；历史 Identity 仍由旧钱包密码保护时可输入旧密码修复，旧密码不可得时允许仅恢复钱包账户并明确提示 Identity 未恢复。自动化用例覆盖正常的跨设备账户 + Wallet Identity 往返；旧密码修复和降级恢复由产品仓库单元/控制器测试覆盖。
- **恢复登录回归**:导入后通过 dApp 的 `wallet_requestPermissions` 授权 `identity.basic`，检查 Wallet Identity 登录 Presentation 的 audience、nonce、DID 文档签名和 Presentation 签名；锁定钱包后输入密码仍可继续身份登录。
- **修复记录(云端恢复改造回归,已修)**:导入页改为「来源 tab(助记词/私钥·备份文件·云端恢复)+ 方式 tab(助记词/私钥)」两级后,`import-wallet-controller.js:handleImportWallet` 曾只按 `.import-method-tab.active`(默认恒为 mnemonic)推导 `importType`,从不根据 `source==='file'` 路由 → 点击「导入备份」实际走了助记词分支,因助记词为空报「请输入助记词」并返回。修复:`importType = source === 'file' ? 'file' : <方式 tab 类型>`,文件导入分支已完整支持(`importAccountsFile`)。修复后本用例移除 `test.fixme` 恢复真跑,导出→导入整程通过。

### WL-UI-035 错误密码 / 篡改备份文件不得产生部分恢复

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-import-backup-integrity.spec.ts
- 前置条件:准备一份有效的加密备份及一份 AES-GCM 密文被修改的副本;导入设备为空。
- 步骤:依次使用错误密码导入有效文件、再以正确密码导入被篡改文件。
- 预期结果:两次都停留在导入页;不显示钱包主页、不创建钱包或身份，错误必须可见。

### WL-UI-009 导入非法助记词报错且不进入主页

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-import-negative.spec.ts
- 前置条件:无。
- 步骤:
  1. 助记词 tab 填入词数错误 / 含非 BIP-39 词的字符串,提交。
- 预期结果:停留在导入页,给出「助记词无效」类错误提示,不创建账户。

### WL-UI-010 导入非法私钥报错

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-import-negative.spec.ts:61
- 前置条件:无。
- 步骤:
  1. 私钥 tab 填入长度/格式非法的私钥,提交。
- 预期结果:停留在导入页并提示格式错误,不创建账户。

---

## 三、账户管理

### WL-UI-011 新增第二个 HD 派生账户并从顶部切换

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-accounts.spec.ts
- 前置条件:已创建 HD 钱包(仅 1 个账户)。
- 步骤:
  1. `#accountHeader` 打开切换菜单,确认仅 1 项;点击 `#manageAccountsBtn` 进 `#accountsPage`。
  2. 点击「添加账户」行,填 `#newAccountName`,`#confirmCreateAccount` 确认(如弹密码框则填密码)。
  3. 回主页后从 `#accountHeader` 切换到另一账户。
- 预期结果:账户列表出现 2 行;切换后 `#accountName` 变为另一账户名。

### WL-UI-012 账户详情页重命名并持久化

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-accounts.spec.ts
- 前置条件:至少 1 个账户。
- 步骤:
  1. 进 `#accountsPage`,点击账户项打开 `#accountDetailPage`。
  2. 点 `#editAccountNameBtn`,在 `#accountDetailNameInput` 填新名(≤20 字),点 `#saveAccountNameBtn`。
- 预期结果:`#accountDetailNameText` 显示新名并持久化。

### WL-UI-013 删除 / 移除账户

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-accounts.spec.ts
- 前置条件:至少 2 个账户(避免删除唯一账户)。
- 步骤:
  1. 触发删除,弹出 `#deleteAccountModal`,核对 `#deleteAccountName` / `#deleteAccountAddress`。
  2. 点 `#confirmDeleteAccount`(必要时输入密码)。
- 预期结果:该账户从列表移除;若删除的是当前账户则自动切到其他账户;取消(`#cancelDeleteAccount`)则不删除。

### WL-UI-014 账户详情展示收款二维码并复制地址

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-account-detail.spec.ts:33
- 前置条件:至少 1 个账户。
- 步骤:
  1. 进 `#accountDetailPage`,确认 `#accountDetailQr` 渲染二维码、`#accountDetailAddress` 显示完整地址。
  2. 点 `#copyAccountAddressBtn` 复制地址。
- 预期结果:二维码可见;复制后剪贴板为该账户完整地址,并有复制成功提示。

### WL-UI-015 导出账户

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-account-detail.spec.ts:94
- 前置条件:已创建钱包。
- 步骤:
  1. 在账户管理页点 `#accountsExportBtn`(或详情页 `#exportAccountQrBtn`),按需输入密码。
- 预期结果:生成可再导入的备份/二维码,内容与当前账户一致,且需密码校验。

---

## 四、网络管理

### WL-UI-016 新增自定义网络并切换

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-network.spec.ts
- 前置条件:已创建钱包;对自定义 RPC 地址提供 JSON-RPC 桩(返回 `eth_chainId` 等)。
- 步骤:
  1. 网络选择器 → `.network-option-manage` 进 `#networkManagePage`。
  2. `#networkAddBtn` → `#networkFormPage`,填名称/RPC/ChainId/符号,`#saveNetworkBtn`。
  3. 返回后在选择器中选中该网络。
- 预期结果:新网络出现在 `#networkManageList`;切换后 `.network-label` 显示其名称。

### WL-UI-017 编辑已有自定义网络

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-network.spec.ts:174
- 前置条件:已存在一个自定义网络。
- 步骤:
  1. 进 `#networkManagePage`,进入该网络编辑,修改名称/RPC/符号并保存。
- 预期结果:列表与选择器反映更新后的字段;切换后标签为新名称。

### WL-UI-018 删除自定义网络

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-network.spec.ts:256
- 前置条件:已存在一个自定义网络且当前未激活它。
- 步骤:
  1. 在 `#networkManagePage` 删除该网络并确认。
- 预期结果:该网络从列表与所有选择器移除;不影响默认网络。

### WL-UI-019 默认网络存在且可切换

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-network.spec.ts:309
- 前置条件:全新钱包(未加自定义网络)。
- 步骤:
  1. 打开网络选择器,查看内置网络。
  2. 在以太坊主网与 YeYing 主网之间切换。
- 预期结果:内置至少含「以太坊主网」与「YeYing 主网」;切换后标签与 `chainId` 相应变化。

### WL-UI-020 切换到不可达 RPC 网络时失败并回退

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-network.spec.ts
- 前置条件:添加一个 RPC 不可达(不打桩)的自定义网络。
- 步骤:
  1. 尝试切换到该网络(触发对新 RPC 的 `eth_chainId`)。
- 预期结果:切换失败并给出错误提示,当前网络回退为切换前的网络,不出现空白/卡死。

---

## 五、安全与锁定恢复

### WL-UI-021 输入密码查看助记词与私钥

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-security.spec.ts
- 前置条件:HD 钱包已解锁。
- 步骤:
  1. 账户管理页点 `.view-mnemonic-btn`,在 `#passwordPromptModal` 输入密码。
  2. `#secretDisplayValue` 展示 12/15/18/21/24 词助记词;关闭。
  3. 点 `.view-private-key-btn`,输入密码,`#secretDisplayValue` 展示 `0x`+64 hex 私钥。
- 预期结果:助记词词数合法、私钥格式正确;均需密码校验后才展示。

### WL-UI-022 修改密码后旧密码失效、新密码可解锁

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-security.spec.ts
- 前置条件:钱包已解锁。
- 步骤:
  1. 设置页 `#changePasswordBtn` → `#changePasswordModal`,填旧/新/确认密码,`#confirmChangePasswordBtn`。
  2. 锁定钱包;先用旧密码解锁,再用新密码解锁。
- 预期结果:旧密码无法解锁(停留 `#unlockPage`);新密码进入 `#walletPage`。

### WL-UI-023 锁定 → 解锁 → 错误密码 toast → SW 被杀恢复

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-lock-unlock.spec.ts
- 前置条件:钱包已创建并解锁,记录当前地址。
- 步骤:
  1. 菜单 `#lockWalletBtn` 锁定,重开弹窗落在 `#unlockPage`。
  2. 输错密码 → `#globalToast` 含「密码错误」;正确密码 → `#walletPage`。
  3. 经 CDP 关闭扩展 service worker,重开弹窗,再次用密码解锁。
- 预期结果:SW 被回收后仍能凭密码 + `chrome.storage` 恢复到**同一账户**;`#globalWaitingOverlay` 不卡住。

### WL-UI-024 使用错误密码查看私钥/助记词被拒绝

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-security.spec.ts
- 前置条件:钱包已解锁。
- 步骤:
  1. 触发查看私钥/助记词,在 `#passwordPromptModal` 输入**错误**密码确认。
- 预期结果:不展示 `#secretDisplayModal`,给出密码错误提示;敏感信息不泄露。

### WL-UI-025 修改密码时旧密码错误被拒绝

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-security.spec.ts
- 前置条件:钱包已解锁。
- 步骤:
  1. `#changePasswordModal` 中 `#oldPasswordInput` 填错误旧密码,新密码合法,提交。
- 预期结果:修改失败并提示旧密码错误;原密码仍有效(可用原密码解锁)。

---

## 六、转账与交易

### WL-UI-026 转账表单跨弹窗关闭/重开保留输入

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-transfer-form.spec.ts
- 前置条件:钱包已解锁。
- 步骤:
  1. `#transferBtn` 进 `#transferPage`,填 `#recipientAddress` 与 `#amount`。
  2. 关闭 popup 页面,重开。
- 预期结果:重开自动回到 `#transferPage` 且字段值保留;未触发重新锁定;后退返回 `#walletPage`。

### WL-E2E-001 独立 EVM 链广播交易并验证回执和余额

- 优先级 P0，类型 E2E。
- 实现位于 `products/wallet/tests/popup-send-tx.spec.ts`。
- 每次执行在回环地址的随机端口启动 Ganache，使用公开测试助记词初始化独立链和测试余额。用例结束后关闭浏览器、RPC 客户端和链。
- 导入测试助记词，通过钱包注册本地网络，并通过转账页网络选择器切换网络。
- 填写收款地址和金额，通过钱包提交交易。遇到解锁提示时输入测试密码。
- 验证活动列表的交易哈希，并通过独立 RPC 查询交易，核对发送方、接收方、金额和链 ID。
- 等待一个确认，核对成功回执和收款余额的精确增量。
- 测试链实际执行钱包签名后的交易。公共网络的可达性和手续费变化可通过另行配置的在线测试评估。

### WL-E2E-002 Sepolia 公网广播与确认

- 实现位于 `products/wallet/tests/popup-send-sepolia.spec.ts`，配置 `WALLET_SEPOLIA_RPC_URL` 后执行。
- 在部署目录 `.env.local` 中配置专用账户的 `WALLET_SEPOLIA_PRIVATE_KEY`，账户至少持有 0.00003 Sepolia ETH。账户应具有普通 EOA 状态。
- 通过钱包导入账户并切换到 Sepolia，每次向随机测试收款地址转账 0.000001 ETH。
- 验证活动列表交易哈希、一个链上确认、成功回执、交易双方、金额、链 ID 和收款余额增量。
- 通过独立 RPC 客户端核验链上结果，每个候选地址的连接尝试允许 2.5 秒，单次查询超时仍为 15 秒。链 ID、账户状态和余额等只读查询遇到连接超时、连接重置或 DNS 瞬断时最多重试一次，并在最终失败时指出 RPC 查询阶段。钱包仍使用配置的 RPC 直接广播，交易确认等待不会重试，避免产生重复交易。余额不足、RPC 限流和持续连接故障均以失败反馈。
- 该流程导入专用私钥，关闭截图、视频、Trace 和手册采集。报告保留网络与链上断言步骤。

### WL-UI-027 收款地址非法(EIP-55 校验和)被拒绝

- 优先级:P0
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-transfer-address-validation.spec.ts
- 前置条件:钱包已解锁并进入转账页。
- 步骤:
  1. `#recipientAddress` 填入混合大小写但校验和错误的地址(改动某一位),填合法金额,`#sendBtn`。
  2. 另测:填入长度错误/含非 hex 字符的地址。
- 预期结果:拒绝提交并提示地址无效;纯大小写(全大写/全小写)地址应放行,混合大小写强制 EIP-55 校验。

### WL-UI-028 金额超过余额 / 余额不足提示

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-send-insufficient.spec.ts
- 前置条件:钱包已解锁,已知当前余额(可对 `eth_getBalance` 打桩)。
- 步骤:
  1. 转账页填入大于余额的金额并提交。
- 预期结果:阻止发送并提示余额不足 / 无法覆盖金额+gas,不产生广播。

### WL-UI-029 交易详情页展示

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-tx-detail.spec.ts
- 前置条件:活动列表中至少有一笔交易。
- 步骤:
  1. 点击 `#transactionList` 中的交易项进入 `#transactionDetailPage`。
  2. 核对哈希、状态、from/to、网络、区块、时间与浏览器链接(`#txDetailHash` / `#txDetailStatus` / `#txDetailFrom` / `#txDetailTo` / `#txDetailNetwork` / `#txDetailExplorerLink` 等)。
- 预期结果:各字段与该交易一致;`#txDetailCopyHash` 等复制按钮可用;浏览器链接指向正确 explorer。

### WL-UI-030 清空交易历史

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-clear-transactions.spec.ts:33
- 前置条件:活动列表非空。
- 步骤:
  1. 点 `#clearTransactionsBtn` 并确认。
- 预期结果:`#transactionList` 清空(或仅清本地记录),操作有确认防误触。

### WL-UI-031 添加 ERC-20 代币并展示余额

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-token.spec.ts
- 前置条件:钱包已解锁;对代币合约的 `balanceOf`/元数据 RPC 打桩。
- 步骤:
  1. 代币 tab 点 `#tokenAddBtn` 进 `#tokenAddPage`,填 `#tokenAddressInput`(可自动带出 symbol/decimals),`#saveTokenBtn`。
- 预期结果:`#tokenList` 出现该代币并展示余额;`#cancelTokenBtn` 可取消不添加。

### WL-UI-032 转账 ERC-20 代币

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-token.spec.ts
- 前置条件:已添加一个 ERC-20 代币且账户持有余额(可打桩)。
- 步骤:
  1. 转账页将资产切换到该代币(`#transferTokenSymbol`),填收款地址与金额,提交。
- 预期结果:构造 ERC-20 `transfer` 调用而非原生转账,数额按 decimals 换算正确,进入待广播/审批流程。

### WL-UI-033 通讯录新增联系人并在转账中选用

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-contacts.spec.ts:24
- 前置条件:钱包已解锁。
- 步骤:
  1. 进 `#contactsPage`,`#openAddContactBtn` 打开 `#contactEditorModal`,填 `#contactNameInput` / `#contactAddressInput`,保存。
  2. 转账页经 `#contactSelectorBtn` 选中该联系人。
- 预期结果:联系人出现在 `#contactsList`;选用后 `#recipientAddress` 自动填入其地址。

---

## 七、消息签名与授权

### WL-DAPP-001 dApp `personal_sign` 审批通过返回 65 字节签名

- 优先级:P0
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/popup-signature.spec.ts
- 前置条件:钱包已创建解锁;在受控 https 源打开空白页,provider 已注入。
- 步骤:
  1. `eth_requestAccounts` → 审批窗 `#approveConnect` 批准。
  2. `personal_sign(msg, account)` → 审批窗(`type=sign_message`)`#signRequest` 可见 → `#approveSign`。
- 预期结果:dApp 收到 `0x`+130 hex(65 字节)签名。

### WL-DAPP-002 dApp `personal_sign` 用户拒绝返回 4001

- 优先级:P0
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-reject.spec.ts
- 前置条件:同 WL-DAPP-001,已连接。
- 步骤:
  1. 发起 `personal_sign`,在签名审批窗点 `#rejectSign`。
- 预期结果:dApp 侧 Promise 以 EIP-1193 `4001`(用户拒绝)reject;不产生任何签名。

### WL-DAPP-003 `eth_signTypedData_v4` 审批通过(EIP-712)

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-typed-data.spec.ts
- 前置条件:已连接。
- 步骤:
  1. 以合法 EIP-712 typed data 调 `eth_signTypedData_v4`。
  2. 审批窗(`type=sign_typed_data`)核对域/结构化字段后 `#approveSign`。
- 预期结果:返回合法 65 字节签名;审批窗对 typed data 做结构化展示而非原始串。

### WL-DAPP-004 SIWE(EIP-4361)消息结构化展示并签名

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-siwe.spec.ts
- 前置条件:已连接。
- 步骤:
  1. 以标准 SIWE 文本发起 `personal_sign`。
  2. 审批窗 `#siweSection` 展示 domain/address/nonce/uri/chainId/issuedAt/expiration 等(`#siweDomain` / `#siweNonce` / `#siweUri` …)。
  3. 核对后 `#approveSign`。
- 预期结果:SIWE 字段解析正确并逐项展示;必要时给出告警(`#siweWarnings`);签名有效。

### WL-DAPP-005 ReCap(EIP-5573)能力结构化展示

- 优先级:P2
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-recap.spec.ts:25
- 前置条件:已连接;SIWE 资源含 `urn:recap:` 能力串。
- 步骤:
  1. 发起带 ReCap 的 SIWE 签名请求。
  2. 审批窗 `#recapSection` 展示解析出的能力列表(`#recapList`)。
- 预期结果:ReCap 能力被结构化解析展示,原始串可查(`#recapRaw`),用户可据此判断授权范围。

---

## 八、dApp 连接与 Provider

### WL-DAPP-006 钱包向 dApp 注入 `window.ethereum`(YeYing provider)

- 优先级:P0
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-node.spec.ts、products/wallet/tests/dapp-router.spec.ts、products/wallet/tests/dapp-warehouse.spec.ts
- 前置条件:对应站点可达(否则跳过);钱包已解锁。
- 步骤:
  1. 新标签打开目标 SPA,等待内容脚本注入 provider。
  2. 读取 `window.ethereum` 的 `isYeYing` / `isMetaMask` 标识和 `request` 方法。
- 预期结果:`isYeYing===true`、`isMetaMask` 假值、`request` 可调用,未被任何 shim 覆盖。当前新钱包默认网络为非 EVM 的知行图测试网,此用例不要求存在 EVM `chainId`;EIP-1193 链 ID 行为由 WL-DAPP-011/012 专项验证。

### WL-DAPP-007 EIP-6963 `announceProvider` 被 dApp 发现

- 优先级:P0
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-node.spec.ts、products/wallet/tests/dapp-router.spec.ts、products/wallet/tests/dapp-warehouse.spec.ts
- 前置条件:同上。
- 步骤:
  1. 页面派发 `eip6963:requestProvider`,监听 `eip6963:announceProvider`。
- 预期结果:收到 detail.info:`name==='YeYing Wallet'`、`rdns==='io.github.yeying'`、`uuid` 为 36 位、`icon` 为 `data:image/svg+xml`。

### WL-DAPP-008 `eth_requestAccounts` 弹审批窗并批准返回账户

- 优先级:P0
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-node.spec.ts、products/wallet/tests/dapp-router.spec.ts、products/wallet/tests/dapp-warehouse.spec.ts
- 前置条件:钱包已解锁;站点可达。
- 步骤:
  1. dApp 调 `eth_requestAccounts`。
  2. 捕获审批窗(`type=connect`),点 `#approveConnect`。
- 预期结果:dApp 收到长度 1 的账户数组,元素匹配 `^0x[\da-fA-F]{40}$`。

### WL-DAPP-009 连接请求被拒绝返回 4001

- 优先级:P0
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-reject.spec.ts
- 前置条件:钱包已解锁。
- 步骤:
  1. dApp 调 `eth_requestAccounts`,在审批窗点 `#rejectConnect`。
- 预期结果:dApp Promise 以 `4001` reject;`eth_accounts` 仍返回空;站点未被授权。

### WL-DAPP-010 EIP-2255 权限:request / get / revoke

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-permissions.spec.ts
- 前置条件:钱包已解锁。
- 步骤:
  1. `wallet_requestPermissions({ eth_accounts: {} })` → 审批批准。
  2. `wallet_getPermissions` 读取当前权限。
  3. `wallet_revokePermissions({ eth_accounts: {} })` 撤销后再读。
- 预期结果:批准后 getPermissions 含 `eth_accounts`;撤销后不再包含,`eth_accounts` 回到空。

### WL-DAPP-011 `wallet_switchEthereumChain`(EIP-3326)审批 + chainChanged

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-chain.spec.ts
- 实现说明:当前实现由后台 `chain-handler.js` 直接处理,不弹审批窗(无 `#addChainRequest` 等 UI);已知链静默切换并广播 `chainChanged`,未知链返回 4902。用例据实断言该行为。
- 前置条件:已连接;目标链已存在于钱包。
- 步骤:
  1. dApp 监听 `chainChanged`,调 `wallet_switchEthereumChain({ chainId })`。
  2. 审批窗批准。
- 预期结果:切换成功;dApp 收到 `chainChanged` 且 `ethereum.chainId` 更新为目标链;切换未知链应返回 4902。

### WL-DAPP-012 `wallet_addEthereumChain`(EIP-3085)审批

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-chain.spec.ts
- 实现说明:当前实现由后台 `chain-handler.js` 直接处理,不弹 `#addChainRequest` 审批窗;校验参数后静默添加并切换到新链,广播 `chainChanged`。用例据实断言该行为。
- 前置条件:已连接;目标链尚未添加。
- 步骤:
  1. dApp 调 `wallet_addEthereumChain(params)`。
  2. 审批窗 `#addChainRequest` 展示 `#chainName` / `#chainId` / `#chainRpcUrl` / `#chainSymbol` / `#chainExplorer`,点 `#approveAddChain`。
- 预期结果:新链加入钱包网络列表;字段与请求一致;`#rejectAddChain` 则不添加。

### WL-DAPP-013 `wallet_watchAsset`(EIP-747)审批

- 优先级:P2
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-watch-asset.spec.ts:65
- 前置条件:已连接。
- 步骤:
  1. dApp 调 `wallet_watchAsset`(ERC-20)。
  2. 审批窗 `#watchAssetRequest` 展示 `#assetAddress` / `#assetSymbol` / `#assetDecimals` / `#assetImage`,点 `#approveWatchAsset`。
- 预期结果:代币加入代币列表;`#rejectWatchAsset` 则不加入并返回 false。

### WL-DAPP-014 `eth_sendTransaction` 从 dApp 触发交易审批窗

- 优先级:P1
- 类型:E2E local
- 状态:✅ 已实现 — products/wallet/tests/dapp-send-tx.spec.ts
- 前置条件:每次运行启动独立 Ganache EVM 链，导入仅用于测试的公开助记词并连接本地 RPC；dApp 页面是本地受控客户端 harness，不拦截 Wallet Provider 请求或 RPC 交易广播。
- 步骤:
  1. dApp 调 `eth_sendTransaction(tx)`。
  2. 审批窗(`type=transaction`)`#transactionRequest` 展示 `#txTo` / `#txValue` / `#txGasLimit` / `#txGasPrice` / `#txData`,点 `#approveTx`。
- 预期结果:批准后真实交易经 Wallet 签名并广播到本地 EVM；dApp 收到的哈希与独立 JSON-RPC 读取的交易一致，回执成功且收款余额增加。当前用例只证明批准分支。拒绝交易的独立验证尚未实现。

### WL-DAPP-015 已连接站点管理:查看与撤销授权

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-sites.spec.ts
- 前置条件:已至少授权一个 dApp 源。
- 步骤:
  1. 进 `#sitesPage`,`#authorizedSitesList` 含该源;打开 `#siteDetailModal` 核对 `#siteDetailOrigin` / `#siteDetailAddress`(及 UCAN 会话信息)。
  2. 点 `#revokeSiteDetailBtn` 撤销。
- 预期结果:撤销后该源从列表移除;该站点后续请求需重新走连接审批。

### WL-DAPP-016 钱包锁定时 dApp 请求触发解锁审批窗

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-unlock.spec.ts
- 前置条件:已授权站点,但钱包当前处于锁定态。
- 步骤:
  1. dApp 发起需私钥的请求(如 `personal_sign`)。
  2. 出现解锁审批窗(`type=unlock`),`#unlockReason` 说明来源/方法,填 `#unlockPassword` 点 `#approveUnlock`。
- 预期结果:解锁后原请求继续完成;`#cancelUnlock` 则原请求以拒绝/错误返回。

### WL-DAPP-017 连接后切换账户触发 accountsChanged

- 优先级:P2
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-accounts.spec.ts:77
- 前置条件:dApp 已连接,钱包有 ≥2 账户。
- 步骤:
  1. dApp 监听 `accountsChanged`;在 popup 切换当前账户。
- 预期结果:dApp 收到 `accountsChanged`,新数组首项为切换后的账户地址。

### WL-DAPP-018 未连接时 `eth_accounts` 返回空数组

- 优先级:P2
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-accounts.spec.ts:58
- 前置条件:钱包已解锁但该源未授权。
- 步骤:
  1. dApp 直接调 `eth_accounts`(不先 requestAccounts)。
- 预期结果:返回 `[]`,不弹审批窗,不泄露地址。

---

## 九、错误、异常与安全边界

### WL-DAPP-019 链不匹配的提示与处理

- 优先级:P1
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-chain.spec.ts
- 前置条件:已连接;dApp 期望链与钱包当前链不同。
- 步骤:
  1. dApp 在链 A 状态下请求属于链 B 的操作(或 SIWE 带不同 chainId)。
- 预期结果:钱包给出链不匹配提示或引导切链(`wallet_switchEthereumChain`),不静默在错误链上签名/发交易。

### WL-DAPP-020 审批窗关闭/超时视为拒绝

- 优先级:P2
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-approval-lifecycle.spec.ts:44
- 前置条件:已解锁。
- 步骤:
  1. dApp 发起需审批的请求,不点批准/拒绝,直接关闭审批窗(或等待超时)。
- 预期结果:dApp Promise 以用户拒绝/超时错误 reject,不留下悬挂请求,后续请求可正常发起。

### WL-DAPP-021 同源并发/重复请求复用同一审批窗

- 优先级:P2
- 类型:DAPP
- 状态:✅ 已实现 — products/wallet/tests/dapp-approval-lifecycle.spec.ts:86
- 前置条件:已解锁(对应钱包审批复用回归)。
- 步骤:
  1. 同一源短时间内连续发起两次需审批请求。
- 预期结果:复用同一审批窗(不叠开多窗);处理一个后另一个按序处理或合并,不产生错乱/丢失。

### WL-UI-034 连续多次错误解锁密码的处理

- 优先级:P2
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/popup-lock-unlock.spec.ts:116
- 前置条件:钱包已锁定。
- 步骤:
  1. 在 `#unlockPage` 连续多次输入错误密码。
- 预期结果:每次均提示「密码错误」且不清空输入;不因多次失败泄露信息或误解锁;如有节流/延迟策略则按策略生效。

---

## 十、云端密钥托管与恢复

> 详细验收步骤见 `products/wallet/CUSTODY_ACCEPTANCE.md`。托管请求由 `helpers/custody.ts` 的 `stubCustody` 拦截，扩展负责真实加密、解密及本地存储。CUST-073 还验证 PKCE、原 DID 和身份登录签名。CUST-074 至 CUST-084 使用每例独立的内存记录表和临时浏览器配置，结束时清理配置并丢弃记录。全程无需真实账户或通行密钥。

### CUST-001 默认配置

- 优先级:P0
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-config.spec.ts:33
- 前置条件:全新安装、无既有钱包。
- 步骤:
  1. `sendSw('CUSTODY_GET_SETTINGS')` 读取默认托管配置。
- 预期结果:`endpoint==='https://node.yeying.pub'`;`ucanResource==='custody'`、`ucanAction==='write'` 固定;`enabled===false`;`lastBackupAt===''`、`lastStatus===null`(未开启)。

### CUST-002 地址校验(配置弹窗)

- 优先级:P1
- 类型:UI
- 状态:✅ 已实现 — products/wallet/tests/custody-config.spec.ts:55
- 前置条件:钱包已创建并解锁。
- 步骤:
  1. 设置页 → `#custodyDetailBtn` → `#custodyConfigBtn` 打开 `#custodyConfigModal`。
  2. `#custodyEndpointInput` 填非法 URL(`not a valid url`),`#custodySaveBtn` 保存。
  3. 填合法且带多余末尾斜杠的 URL(`https://custody.example.com///`)保存。
- 预期结果:非法 URL 被 `readCustodyForm`(`new URL()`)拒绝,弹窗保持打开、存储 endpoint 不变;合法 URL 保存后经 SW `normalizeEndpoint` 去除末尾 `/`(`https://custody.example.com`),弹窗关闭;`ucanResource/ucanAction` 不随地址编辑改变。

### CUST-011 未绑定通行证开启被拒

- 优先级:P0
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-enable-disable.spec.ts:45
- 前置条件:钱包已解锁;stub 托管状态 `passkeyBound:false`。
- 步骤:
  1. `sendSw('CUSTODY_ENABLE', { password, endpoint })`。
- 预期结果:`success:false` 且错误含「打开托管服务前，请先绑定通行证」;**不发生** `POST /custody/secrets`(不上传密文);`settings.enabled` 保持 false。

### CUST-012 锁定 + 错误密码开启被拒

- 优先级:P0
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-enable-disable.spec.ts:68
- 前置条件:钱包已解锁后 `LOCK_WALLET` 锁定(清空 keyring 与密码缓存)。
- 步骤:
  1. 以**错误**密码 `sendSw('CUSTODY_ENABLE', { password, endpoint })`。
- 预期结果:在读取密钥阶段即失败(`createWalletInstance` 解密失败),`success:false` 且错误为规范化「Invalid password / 密码错误」;托管主机**零 HTTP 请求**(证明本地 UCAN/解密门槛拦截,而非 stub-miss);`settings.enabled` 保持 false。
- 备注:钱包解锁态下 keyring 会缓存已解锁账户,`getUnlockedCoordinatorSigningAccount` 不再校验密码,故错误密码用例必须先锁定钱包方能复现。

### CUST-030 读取托管记录(恢复令牌)

- 优先级:P0
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-recovery-integrity.spec.ts:59
- 前置条件:stub `GET /custody/recovery/secrets` 返回 1 条记录 + `identityDid`。
- 步骤:
  1. `sendSw('CUSTODY_LIST_SECRETS', { endpoint, recoveryToken })`。
- 预期结果:`success:true`,`secrets.records` 含该 `walletId`,`identityDid` 透传;作为 stub 拦截 SW fetch 的正向对照。

### CUST-050 密码错误恢复被拒

- 优先级:P0
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-recovery-integrity.spec.ts:83
- 前置条件:以正确口令加密的有效 HD 密文置于恢复记录。
- 步骤:
  1. 以**错误**密码 `sendSw('CUSTODY_RESTORE_SECRET', { walletId, password, endpoint, recoveryToken })`。
- 预期结果:`success:false` 且错误匹配 `/Invalid password or corrupted data/`(证明密文已取回并真正进入解密且失败,而非网络/stub-miss);不导入任何钱包(`GET_CURRENT_ACCOUNT` 地址为空)。

### CUST-051 密文篡改被拒

- 优先级:P0
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-recovery-integrity.spec.ts:110
- 前置条件:对有效密文中部翻转一字符(破坏 AES-GCM 认证)。
- 步骤:
  1. 以正确密码对被篡改密文发起恢复。
- 预期结果:`success:false` 且错误匹配 `/Invalid password or corrupted data/`(GCM 认证失败同错误面);不导入任何钱包。

### CUST-052 未知版本 / 字段缺失被拒

- 优先级:P1
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-recovery-integrity.spec.ts:141
- 前置条件:构造 5 种结构缺陷密文(均以正确口令加密,能解密但结构非法)。
- 步骤:
  1. 逐一恢复:错误 version / 缺 wallet / 缺 accounts / 缺 identities / 缺 mnemonic。
- 预期结果:前四者错误匹配 `/托管记录格式不受支持/`,缺 mnemonic 匹配 `/托管记录缺少助记词/`(证明 `validateCustodySecret` 真正执行);均不导入钱包。

### CUST-053 地址不匹配被拒

- 优先级:P1
- 类型:API(SW)
- 状态:✅ 已实现 — products/wallet/tests/custody-recovery-integrity.spec.ts:179
- 前置条件:助记词有效但记录首账户地址填成另一地址(派生结果不匹配)。
- 步骤:
  1. 以正确密码发起恢复。
- 预期结果:`success:false` 且错误含「地址校验失败」;不导入钱包。

### CUST-073 新设备云端恢复后以原 Wallet Identity 登录

- 优先级:P0
- 类型:端到端(UI + 托管服务 + dApp Provider)
- 状态:✅ 已实现 — products/wallet/tests/custody-identity-login-recovery.spec.ts
- 前置条件:设备 A 使用 HD 助记词创建 Wallet Identity；设备 B 为干净扩展上下文；Node 授权与托管 HTTP 使用 `stubCustody`。
- 步骤:
  1. 设备 A 创建 HD 钱包和 Wallet Identity，通过 `CUSTODY_ENABLE` 向 stub 上传加密快照；检查上传请求不包含明文助记词或 DID。
  2. 设备 B 从欢迎页选择云端恢复，完成 `identity.basic` + `custody.recovery` 授权请求、PKCE callback/exchange，并确认记录显示原 DID。
  3. 输入原钱包密码恢复钱包，在 `IDENTITY_LIST` 检查原 DID 被选中且控制公钥存在。
  4. dApp 请求 `wallet_identity` 权限并发起身份登录。
- 预期结果:账户地址和 DID 与设备 A 完全一致；Presentation 的 audience、nonce、scope 与请求一致，身份文档和 Presentation 两份签名均通过 Ed25519 验证，响应不泄露私钥或助记词。
- 边界:Node/托管接口由 stub 验证客户端协议，不代表真实 Node、Passkey 或生产环境联调已通过。

### CUST-070 关闭托管保留备份，确认后独立删除

- 优先级:P0
- 类型:E2E（真实扩展和模拟托管服务）
- 状态:✅ 已实现于 [custody-enable-disable.spec.ts](../../products/wallet/tests/custody-enable-disable.spec.ts)
- 前置条件:钱包已解锁，模拟服务支持版本校验并报告已绑定通行密钥。
- 步骤:
  1. 上传加密快照并记录版本。从设置页关闭托管，检查云端记录。
  2. 在详情页取消删除，再确认删除，核对钱包标识及版本，输入密码。
- 预期结果:关闭托管、取消删除均不发 DELETE。确认并验证密码后只发送一次带原版本的 DELETE。

### CUST-071 删除失败保留开启

- 优先级:P1
- 类型:API（扩展后台）
- 状态:✅ 已实现于 [custody-enable-disable.spec.ts](../../products/wallet/tests/custody-enable-disable.spec.ts)
- 前置条件:同 CUST-070，模拟服务对 DELETE 返回 HTTP 500。
- 步骤:
  1. 通过 `CUSTODY_ENABLE` 成功上传，取得云端版本。
  2. 明确确认删除，检查删除请求、操作结果和本地开关。
- 预期结果:只发出一次携带原版本的删除请求，操作返回失败，本地开关保持开启。

### CUST-074 两台设备恢复后拒绝过期更新和删除

- 优先级:P0
- 类型:集成（真实扩展后台、两份浏览器配置和模拟托管服务；恢复阶段经后台消息注入）
- 状态:✅ 已实现于 [custody-version.spec.ts](../../products/wallet/tests/custody-version.spec.ts)
- 前置条件:A 和 B 使用独立的 Chromium 配置，仅共享本例的模拟托管服务；本用例隔离验证版本冲突，完整欢迎页、身份授权和 PKCE 用户路径由 CUST-077 验收。
- 步骤:
  1. A 创建钱包并开启托管。测试通过恢复消息将备份写入 B 的空配置，确认 B 只发出 GET，未自动开启托管。
  2. A 新增 HD 子账户并创建身份，锁定再解锁。检查自动上传的版本和账户、身份数量。
  3. B 查询最新状态后尝试上传和显式删除，两个请求继续使用旧版本并被拒绝。重新打开弹窗进入托管详情。
  4. A 锁定并关闭弹窗。B 再次恢复最新记录，主动开启托管并核对云端记录。
  5. 回到 A 重开弹窗，解锁并核对原钱包、地址、账户数量及选中的身份。再新增一个子账户，锁定并解锁以触发自动同步。
- 预期结果:B 首次恢复产生独立的本地钱包 ID。A 的更新使用首次上传的版本。B 的过期写入和删除均被拒绝，远端记录不变，重开详情可见先导出再恢复的提示。B 再次恢复并确认同步后仍只有原云端记录，包含两个账户和一份身份。回到 A 时显示解锁页，原钱包和身份仍可用。A 使用旧版本自动上传时显示冲突，本机保留三个账户，云端保留 B 同步的两个账户。

### CUST-075 缺少本机版本或服务尚未升级时禁止写入

- 优先级:P0
- 类型:API（扩展后台）
- 状态:✅ 已实现于 [custody-version.spec.ts](../../products/wallet/tests/custody-version.spec.ts)
- 前置条件:本机没有已确认版本，模拟服务已有同地址、不同钱包 ID 的记录，密文无效。
- 步骤:
  1. 依次尝试开启托管和删除备份，检查提示。
  2. 分别模拟同一地址匹配多份记录、列表不完整、从列表查询到读取密文期间记录被更新或删除，每次尝试开启。
  3. 将服务能力切换为 `versionedWrites=false`，再次尝试开启。
- 预期结果:密文无效时提示无法核对已有备份。缺少版本时禁止删除。列表不完整或有多个匹配时提示无法确定备份，读取期间记录变更时提示冲突。旧服务提示等待升级。服务只收到读取请求，本地开关保持关闭。

### CUST-076 改密后须手动确认更新备份

- 优先级:P0
- 类型:API（扩展后台）
- 状态:✅ 已实现于 [custody-version.spec.ts](../../products/wallet/tests/custody-version.spec.ts)
- 前置条件:已创建钱包，模拟服务支持版本校验并报告已绑定通行密钥。
- 步骤:
  1. 成功开启托管后修改本机密码，用新密码重新解锁。
  2. 检查详情提示、上传次数和远端版本，再用新密码手动同步。
- 预期结果:重新解锁后显示“立即同步”提示，远端版本保持不变，只有首次开启的上传请求。确认同步成功后版本更新，提示消失。

### CUST-077 旧版恢复的钱包核对一致后只读关联已有备份

- 优先级:P0
- 类型:E2E（真实扩展 UI、两份独立浏览器配置和模拟 Node / 托管服务）
- 状态:✅ 已实现于 [custody-version.spec.ts](../../products/wallet/tests/custody-version.spec.ts)
- 前置条件:A 和 B 使用隔离的临时 Chromium 配置，共享同一份模拟托管记录；B 的身份授权页面和 PKCE 兑换由 Node fixture 模拟，fixture 通过 `custody.recovery` 授权返回 A 的身份和备份。
- 步骤:
  1. A 通过弹窗创建钱包，测试通过扩展后台创建身份，再从设置页开启托管并保存云端快照。
  2. B 在另一份干净浏览器配置中选择云端恢复，打开身份授权页，批准 `identity.basic` 和 `custody.recovery`，完成回调与 PKCE 兑换。
  3. B 在恢复列表选择 A 的记录并输入原钱包密码。核对地址与 DID 和 A 相同，B 的本地钱包 ID 不同。
  4. 仅清除 B 的云端版本标记以模拟旧版扩展升级后的状态，重载弹窗，从托管设置页开启托管。
  5. 重载后再次核对开关、地址、钱包 ID 和 DID。通过账户管理 UI 新增子账户，锁定并重新解锁。
- 预期结果:B 首次关联时读取并本地解密原记录，核对恢复资料完全一致后保存云端版本；只允许 GET，不发 POST 或 DELETE，云端记录及 B 本地钱包 ID 均不变。重载后开关、账户和 DID 仍存在。后续新增账户并重新解锁后只发出一次带原 `expectedUpdatedAt` 的更新，仍使用 A 的云端 `walletId`，远端保持一条记录并含两个账户和一份身份。
- 覆盖边界:真实 Wallet 扩展 UI 和两个隔离的 Chromium 配置参与执行；Node 授权、Passkey 断言和托管 HTTP 由本地 fixture 模拟，不计为部署 Node / 真实硬件 Passkey 联调证据。

### CUST-078 同地址备份内容有差异时保留本机和云端资料

- 优先级:P0
- 类型:UI（真实扩展和模拟托管服务）
- 状态:✅ 已实现于 [custody-version.spec.ts](../../products/wallet/tests/custody-version.spec.ts)
- 前置条件:模拟服务中已有一份仅含主账户的有效备份。
- 步骤:
  1. 仅在临时配置中模拟旧版未保存版本且未开启托管，在本机新增一个子账户。
  2. 从设置页开启托管，输入钱包密码。检查开关状态和提示，刷新弹窗再次查看提示。
  3. 尝试删除备份并检查请求、本机账户数量和云端记录。
- 预期结果:设置页提示资料有差异，重载后仍提示先导出本机钱包。开关保持关闭，删除被拒绝。核对期间只发出 GET，本机保留两个账户，云端原备份仍只有一个账户。

### CUST-079 从账户管理导入旧文件后保留新凭证和云端版本

- 优先级:P0
- 类型:E2E（真实扩展和模拟托管服务）
- 状态:✅ 已实现于 [custody-integrity.spec.ts](../../products/wallet/tests/custody-integrity.spec.ts)
- 前置条件:保存含身份的旧文件，补充凭证并启用托管。
- 步骤:
  1. 从账户管理选择旧文件，填写密码，确认导入。
  2. 确认弹窗提示“已保留本机资料”，再锁定并重新解锁。
- 预期结果:本地钱包、账户、身份、选择状态、备份版本的完整摘要相同。云端密文及版本不变，无额外上传。

### CUST-080 校验失败不留下部分账户，按原链恢复主账户

- 优先级:P0
- 类型:API（真实扩展和模拟托管服务）
- 状态:✅ 已实现于 [custody-integrity.spec.ts](../../products/wallet/tests/custody-integrity.spec.ts)
- 前置条件:准备具有真实派生地址的 EVM 和 Tron 测试账户。
- 步骤:
  1. 依次恢复外层绑定地址错误、第二个账户派生地址错误的记录。
  2. 恢复有效的 Tron 主账户。
- 预期结果:两次拒绝均不更改本机和云端，有效恢复的链与地址正确。

### CUST-081 两台设备相同索引不同链，拒绝覆盖并保留旧版本

- 优先级:P0
- 类型:API（真实扩展和模拟托管服务）
- 状态:✅ 已实现于 [custody-integrity.spec.ts](../../products/wallet/tests/custody-integrity.spec.ts)
- 前置条件:两个临时配置从同一云端钱包开始。
- 步骤:
  1. B 新增 EVM 子账户，A 在同一索引新增 Tron 子账户并上传。
  2. B 尝试恢复，再尝试上传。
- 预期结果:恢复被拒绝，本机完整摘要和已保存版本不变，B 的过期上传被拒绝，云端原样保留。

### CUST-082 云端与本机密码分开校验，恢复后仍可改密

- 优先级:P0
- 类型:API（真实扩展和模拟托管服务）
- 状态:✅ 已实现于 [custody-integrity.spec.ts](../../products/wallet/tests/custody-integrity.spec.ts)
- 前置条件:A 托管含身份的钱包，B 持有不同密码的钱包且已解锁。
- 步骤:
  1. B 仅用 A 的密码恢复，再同时提供两个密码。
  2. 再次改密、锁定、解锁和导出。
- 预期结果:第一次拒绝且无变动。第二次成功，改密后能完整导出两个钱包和一个身份，原云端备份不变。

### CUST-083 仅剩子账户时补回主账户

- 优先级 P0
- 类型 E2E（两个隔离的 Chromium 配置）
- 已实现于 [custody-integrity.spec.ts](../../products/wallet/tests/custody-integrity.spec.ts)
- 扩展后台用同一公开测试助记词和两个密码准备数据。A 仅保留主账户并导出加密文件，B 仅保留索引 2 的子账户。
- 从 B 的解锁页进入账户管理，用两个密码导入同一文件两次，随后锁定、关闭并重开弹窗。
- 首次导入一个账户，再次导入零个。B 用本机密码解锁后仍只有一个钱包，钱包 ID 不变。索引 0、2 和原始地址均保留，无托管写入或删除。

### CUST-084 从旧文件补回索引为 2 的子账户

- 优先级 P0
- 类型 E2E（两个隔离的 Chromium 配置）
- 已实现于 [custody-integrity.spec.ts](../../products/wallet/tests/custody-integrity.spec.ts)
- 扩展后台用同一公开测试助记词和两个密码准备数据。A 仅保留索引 2 的子账户并导出加密文件，B 仅保留主账户。
- 从 B 的解锁页进入账户管理，用两个密码导入同一文件两次，随后锁定、关闭并重开弹窗。
- 首次导入一个账户，再次导入零个。B 用本机密码解锁后仍只有一个钱包，钱包 ID 不变。索引 0、2 和原始地址均保留，无托管写入或删除。

## 十一、钱包身份验证与通行密钥

### WL-ID-001 邮箱验证码在关闭弹窗后可继续验证

- 优先级:P1
- 类型:UI regression（真实钱包弹窗 + Node/邮箱 fixture）
- 状态:✅ 已实现 — products/wallet/tests/identity-email-verification-resume.spec.ts
- 前置条件:使用全新扩展配置创建并解锁 HD 钱包，通过设置页选择并持久化中文；Node API 和邮箱页面由隔离 fixture 提供固定验证码；通过 Chrome `action.openPopup()` 打开真实工具栏弹窗。本用例只验证弹窗关闭后的钱包状态恢复，不证明 Node 邮件链路。
- 步骤:
  1. 打开设置中的钱包身份验证，填写用户名、测试邮箱和身份服务地址并提交。
  2. 完成钱包密码确认和账户关联，等待 Node fixture 创建邮箱验证码事务。
  3. 打开隔离测试邮箱页面，确认 Chrome 自动关闭真实工具栏弹窗，并读取验证码；关闭测试邮箱后重新打开 Wallet 工具栏弹窗。
  4. 检查钱包显示“继续验证”，继续原验证事务并提交邮箱验证码。
- 预期结果:真实工具栏弹窗随标签页切换关闭；重开后 Wallet 恢复待验证状态并沿用同一 `verificationId`；fixture 仅收到一次验证码申请和一次验证码确认；验证完成后钱包身份状态变为已验证。真实服务链路由 WL-ID-002 覆盖。

### WL-ID-002 通过 Node SMTP 和 Mailpit 查收验证码后继续验证

- 优先级:P1
- 类型:E2E local（真实钱包 UI + 本地 Node + SMTP + Mailpit）
- 状态:🧪 新增 — products/wallet/tests/identity-email-verification-local.spec.ts；仅本地源码模式运行
- 前置条件:使用本地源码启动器运行；`TEST_ENV=local`；钱包扩展指向当前 Wallet 源码，并通过设置页选择并持久化中文；本地 Node API 使用隔离数据库并配置 SMTP 指向 loopback Mailpit；Node API 和 Mailpit 地址均为 loopback；Node 邮件发送已启用。Chrome 工具栏弹窗不继承 Playwright 普通页面的 locale，语言需要由真实用户设置保存。
- 步骤:
  1. 创建全新钱包，在身份设置中输入唯一 `example.test` 邮箱、唯一用户名和本地 Node 地址。
  2. 通过真实钱包弹窗完成账户关联和邮箱验证请求，等待本次请求的邮件进入 Mailpit。
  3. 切换到 Mailpit 收件箱，确认 Chrome 自动关闭工具栏弹窗。按本次唯一收件人搜索，点击唯一匹配的邮件，从纯文本正文读取验证码。
  4. 重新打开钱包工具栏弹窗，确认仍显示原邮箱和“继续验证”，提交刚收到的验证码。
  5. 检查钱包显示已验证，并清理本轮扩展配置和隔离 Node 数据。
- 预期结果为 Node 通过 SMTP 投递邮件，切换标签页后钱包恢复待验证状态，首次收到的验证码即可完成验证。仅访问本地 Node 和 Mailpit。健康检查只判断服务可用性，验证码必须来自浏览器中可见的邮件正文。此流程关闭截图、录像、Trace 和手册采集，避免留存邮件主题和正文。Node 或 Mailpit 未就绪时记为环境阻塞。

### WL-UI-152 通行密钥列表可进入简化的添加页

- 优先级:P1
- 类型:UI regression
- 状态:✅ 已实现 — products/wallet/tests/popup-passkey-type-selector.spec.ts
- 前置条件:在隔离 Chromium 配置中加载中文 Wallet 插件。直接触发通行密钥管理入口，跳过邮箱身份验证。无需 Node 服务或硬件认证器。
- 步骤:
  1. 确认列表页显示刷新按钮，添加表单隐藏。点击页头加号。
  2. 确认名称选填，不存在“使用方式”下拉框，显示系统选择方式、多凭证与可信设备说明。输入名称。
  3. 返回列表，再次点击加号。
- 预期结果:独立添加页显示简化表单及启用的添加按钮。重新进入时名称清空。380×600 弹窗内无横向溢出，说明文字与底部添加按钮不重叠。此用例仅验证导航与展示，实际 WebAuthn 创建由 WL-ID-003 覆盖。

### WL-ID-003 本机与外部通行密钥可同时登记并独立撤销

- 优先级:P1
- 类型:UI integration（真实 Wallet 签名 + Chromium WebAuthn + Node API fixture）
- 状态:✅ 已实现 — products/wallet/tests/passkey-multiple-authenticators.spec.ts
- 前置条件:全新 Chromium 配置加载当前 Wallet 源码，创建并解锁钱包，生成真实钱包身份。使用 CDP 虚拟 CTAP2 认证器，分别配置 internal 和 USB transport 且支持用户验证。Node API 使用内存 fixture，阻断公共网络，直接进入通行密钥管理以隔离邮箱验证流程。
- 步骤:
  1. 启用本机虚拟认证器，从 Wallet 添加页输入名称并确认钱包密码，完成真实 `navigator.credentials.create()` 调用。
  2. 移除浏览器本机虚拟认证器，保留 fixture 内已登记记录。启用 USB 虚拟认证器，为同一 DID 添加第二个命名凭证。
  3. 刷新列表，检查两个独立凭证及名称。通过 UI 撤销第一个凭证，确认钱包密码，再次刷新列表。
- 预期结果:注册请求均不预设 attachment，确认请求分别报告浏览器实际返回的 platform 和 cross-platform。请求包含真实身份动作签名，浏览器返回的 clientData 中 challenge 和插件 origin 与本次请求一致。两个 credential ID 不同且均归属同一 DID。撤销确认提示说明同一凭证的同步副本也将失效。撤销仅改变第一个记录，第二个仍可管理且其虚拟认证器中凭证保留。清理阶段删除整个临时浏览器配置及 fixture 数据。
- 覆盖边界:此用例没有替换浏览器 WebAuthn API，但 Node fixture 仅核对协议字段，不执行生产 Node 的动作签名或 attestation 密码学校验。未覆盖真实手机扫码、操作系统指纹、云同步或撤销后登录拒绝。这些结果需要真实服务及设备场景验证，不能由虚拟认证器通过推断。

## 十二、MPC 多方签名

### WL-MPC-001 两个独立插件通过本地协调器完成 2-of-2 消息签名

- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/wallet/tests/mpc-local-signing.spec.ts
- 前置条件:本地 node 协调器及其数据库已启动，已安装 Tester 的 Chromium，使用当前 wallet 源码及其 CGGMP24 WASM。
- 步骤:在两个独立浏览器配置中创建临时账户，创建并接受邀请，等双方都得到完整分片。dApp 连接群组地址，经审批连续签署一条文本消息和一条十六进制编码的消息。
- 预期结果:两条签名均为 65 字节，按各自原始字节恢复出的地址都等于群组地址。受邀方从协调器读到两笔已完成的签名请求及相同签名。

### WL-MPC-002 受邀方发起 EIP-712 签名

由受邀方连接测试 dApp 并审批结构化消息。用 ethers 分别验证原消息与修改后的消息，只有原消息应恢复出群组地址。

### WL-MPC-003 签署 EIP-1559 交易

在 Ethereum 网络上调用 `eth_signTransaction`。解码返回的原始交易，核对发送方、收款方、链 ID、nonce、金额、gas 上限、两项费用和 calldata。该用例只调用签名接口。

### WL-MPC-004 用户拒签

记录当前钱包的协调器请求列表，在审批窗口拒绝一条新消息。dApp 应收到错误码 4001，另一成员查询到的请求 ID 集合应与拒签前一致。

### WL-MPC-005 门限与重复成员

尝试创建门限为 1 的钱包，再尝试通过重复填写同一地址（含不同大小写）创建门限为 3 的钱包。前者应收到最小门限错误，后者应收到超出实际参与人数的错误。

### WL-MPC-006 取消建组邀请

在受邀方接受之前检查发起方的签名就绪状态，再取消会话。预期当前没有完整分片，协调器确认取消，受邀方重新查询邀请时该钱包已消失。

### WL-MPC-007 2-of-2 缺一名签名者

双方建组完成后关闭受邀方浏览器。发起方审批签名后应收到超时错误，协调器应仅有一条待处理请求，签名字段为空。

### WL-MPC-008 2-of-3 由两名在线成员完成签名

- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/wallet/tests/mpc-local-signing.spec.ts
- 前置条件:三个独立的 Chromium 配置加载 Wallet 插件，通过本机 Node 协调器创建 2-of-3 钱包，三方都完成创建。
- 步骤:
  1. 关闭第二名成员的浏览器，由第三名成员连接 dApp 并审批签名。
  2. 先让第一名成员加入签名。收到协调器成功响应后才放行第三名成员的加入请求。
  3. 用另一条消息再次签名，交换两人的加入顺序。只控制请求先后，使用协调器真实响应。
- 预期结果:两次请求都在正常时限内返回签名。分别用 ethers 验证原消息，恢复的地址均为群组地址。第二名成员始终离线。

### WL-MPC-009 离线参与方重启后完成原签名请求

- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/wallet/tests/mpc-local-signing.spec.ts
- 前置条件:同 WL-MPC-001。两个插件完成 2-of-2 建组。
- 步骤:关闭受邀方浏览器。由发起方审批一条新的消息，等待 dApp 调用超时并关闭页面。记录该次新增的唯一待签请求 ID。用原浏览器配置重新打开受邀方插件并解锁。
- 预期结果:受邀方离线时该请求没有签名。解锁后双方能读取相同请求 ID、完成状态及相同签名，用原消息验签恢复出的地址等于群组地址。

### WL-MPC-010 两个参与方在签名轮次中先后重启

- 优先级:P0
- 类型:E2E
- 状态:✅ 已实现 — products/wallet/tests/mpc-local-signing.spec.ts
- 前置条件:同 WL-MPC-001。两个插件完成 2-of-2 建组。
- 步骤:关闭 B。A 审批消息，等待 dApp 超时，确认本机已发送首轮消息后关闭 A。用原配置启动并解锁 B，确认 B 在同一请求下已接收和发送协议消息，请求仍在等待，然后关闭 B。分别用原配置重启并解锁两个插件。
- 预期结果:两个插件各自查到同一条新增请求，其 ID 保持不变、状态已完成、签名相同，并且原消息的签名可恢复出群组地址。

从 Tester 根目录运行。每次执行会创建新的本地协调器会话，浏览器临时配置在结束时清理。WL-MPC-001 至 004、009 和 010 在同一 worker 内复用已就绪的钱包。单独复跑某个场景时，在命令末尾加上例如 `--grep WL-MPC-003`。

```sh
WALLET_EXTENSION_PATH="$PWD/../wallet" WALLET_MPC_LOCAL_URL=http://127.0.0.1:8100 \
  npx playwright test --config=products/wallet/playwright.config.ts mpc-local-signing.spec.ts --output=results/mpc-local
```
