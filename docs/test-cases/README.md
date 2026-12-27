# 端到端测试用例目录

本目录是 Tester 控制台“用例脑图”的内容来源，每个产品一份 Markdown。文档描述产品应有的端到端行为和运行前置条件；`products/<project>/tests/**/*.spec.ts` 是 Playwright 自动化实现。逻辑用例与 Playwright test 数量不是一一对应关系。

## 产品目录

| 产品 | 用例文档 |
| --- | --- |
| Book | [book.md](book.md) |
| Chat | [chat.md](chat.md) |
| Knowledge | [knowledge.md](knowledge.md) |
| Marketplace | [marketplace.md](marketplace.md) |
| Node | [node.md](node.md) |
| Orchestrator | [orchestrator.md](orchestrator.md) |
| Project | [project.md](project.md) |
| Router | [router.md](router.md) |
| Social | [social.md](social.md) |
| Wallet | [wallet.md](wallet.md) |
| Warehouse | [warehouse.md](warehouse.md) |

不要在本 README 或产品文档手工维护“当前通过率”。实时 pass/fail/skip 来自某次报告，应与运行模式、Tester 版本、产品 commit 和报告链接一起查看。用例文档中的“已实现”表示存在自动化映射，不代表最近一次运行通过，也不代表当前 GPU 环境具备所需依赖。

## 截图与敏感场景

普通用例使用项目根配置的 Playwright 失败截图。使用独立测试数据，在仓库内维护测试代码和规则，真实凭证只从受保护的运行配置读取。不要在用例标题、日志、断言消息或附件中输出凭证。

1. 自动截图会隐藏密码输入框、钱包地址等已知控件。可在产品页面用 `data-tester-private` 标记需要隐藏的元素。隐藏只在截图期间生效。
2. 若页面有额外敏感字段，在用例开始前关闭自动截图，再用 `attachMaskedScreenshot` 指定必须遮挡的元素。元素未出现时保留错误，不降级为未遮挡截图。普通 `testInfo.attach` 图片只供私有归档。
3. 无法可靠定位敏感内容时，在测试或测试组上设置 `{ tag: '@private-screenshot' }`。已有的高风险场景由 `scripts/publish-sanitized-report.py` 中的 `PRIVATE_SPEC` 兜底。重命名用例文件时同时核对策略。
4. 涉及有效登录二维码、真实密钥、助记词等不应留存的内容时，使用 `test.use({ screenshot: 'off', trace: 'off', video: 'off' })` 并避免手动采集，改用不含敏感值的阶段和业务结果断言。

示例中仅采集带有自定义遮挡的截图。将定位器替换为产品实际提供的字段。

```ts
import { attachMaskedScreenshot } from '../../../shared/screenshots';

test.use({ screenshot: 'off', trace: 'off', video: 'off' });
test('订单详情展示归属', async ({ page }, info) => {
  await page.goto('/orders/current');
  await attachMaskedScreenshot(page, info, [page.getByTestId('customer-email')]);
  await expect(page.getByTestId('owner')).toHaveText('测试用户');
});
```

新增规则时用合成数据验证一次失败路径，分别检查管理员报告和分享报告，确认预期遮挡、普通页面证据与受限附件的可见性。详见[报告运维手册](../operations/reports.md#自动分享规则)。

### 关键步骤截图

第一阶段仅在 Wallet、Warehouse、Router、Project 中使用 `shared/screenshots.ts` 的 `captureStep`。优先记录用户能看到的状态变化，例如上传后的文件行、排序结果或重新打开弹窗后的状态。保留业务断言，选择能说明结果的最小可见区域。使用固定短标签，不要拼接文件内容、账号或地址。

```ts
import { captureStep } from '../../../shared/screenshots';

await expect(dialog).toBeVisible();
await expect(dialog.getByRole('button', { name: '保存' })).toBeEnabled();
await captureStep(dialog, '确认保存前的设置', [dialog.getByLabel('邮箱')]);
```

第三个参数可省略。传入的遮挡元素必须可见，定位或截图失败时记录 `step-capture-failed`，不会退回整页截图。同一次执行的自动失败截图不会继承额外的遮挡，发布时只供管理员查看。若敏感内容可能在调用前出现，应提前禁用自动截图。标有 `@private-screenshot` 的用例跳过步骤采集。

新增试点文件时，先检查成功、失败、重试三种画面及遮挡效果，再按需将文件登记到 `scripts/publish-sanitized-report.py` 的 `STEP_SPECS`。未登记的步骤图只做私有归档。不要为截图增加固定等待时间，也不要用截图替代业务断言。采集截图不改变用例的真实度分类。

## 脑图解析格式

控制服务从产品 Markdown 读取二级标题作为功能模块，读取以下格式的三级标题作为用例节点：

```markdown
## 一、钱包登录

### RT-API-001 有效钱包可以登录

- 优先级:P0
- 类型:API
- 状态:✅ 已实现 — products/router/tests/auth.spec.ts
- 前置条件:Node 与 Router API 可达，测试钱包身份有效。
- 步骤:
  1. 创建登录 challenge。
  2. 使用对应钱包签名并提交。
- 预期结果:签发的会话身份与钱包地址匹配。
```

解析器要求 case ID 匹配大写字母/数字/连字符并以三位数字结尾，例如 `RT-API-001`。标题可读；字段标签固定为“优先级、类型、状态、前置条件、步骤、预期结果”。步骤使用 Markdown 有序列表。模块前未归属的用例会被归为“未分类”。

支持的用例状态口径：

- `✅ 已实现 — <spec 路径>`：至少一个自动化 spec 覆盖该逻辑行为。
- `⬜ 待实现`：尚无自动化实现。
- `🐞 已实现但被真实产品缺陷阻塞`：保留原断言，使用 `test.fixme` 等方式标记，不能伪装通过。
- 环境条件跳过要写清楚具体条件。跳过不等于通过；某次运行的实际跳过原因以 JUnit/报告为准。

## 更新与验证

新增或调整用例时，按这个顺序维护：

1. 确认行为来自当前产品代码、API 文档或可复现的业务规则；确认它值得作为 E2E 验收。
2. 找到或新增产品模块、唯一 ID 和具体前置条件；不要把密钥、账户密码或真实用户身份写入文档。
3. 编写/调整对应 Playwright spec，并让失败信息能指出产品行为或环境前置条件。
4. 本地运行 `python3 -m unittest scripts.test_tester_control -v`，确认脑图解析器读取新模块和 case 字段。
5. 在目标运行模式下跑对应项目，保留准确的 pass/fail/skip 和 source commit；更新 case 状态及对应实现路径。
6. 新增服务或跨产品调用时，同步维护 `local-test-dependencies.json`、`docs/project-dependency-map.json` 和[依赖关系文档](../integrations/project-dependency-map.md)。

运行环境和服务当前状态见[测试环境核查](../operations/test-environment.md)，产品依赖见[依赖关系](../integrations/project-dependency-map.md)。这两者不能由用例目录中的历史说明替代。
# 用例真实度分类

所有用例须遵循 [E2E 真实用户路径标准](../quality/e2e-authenticity.md)，并在条目中明确证据分类。只有真实产品 UI、核心产品服务和真实依赖链路共同参与的 `E2E local` 或 `E2E test`，才计入完整端到端覆盖。使用 fixture 替代核心服务的测试应标记为 `UI regression`、`API integration` 或 `unit/contract`，并链接对应的真实链路用例。

存量用例正在按项目和业务旅程分批复核。每个 mock 的用途和边界必须在项目文档中说明。不能仅根据 Playwright 的测试数量推断真实 E2E 覆盖率。
