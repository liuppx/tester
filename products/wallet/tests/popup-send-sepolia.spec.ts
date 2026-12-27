/** WL-E2E-002 verifies popup broadcast and confirmation on public Sepolia. */
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { FetchRequest, JsonRpcProvider, Wallet, parseEther } from 'ethers';
import { localizedTitle } from '../../../shared/title';
import { test, expect, envFor } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import {
  byId, openPopup, openTransferPage, pickTransferNetwork, sendSw,
} from '../helpers/popup';

const PASSWORD = 'E2E-password-2026';
const AMOUNT = '0.000001';

// Importing the dedicated test key must not create a screenshot, video or trace.
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

test(localizedTitle(
  '【转账与交易 / E2E】 WL-E2E-002 在 Sepolia 广播交易并验证链上确认',
  'WL-E2E-002: broadcast a popup transaction on Sepolia and verify confirmation',
), async () => {
  test.setTimeout(180_000);
  const env = envFor('wallet');
  const rpcUrl = env['WALLET_SEPOLIA_RPC_URL']?.trim();
  test.skip(!rpcUrl, 'WALLET_SEPOLIA_RPC_URL not configured');
  const privateKey = env['WALLET_SEPOLIA_PRIVATE_KEY']?.trim();
  expect(Boolean(privateKey && /^0x[\da-fA-F]{64}$/.test(privateKey)),
    'Configure a dedicated WALLET_SEPOLIA_PRIVATE_KEY in the private environment file').toBe(true);
  const sender = new Wallet(privateKey!).address;
  const recipient = Wallet.createRandom().address;
  const rpc = new FetchRequest(rpcUrl!);
  rpc.timeout = 15_000;
  // Give each address time to connect on dual-stack networks. Scope this to
  // receipt and balance queries, leaving the extension's own RPC path intact.
  const Agent = new URL(rpcUrl!).protocol === 'https:' ? HttpsAgent : HttpAgent;
  const agent = new Agent({ keepAlive: true, autoSelectFamilyAttemptTimeout: 2500 });
  rpc.getUrlFunc = FetchRequest.createGetUrlFunc({ agent });
  const provider = new JsonRpcProvider(rpc, 11155111, { cacheTimeout: -1 });
  provider.pollingInterval = 2_000;
  let ctx: Awaited<ReturnType<typeof loadWalletContext>> | undefined;
  try {
    expect((await provider.getNetwork()).chainId).toBe(11155111n);
    expect(await provider.getCode(sender), 'Sepolia test account must have plain EOA state').toBe('0x');
    expect(await provider.getBalance(sender),
      `Fund dedicated Sepolia account ${sender} with at least 0.00003 test ETH`).toBeGreaterThanOrEqual(parseEther('0.00003'));
    const balanceBefore = await provider.getBalance(recipient);

    ctx = await loadWalletContext();
    await stubPublicEndpoints(ctx.context);
    const popup = await openPopup(ctx.context, ctx.extensionId);
    await byId(popup, 'welcomePage').waitFor({ state: 'visible' });
    await byId(popup, 'welcomeImportWalletBtn').click();
    await byId(popup, 'importPage').waitFor({ state: 'visible' });
    await byId(popup, 'importMethodPrivateKeyOption').click();
    await byId(popup, 'importPrivateKey').fill(privateKey!);
    await byId(popup, 'importAccountName').fill('Tester Sepolia');
    await byId(popup, 'importWalletPassword').fill(PASSWORD);
    await byId(popup, 'importBtn').click();
    await byId(popup, 'walletPage').waitFor({ state: 'visible', timeout: 30_000 });
    const configured = await sendSw<{ success: boolean; error?: string }>(popup, 'UPDATE_CUSTOM_NETWORK', {
      chainName: 'Sepolia', chainId: '0xaa36a7', rpcUrl: rpcUrl!, symbol: 'ETH',
    });
    expect(configured.success, configured.error).toBe(true);
    await openTransferPage(popup);
    const selector = await pickTransferNetwork(popup, rpcUrl!);
    await test.step('核对专用测试账户所在网络', async () => {
      await expect(selector.locator('.network-label')).toContainText('Sepolia');
    });
    await byId(popup, 'recipientAddress').fill(recipient);
    await byId(popup, 'amount').fill(AMOUNT);
    const transferErrors: string[] = [];
    const redactTransferError = (value: string) => value
      .replace(/https?:\/\/[^\s"'`]+/g, '[RPC endpoint]')
      .replace(/\b0x[\da-fA-F]{64}\b/g, '[redacted key]');
    popup.on('console', (message) => {
      if (message.type() === 'error') transferErrors.push(redactTransferError(message.text()));
    });
    popup.on('pageerror', (error) => transferErrors.push(redactTransferError(error.message)));
    await popup.addLocatorHandler(popup.locator('#passwordPromptModal'), async () => {
      await byId(popup, 'passwordPromptInput').fill(PASSWORD);
      await byId(popup, 'passwordPromptConfirm').click();
    });
    await byId(popup, 'sendBtn').click();
    const txItem = popup.locator(
      '#transactionList .transaction-item[data-tx-hash]:not([data-tx-hash=""])',
    ).first();
    try {
      await expect(txItem).toBeVisible({ timeout: 30_000 });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const recentErrors = [...new Set(transferErrors)].slice(-8);
      throw new Error([
        detail,
        recentErrors.length ? `Wallet console errors:\n${recentErrors.join('\n')}` : '',
      ].filter(Boolean).join('\n'));
    }
    const hash = await txItem.getAttribute('data-tx-hash');
    expect(hash).toMatch(/^0x[\da-fA-F]{64}$/);
    await test.step('核对 Sepolia 确认回执、交易详情和收款余额', async () => {
      const receipt = await provider.waitForTransaction(hash!, 1, 90_000);
      expect(receipt?.status).toBe(1);
      expect(receipt?.hash).toBe(hash);
      expect(await provider.getTransaction(hash!)).toMatchObject({
        from: sender, to: recipient, value: parseEther(AMOUNT), chainId: 11155111n,
      });
      expect(await provider.getBalance(recipient, receipt!.blockNumber)).toBe(
        balanceBefore + parseEther(AMOUNT),
      );
    });
  } finally {
    provider.destroy();
    agent.destroy();
    if (ctx) await teardownWalletContext(ctx);
  }
});
