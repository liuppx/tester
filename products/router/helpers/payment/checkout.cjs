// Loopback-only cashier. Keep the Node routes, request verification and signed
// delivery real. Inject failures at the provider and HTTP response boundaries.
const { createRequire } = require('node:module');
const { join } = require('node:path');
const load = createRequire(join(process.cwd(), 'package.json'));
load('ts-node/register/transpile-only');
load('reflect-metadata');
const express = load('express');
const { PaymentService } = load('./src/domain/service/payment');
const { MockPaymentProvider } = load('./src/domain/service/paymentProvider');
const { PaymentTransactionDO, PaymentWebhookDeliveryDO } = load('./src/domain/mapper/entity');
const { registerPublicPaymentGatewayRoutes } = load('./src/routes/public/paymentGateway');
const { createInMemoryDataSource } = load('./tests/helpers/inMemoryDataSource');

async function main() {
  const db = createInMemoryDataSource();
  const provider = new MockPaymentProvider();
  const service = new PaymentService({
    dataSource: db,
    provider,
    secrets: { encrypt: (x) => x, decrypt: (x) => x },
  });
  const merchant = await service.createMerchant('test', {
    name: 'Checkout',
    callbackUrl: process.argv[2],
  });
  const alternate = await service.createMerchant('test', {
    name: 'Second',
    callbackUrl: process.argv[2],
  });
  const app = express();
  app.use(express.json());
  const trades = db.getRepository(PaymentTransactionDO);
  const events = db.getRepository(PaymentWebhookDeliveryDO);
  let mode = '';
  let creates = 0;
  const requests = [];
  const create = provider.createPayment.bind(provider);
  provider.createPayment = async (input) => {
    creates++;
    if (mode === 'timeout') throw new Error('simulated timeout');
    return create(input);
  };
  async function pay(tradeNo) {
    const row = await trades.findOneBy({ tradeNo });
    await service.handleProviderWebhook('mock', {
      body: {
        status: 'paid',
        tradeNo,
        eventId: 'paid-' + tradeNo,
        amountMinor: String(row.amountMinor),
        providerOrderId: 'wx-' + tradeNo,
      },
    });
  }
  app.post('/control', async (req, res) => {
    mode = req.body.mode;
    const rows = await trades.find();
    const row = rows.find((r) => r.externalOrderId === req.body.id);
    if (mode === 'pay' || mode === 'midnight') {
      await pay(row.tradeNo);
      if (mode === 'midnight') {
        const paidAt = '2026-01-01T15:59:59.000Z';
        await trades.update({ tradeNo: row.tradeNo }, { paidAt });
        const event = await events.findOneBy({ eventId: 'payment.succeeded:' + row.tradeNo });
        await events.update(
          { eventId: event.eventId },
          { payloadJson: JSON.stringify({ ...JSON.parse(event.payloadJson), paidAt }) },
        );
      }
    }
    if (mode === 'invalidSignature' || mode === 'otherMerchant') {
      await pay(row.tradeNo);
      const event = await events.findOneBy({ eventId: 'payment.succeeded:' + row.tradeNo });
      const { deliverPaymentWebhook } = load('./src/domain/service/paymentWebhookDelivery');
      const target = mode === 'otherMerchant' ? alternate : merchant;
      const payload = JSON.stringify({
        ...JSON.parse(event.payloadJson),
        merchantId: target.merchantId,
      });
      try {
        await deliverPaymentWebhook({
          url: process.argv[2],
          payload,
          eventId: event.eventId,
          merchantId: target.merchantId,
          secret: mode === 'invalidSignature' ? 'invalid' : target.secret,
          timeoutMs: 5000,
        });
        return res.sendStatus(500);
      } catch (error) {
        if (error.message !== 'PAYMENT_CALLBACK_HTTP_401') return res.sendStatus(500);
      }
    }
    if (mode === 'conflict')
      await trades.update({ tradeNo: row.tradeNo }, { requestHash: 'different' });
    if (mode === 'deliver') await service.deliverCallbacksOnce();
    res.json({
      creates,
      count: rows.length,
      requests,
      trade: row?.tradeNo,
      delivered: (await events.find()).filter((e) => e.status === 'delivered').length,
    });
  });
  app.use((req, res, next) => {
    const reply = res.json.bind(res);
    if (req.path.endsWith('/transactions')) {
      requests.push({ body: req.body, nonce: req.get('X-Payment-Nonce') });
    }
    res.json = (data) => {
      if (!data.data?.tradeNo) return reply(data);
      const result = { ...data, data: { ...data.data } };
      if (mode === 'wrongClose' && req.path.endsWith('/cancel')) result.data.amountMinor = '99';
      if (mode === 'closeLost' && req.path.endsWith('/cancel')) return res.destroy();
      if (mode === 'drop') return res.destroy();
      if (mode === 'reusedTrade' && req.path.endsWith('/transactions')) {
        void trades
          .find()
          .then((rows) => {
            result.data.tradeNo = rows[0].tradeNo;
            reply(result);
          })
          .catch(next);
        return res;
      }
      if (mode.startsWith('wrong:')) result.data[mode.slice(6)] = 'other';
      if (mode === 'paidAtClose' && req.path.endsWith('/query')) {
        void pay(data.data.tradeNo)
          .then(() => reply(result))
          .catch(next);
        return res;
      }
      if (mode === 'early' && req.path.endsWith('/transactions')) {
        void pay(data.data.tradeNo)
          .then(() => service.deliverCallbacksOnce())
          .then(() => reply(result))
          .catch(next);
        return res;
      }
      return reply(result);
    };
    next();
  });
  registerPublicPaymentGatewayRoutes(app, service);
  const server = app.listen(0, '127.0.0.1', () => {
    console.log(
      JSON.stringify({
        url: 'http://127.0.0.1:' + server.address().port,
        merchant: merchant.merchantId,
        secret: merchant.secret,
      }),
    );
  });
}
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
