const { createRequire } = require('node:module');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const load = createRequire(join(process.cwd(), 'package.json'));
load('ts-node/register/transpile-only');
load('reflect-metadata');
const express = load('express');
const { PaymentService } = load('./src/domain/service/payment');
const { MockPaymentProvider } = load('./src/domain/service/paymentProvider');
const { PaymentWebhookDeliveryDO } = load('./src/domain/mapper/entity');
const { registerPublicPaymentGatewayRoutes } = load('./src/routes/public/paymentGateway');
const { createInMemoryDataSource } = load('./tests/helpers/inMemoryDataSource');

async function main() {
  const dataSource = createInMemoryDataSource();
  const provider = new MockPaymentProvider();
  let queries = 0;
  provider.queryPayment = async (tradeNo) => {
    if (++queries === 1) throw new Error('simulated channel timeout');
    return { status: 'paid', providerOrderId: 'wx-' + tradeNo, amountMinor: '100', raw: {} };
  };
  provider.queryRefund = async (refundNo) => ({
    status: 'succeeded',
    providerRefundId: refundNo,
    raw: {},
  });
  const service = new PaymentService({
    dataSource,
    provider,
    secrets: { encrypt: (x) => x, decrypt: (x) => x },
  });
  const merchant = await service.createMerchant('test', {
    name: 'Router',
    callbackUrl: process.argv[2],
  });
  const create = (externalOrderId) =>
    service.createTransaction(merchant, {
      amountMinor: '100',
      description: 'Test',
      externalOrderId,
      idempotencyKey: 'cashier-' + externalOrderId,
    });
  const first = await create('ord1');
  const app = express();
  app.use(express.json());
  registerPublicPaymentGatewayRoutes(app, service);
  const server = app.listen(0, '127.0.0.1', () => {
    console.log(
      JSON.stringify({
        url: 'http://127.0.0.1:' + server.address().port,
        merchant: merchant.merchantId,
        secret: merchant.secret,
        trade: first.tradeNo,
      }),
    );
  });
  for await (const command of createInterface({ input: process.stdin })) {
    if (command !== 'deliver') throw new Error('unexpected fixture command');
    await service.deliverCallbacksOnce();
    const event = await dataSource
      .getRepository(PaymentWebhookDeliveryDO)
      .findOneBy({ eventId: 'payment.succeeded:' + first.tradeNo });
    if (event?.status !== 'delivered')
      throw new Error('late Webhook was not acknowledged: ' + event?.lastError);
    const second = await create('ord2');
    await service.queryProviderPayment(merchant, second.tradeNo);
    const refund = await service.requestRefund(merchant, {
      tradeNo: second.tradeNo,
      amountMinor: '100',
      reason: 'test',
      idempotencyKey: 'refund-ord2',
    });
    await service.queryRefund(merchant, refund.refundNo);
    if ((await service.queryTransaction(merchant, second.tradeNo)).status !== 'refunded')
      throw new Error('refund missing');
    console.log(JSON.stringify({ trade: second.tradeNo }));
  }
  server.close();
}
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
