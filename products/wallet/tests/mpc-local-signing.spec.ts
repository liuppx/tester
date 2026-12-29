import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { Wallet, Transaction, getAddress, getBytes, hexlify, toUtf8Bytes, verifyMessage, verifyTypedData } from 'ethers';
import { test as base, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { sendSw, switchToEthereumNetwork } from '../helpers/popup';
import { localizedTitle } from '../../../shared/title';

const endpoint = process.env.WALLET_MPC_LOCAL_URL;
const password = randomUUID() + 'Aa!';

async function send(page: Page, type: string, data: Record<string, unknown> = {}) {
  const response = await sendSw<any>(page, type, data, { retries: 0 });
  expect(response?.success, `${type}: ${response?.error ?? 'missing response'}`).toBe(true);
  return response;
}

async function participant(label: string) {
  const ctx = await loadWalletContext({ launchOptions: { timeout: 30_000 } });
  try {
    const page = await ctx.context.newPage();
    // Access runtime messaging without keeping a wallet popup open during dApp approval.
    await page.goto(`chrome-extension://${ctx.extensionId}/icon16.png`);
    const signer = Wallet.createRandom();
    await send(page, 'IMPORT_PRIVATE_KEY_WALLET', { accountName: label, privateKey: signer.privateKey, password });
    await send(page, 'UPDATE_MPC_SETTINGS', { updates: { coordinatorEndpoint: endpoint } });
    return { ...ctx, page, address: signer.address };
  } catch (error) {
    await teardownWalletContext(ctx);
    throw error;
  }
}

async function reopenParticipant(member: Participant) {
  // Keep the same fixture object so teardown closes the new context on failure, too.
  const reopened = await loadWalletContext({ userDataDir: member.userDataDir });
  Object.assign(member, reopened);
  member.page = await member.context.newPage();
  await member.page.goto(`chrome-extension://${member.extensionId}/icon16.png`);
  await send(member.page, 'UNLOCK_WALLET', { password });
}

type Participant = Awaited<ReturnType<typeof participant>>;
type Members = [Participant, Participant, ...Participant[]];
type Group = { members: Members; walletId: string; address: string };

function createOptions(members: Participant[], threshold: number) {
  return { name: 'Local MPC', threshold, participants: members.slice(1).map(p => p.address), password, coordinatorEndpoint: endpoint };
}

async function invites(peer: Participant, walletId: string) {
  const { items } = await send(peer.page, 'MPC_LIST_INVITES', { password });
  return items.filter((item: { payload: { walletId: string } }) => item.payload.walletId === walletId);
}

async function withMembers(count: 2 | 3, use: (members: Members) => Promise<void>) {
  const members: Participant[] = [];
  try {
    for (let i = 0; i < count; i++) members.push(await participant('Member ' + (i + 1)));
    const [creator, peer, ...others] = members;
    if (!creator || !peer) throw new Error('MPC requires at least two members');
    await use([creator, peer, ...others]);
  } finally {
    await Promise.all(members.map(teardownWalletContext));
  }
}

async function createGroup(members: Members, threshold: number): Promise<Group> {
  const { wallet } = await send(members[0].page, 'CREATE_MPC_WALLET', createOptions(members, threshold));
  for (const peer of members.slice(1)) {
    await expect.poll(async () => (await invites(peer, wallet.id)).length).toBe(1);
    const [invite] = await invites(peer, wallet.id);
    await send(peer.page, 'MPC_ACCEPT_INVITE', { payload: invite.payload, notificationUid: invite.notificationUid, password });
  }
  let address = '';
  await expect.poll(async () => {
    const diagnoses = await Promise.all(members.map(async ({ page }) =>
      (await send(page, 'MPC_DIAGNOSE_WALLET', { walletId: wallet.id })).diagnosis));
    if (diagnoses.some(d => d.auxInfoStatus === 'failed')) {
      const audit = await Promise.all(members.map(member => sessionAuditSummary(member, wallet.keygenSessionId)));
      throw new Error(`${diagnoses.map(d => d.signingUnavailableReason).join(', ')}; audit=${JSON.stringify(audit)}`);
    }
    address = diagnoses[0].address;
    return diagnoses.every(d => d.canSign && d.hasCompleteKeyShare && d.address === address);
  }, { timeout: 12 * 60_000, intervals: [2000] }).toBe(true);
  expect(address).toMatch(/^0x[0-9a-f]{40}$/i);
  expect(members.map(p => p.address.toLowerCase())).not.toContain(address.toLowerCase());
  return { members, walletId: wallet.id, address };
}

const test = base.extend<object, { group: Group }>({
  group: [async ({}, use) => {
    await withMembers(2, async members => use(await createGroup(members, 2)));
  }, { scope: 'worker', timeout: 15 * 60_000 }],
});

test.skip(!endpoint, 'Set WALLET_MPC_LOCAL_URL to the local node coordinator.');
test.beforeAll(() => {
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(endpoint!).hostname);
});
test.describe.configure({ timeout: 18 * 60_000 });

let nextPort = 18742;

async function connect(member: Participant, group: Group, ethereum = false) {
  if (ethereum) await switchToEthereumNetwork(member.page);
  await send(member.page, 'SWITCH_ACCOUNT', { accountId: 'mpc:' + group.walletId, password });
  const dapp = await member.context.newPage();
  // A new localhost origin per case requires a real connect approval even on a reused profile.
  const origin = `http://127.0.0.1:${nextPort++}/`;
  await dapp.route(origin, route => route.fulfill({ contentType: 'text/html', body: '<title>Local MPC</title>' }));
  await dapp.goto(origin);
  await dapp.waitForFunction(() => (window as any).ethereum?.isYeYing);
  async function request(method: string, params: unknown[], button: string) {
    let earlyError: string | undefined;
    const click = async () => {
      let popup: Page | undefined;
      await expect.poll(async () => {
        if (earlyError) throw new Error(method + ' before approval: ' + earlyError);
        for (const page of member.context.pages()) {
          if (page.url().startsWith(`chrome-extension://${member.extensionId}/html/approval.html`)
              && await page.locator(button).isVisible().catch(() => false)) {
            popup = page;
            return true;
          }
        }
        return false;
      }, { timeout: 30_000 }).toBe(true);
      await popup!.locator(button).click();
    };
    const [result] = await Promise.all([
      dapp.evaluate(async args => {
        try {
          return { value: await (window as any).ethereum.request(args) };
        } catch (error: any) {
          return { error: { code: error.code, message: error.message } };
        }
      }, { method, params }).then(result => { earlyError = result.error?.message; return result; }),
      click(),
    ]);
    return result;
  }
  const accounts = await request('eth_requestAccounts', [], '#approveConnect');
  expect(accounts.value, accounts.error?.message).toEqual([expect.stringMatching(new RegExp('^' + group.address + '$', 'i'))]);
  return { request, dapp };
}

async function requests(member: Participant, walletId: string) {
  return (await send(member.page, 'MPC_LIST_SIGN_REQUESTS', { walletId })).items as
    { id: string; sessionId: string; status: string; signature?: string }[];
}

async function sessionAuditSummary(member: Participant, sessionId: string) {
  const { logs } = await send(member.page, 'MPC_GET_AUDIT_LOGS');
  return (logs as { sessionId?: string; action?: string; message?: string; metadata?: unknown }[])
    .filter(log => log.sessionId === sessionId)
    .filter(log => /aux-info|wire-|stream-error|message-process|sign-request-(?:process|resum)/i.test(`${log.action} ${log.message}`))
    .slice(-40)
    .map(({ action, message, metadata }) => ({ action, message, metadata }));
}

test(localizedTitle('WL-MPC-001 两个插件连续签署文本和十六进制消息', 'WL-MPC-001 consecutive text and byte signatures'), async ({ group }) => {
  const [creator, peer] = group.members;
  const { request, dapp } = await connect(creator, group);
  try {
    const message = 'MPC ' + randomUUID();
    for (const input of [message, hexlify(toUtf8Bytes(message + ' 二'))]) {
      const { value, error } = await request('personal_sign', [input, group.address], '#approveSign');
      expect(value, error?.message).toMatch(/^0x[0-9a-f]{130}$/i);
      expect(verifyMessage(input.startsWith('0x') ? getBytes(input) : input, value)).toBe(getAddress(group.address));
      await expect.poll(async () => (await requests(peer, group.walletId))
        .some(r => r.status === 'completed' && r.signature === value)).toBe(true);
    }
  } finally { await dapp.close(); }
});

test(localizedTitle('WL-MPC-002 受邀方发起 EIP-712 签名', 'WL-MPC-002 invitee initiates EIP-712 signing'), async ({ group }) => {
  const { request, dapp } = await connect(group.members[1], group);
  try {
    const domain = { name: 'Local MPC', chainId: 1 };
    const types = { Note: [{ name: 'text', type: 'string' }] };
    const message = { text: randomUUID() };
    const typed = { domain, message, primaryType: 'Note', types: { ...types, EIP712Domain: [
      { name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' },
    ] } };
    const { value, error } = await request('eth_signTypedData_v4', [group.address, JSON.stringify(typed)], '#approveSign');
    expect(value, error?.message).toBeTruthy();
    expect(verifyTypedData(domain, types, message, value)).toBe(getAddress(group.address));
    expect(verifyTypedData(domain, types, { text: 'changed' }, value)).not.toBe(getAddress(group.address));
  } finally { await dapp.close(); }
});

test(localizedTitle('WL-MPC-003 签署 EIP-1559 交易', 'WL-MPC-003 sign an EIP-1559 transaction'), async ({ group }) => {
  const { request, dapp } = await connect(group.members[0], group, true);
  try {
    const to = group.members[1].address;
    const tx = { from: group.address, to, type: '0x2', chainId: '0x1', nonce: '0x2', gas: '0x5208',
      value: '0x11', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x2', data: '0x' };
    const { value, error } = await request('eth_signTransaction', [tx], '#approveTx');
    expect(value, error?.message).toBeTruthy();
    expect(Transaction.from(value)).toMatchObject({ from: getAddress(group.address), to, type: 2,
      chainId: 1n, nonce: 2, value: 17n, gasLimit: 21000n, maxFeePerGas: 9n, maxPriorityFeePerGas: 2n, data: '0x' });
  } finally { await dapp.close(); }
});

test(localizedTitle('WL-MPC-004 用户拒签不创建协调器请求', 'WL-MPC-004 rejecting approval creates no signing request'), async ({ group }) => {
  const [creator, peer] = group.members;
  const { request, dapp } = await connect(creator, group);
  try {
    const ids = async () => (await requests(peer, group.walletId)).map(r => r.id).sort();
    const before = await ids();
    const result = await request('personal_sign', [randomUUID(), group.address], '#rejectSign');
    expect(result.error?.code).toBe(4001);
    expect(await ids()).toEqual(before);
  } finally { await dapp.close(); }
});

test(localizedTitle('WL-MPC-005 门限与重复成员校验', 'WL-MPC-005 validate threshold and duplicate members'), async () => {
  await withMembers(2, async members => {
    const opts = createOptions(members, 2);
    for (const [threshold, error] of [[1, '门限必须至少为 2'], [3, '门限不能大于参与者数量']] as const) {
      const result = await sendSw(members[0].page, 'CREATE_MPC_WALLET',
        { ...opts, threshold, participants: [...opts.participants, members[1].address.toLowerCase()] }, { retries: 0 });
      expect(result).toMatchObject({ success: false, error });
    }
  });
});

test(localizedTitle('WL-MPC-006 取消未接受的建组邀请', 'WL-MPC-006 cancel a pending keygen invitation'), async () => {
  await withMembers(2, async members => {
    const [creator, peer] = members;
    const { wallet } = await send(creator.page, 'CREATE_MPC_WALLET', createOptions(members, 2));
    expect(await invites(peer, wallet.id)).toHaveLength(1);
    const { diagnosis } = await send(creator.page, 'MPC_DIAGNOSE_WALLET', { walletId: wallet.id });
    expect(diagnosis).toMatchObject({ canSign: false, hasCompleteKeyShare: false });
    const cancelled = await send(creator.page, 'MPC_CANCEL_SESSION', { walletId: wallet.id, sessionId: wallet.keygenSessionId, password });
    expect(cancelled.remoteCancelled).toBe(true);
    expect(await invites(peer, wallet.id)).toHaveLength(0);
  });
});

test(localizedTitle('WL-MPC-007 第二个插件离线时不能独自签名', 'WL-MPC-007 a lone 2-of-2 participant times out'), async () => {
  await withMembers(2, async members => {
    const group = await createGroup(members, 2);
    const { request } = await connect(members[0], group);
    await members[1].context.close();
    const result = await request('personal_sign', [randomUUID(), group.address], '#approveSign');
    expect(result.value).toBeUndefined();
    // The injected provider and coordinator wait each have a 60-second deadline.
    expect(result.error?.message).toMatch(/^(Request timeout|MPC signing is waiting for other participants)$/i);
    const items = await requests(members[0], group.walletId);
    expect(items).toHaveLength(1);
    expect(items[0]!.status).toBe('pending');
    expect(items[0]!.signature).toBeFalsy();
  });
});

test(localizedTitle('WL-MPC-008 三人建组后两名在线成员签名', 'WL-MPC-008 two online members sign in a 2-of-3 group'), async () => {
  await withMembers(3, async members => {
    const group = await createGroup(members, 2);
    await members[1].context.close();
    const [peer, , initiator] = members;
    const { request, dapp } = await connect(initiator!, group);
    // Exercise both arrival orders with the actual coordinator. Hold only the
    // second member's join until the first member has a committed response.
    const join = /\/mpc\/sign-requests\/[^/]+\/join$/;
    try {
      for (const first of [peer, initiator!]) {
        const second = first === peer ? initiator! : peer;
        const firstJoined = first.context.waitForEvent('response', {
          predicate: response => join.test(response.url()) && response.request().method() === 'POST',
          timeout: 20_000,
        }).then(response => response.ok()).catch(() => false);
        const holdJoin = async (route: Route) => {
          if (await firstJoined) await route.continue();
          else await route.abort();
        };
        await second.context.route(join, holdJoin);
        try {
          const message = '2-of-3 ' + randomUUID();
          const { value, error } = await request('personal_sign', [message, group.address], '#approveSign');
          expect(await firstJoined, 'first member must join the request').toBe(true);
          expect(value, (first === peer ? 'peer first' : 'initiator first') + ': ' + error?.message).toBeTruthy();
          expect(verifyMessage(message, value)).toBe(getAddress(group.address));
        } finally {
          await second.context.unroute(join, holdJoin);
        }
      }
    } finally { await dapp.close(); }
  });
});

test(localizedTitle('WL-MPC-009 设备重新打开后恢复待处理签名', 'WL-MPC-009 resume a pending signature after a device restarts'), async ({ group }) => {
  const [creator, peer] = group.members;
  const { request, dapp } = await connect(creator, group);
  try {
    const previousIds = new Set((await requests(creator, group.walletId)).map(item => item.id));
    await peer.context.close();
    const message = 'MPC resume ' + randomUUID();
    const result = await request('personal_sign', [message, group.address], '#approveSign');
    expect(result.error?.message).toMatch(/^(Request timeout|MPC signing is waiting for other participants)$/i);
    await dapp.close();

    const added = (await requests(creator, group.walletId)).filter(item => !previousIds.has(item.id));
    expect(added).toHaveLength(1);
    const [pending] = added;
    expect(pending?.status).toBe('pending');
    expect(pending?.signature).toBeFalsy();

    await reopenParticipant(peer);
    const getRecovered = async (member: Participant) =>
      (await requests(member, group.walletId)).find(item => item.id === pending!.id);
    await expect.poll(() => getRecovered(creator), { timeout: 90_000 })
      .toMatchObject({ status: 'completed', signature: expect.stringMatching(/^0x[0-9a-f]{130}$/i) });
    const completed = await getRecovered(creator);
    expect(verifyMessage(message, completed!.signature!)).toBe(getAddress(group.address));
    expect(await getRecovered(peer)).toMatchObject({ status: 'completed', signature: completed!.signature });
  } finally { await dapp.close(); }
});

test(localizedTitle('WL-MPC-010 签名轮次中两个插件先后重启', 'WL-MPC-010 both participants restart during signing rounds'), async ({ group }) => {
  const [creator, peer] = group.members;
  const { request, dapp } = await connect(creator, group);
  const previousIds = new Set((await requests(creator, group.walletId)).map(item => item.id));
  await peer.context.close();
  const message = 'MPC round recovery ' + randomUUID();
  try {
    const result = await request('personal_sign', [message, group.address], '#approveSign');
    expect(result.error?.message).toMatch(/^(Request timeout|MPC signing is waiting for other participants)$/i);
  } finally { await dapp.close(); }

  const added = (await requests(creator, group.walletId)).filter(item => !previousIds.has(item.id));
  expect(added).toHaveLength(1);
  const pending = added[0]!;
  expect(pending.status).toBe('pending');
  // Stop at observable protocol boundaries. Only counts leave the extension.
  async function roundProgress(member: Participant, index: number) {
    return member.page.evaluate(async ({ id, index }) => {
      const { mpc_messages } = await (window as any).chrome.storage.local.get('mpc_messages');
      const messages = Object.values<any>(mpc_messages ?? {}).filter(m => m.envelope?.request_id === id);
      return {
        sent: messages.filter(m => m.envelope?.sender_index === index).length,
        received: messages.filter(m => m.envelope?.sender_index !== index).length,
      };
    }, { id: pending.id, index });
  }
  await expect.poll(async () => (await roundProgress(creator, 0)).sent).toBeGreaterThan(0);
  await creator.context.close();
  await reopenParticipant(peer);
  await expect.poll(async () => {
    const progress = await roundProgress(peer, 1);
    return progress.sent > 0 && progress.received > 0;
  }, { timeout: 60_000 }).toBe(true);
  expect((await requests(peer, group.walletId)).find(item => item.id === pending.id)?.status).toBe('pending');
  await peer.context.close();

  await reopenParticipant(creator);
  await reopenParticipant(peer);
  let signature: string | undefined;
  for (const member of group.members) {
    const recovered = async () => (await requests(member, group.walletId)).filter(item => !previousIds.has(item.id));
    try {
      await expect.poll(recovered, { timeout: 90_000 }).toEqual([
        expect.objectContaining({ id: pending.id, status: 'completed', signature: expect.stringMatching(/^0x[0-9a-f]{130}$/i) })
      ]);
    } catch (error) {
      const audit = await Promise.all(group.members.map(participant => sessionAuditSummary(participant, pending.sessionId)));
      throw new Error(`${error instanceof Error ? error.message : String(error)}; audit=${JSON.stringify(audit)}`);
    }
    const value = (await recovered())[0]!.signature!;
    expect(verifyMessage(message, value)).toBe(getAddress(group.address));
    if (signature) expect(value).toBe(signature);
    signature = value;
  }
});
