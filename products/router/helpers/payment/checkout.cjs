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
const { PaymentRefundDO, PaymentTransactionDO, PaymentWebhookDeliveryDO } = load('./src/domain/mapper/entity');
const { registerPublicPaymentGatewayRoutes } = load('./src/routes/public/paymentGateway');
const authenticateToken = load('./src/middleware/authMiddleware').default;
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
  app.use('/api/v1', authenticateToken);
  const trades = db.getRepository(PaymentTransactionDO);
  const events = db.getRepository(PaymentWebhookDeliveryDO);
  let mode = '';
  let creates = 0;
  let queries = 0;
  let providerQueries = 0;
  let listFailureOnSecondPage = false;
  const queryPayment = provider.queryPayment.bind(provider);
  provider.queryPayment = async (...args) => {
    providerQueries++;
    return queryPayment(...args);
  };
  provider.queryRefund = async (refundNo) => ({
    status: mode === 'refundFailed' ? 'failed' : 'succeeded',
    providerRefundId: `mock_refund_${refundNo}`,
    raw: {},
  });
  let lastRefund;
  let processingRefund;
  let lastAuditRefund = '';
  let auditTargetTrade = '';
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
    if (mode === 'auditPageFailure') listFailureOnSecondPage = true;
    const rows = await trades.find();
    const row = rows.find((r) => r.externalOrderId === req.body.id);
    if (mode === 'auditListCheck') {
      const storedMerchant = await db.getRepository(load('./src/domain/mapper/entity').PaymentMerchantDO)
        .findOneBy({ merchantId: merchant.merchantId });
      const checkFrom = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const checkUntil = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      let cursor = '';
      let matching = false;
      let count = 0;
      for (let page = 0; page < 10; page++) {
        const result = await service.listTransactions(storedMerchant, {
          changedFrom: checkFrom, changedUntil: checkUntil, limit: 100, cursor,
        });
        count += result.items.length;
        matching ||= result.items.some(item => item.tradeNo === auditTargetTrade);
        if (!result.hasMore) break;
        cursor = result.nextCursor;
      }
      return res.json({ auditCount: count, auditMatch: matching, merchantRows: rows.filter(item => item.merchantId === merchant.merchantId).length });
    }
    if (mode === 'refundProcessing') {
      processingRefund = await service.requestRefund(merchant, {
        tradeNo: row.tradeNo,
        amountMinor: '20',
        idempotencyKey: 'pending-' + row.tradeNo,
      });
    }
    if (mode === 'refundFailed') await service.queryRefund(merchant, processingRefund.refundNo);
    if (mode.startsWith('refund:') || mode === 'refundWriteFailure') {
      const amountMinor = mode.split(':')[1] || '40';
      const result = await service.requestRefund(merchant, {
        tradeNo: row.tradeNo,
        amountMinor,
        idempotencyKey: 'refund-' + row.tradeNo + '-' + amountMinor,
      });
      await service.queryRefund(merchant, result.refundNo);
      lastRefund = await events.findOneBy({ eventId: 'refund.succeeded:' + result.refundNo });
    }
    if (mode.startsWith('refund:') || mode === 'repeatRefund' || mode === 'refundWriteFailure') {
      const { deliverPaymentWebhook } = load('./src/domain/service/paymentWebhookDelivery');
      try {
        await deliverPaymentWebhook({
          url: process.argv[2],
          payload: lastRefund.payloadJson,
          eventId: lastRefund.eventId,
          merchantId: merchant.merchantId,
          secret: merchant.secret,
          timeoutMs: 5000,
        });
        if (mode === 'refundWriteFailure') return res.sendStatus(500);
      } catch (error) {
        if (mode !== 'refundWriteFailure' || error.message !== 'PAYMENT_CALLBACK_HTTP_503')
          return res.sendStatus(500);
      }
    }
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
    if (mode === 'auditBackdate' && row) {
      auditTargetTrade = row.tradeNo;
      await trades.update({ tradeNo: row.tradeNo }, { updatedAt: req.body.updatedAt });
    }
    if (mode === 'auditNodeOnly') {
      const created = await service.createTransaction(merchant, {
        externalOrderId: 'node-only-' + Date.now(), amountMinor: '321', currency: 'CNY',
        description: 'Audit fixture', idempotencyKey: 'audit-node-only-' + Date.now(),
      });
      await trades.update({ tradeNo: created.tradeNo }, { updatedAt: req.body.updatedAt });
    }
    if (mode === 'auditAlternate') {
      const created = await service.createTransaction(alternate, {
        externalOrderId: 'alternate-only-' + Date.now(), amountMinor: '222', currency: 'CNY',
        description: 'Other merchant audit fixture', idempotencyKey: 'audit-alternate-' + Date.now(),
      });
      await trades.update({ tradeNo: created.tradeNo }, { updatedAt: req.body.updatedAt });
    }
    if (mode === 'auditBatch') {
      for (let i = 0; i < 101; i++) {
        const created = await service.createTransaction(merchant, {
          externalOrderId: `audit-batch-${i}-${Date.now()}`, amountMinor: '200', currency: 'CNY',
          description: 'Audit pagination fixture', idempotencyKey: `audit-batch-${Date.now()}-${i}`,
        });
        await trades.update({ tradeNo: created.tradeNo }, { updatedAt: req.body.updatedAt });
      }
    }
    if (mode === 'auditDelete' && row) await trades.delete({ tradeNo: row.tradeNo });
    if (mode === 'auditNodeOnlyRefund') {
      const created = await service.createTransaction(merchant, {
        externalOrderId: 'node-refund-only-' + Date.now(), amountMinor: '500', currency: 'CNY',
        description: 'Audit refund fixture', idempotencyKey: 'audit-refund-only-' + Date.now(),
      });
      await pay(created.tradeNo);
      const refund = await service.requestRefund(merchant, {
        tradeNo: created.tradeNo, amountMinor: '125', idempotencyKey: 'audit-refund-' + created.tradeNo,
      });
      await service.queryRefund(merchant, refund.refundNo);
      await trades.update({ tradeNo: created.tradeNo }, { updatedAt: req.body.updatedAt });
      const refundRepository = db.getRepository(PaymentRefundDO);
      await refundRepository.update({ refundNo: refund.refundNo }, { updatedAt: req.body.updatedAt });
    }
    if (mode === 'auditMatchingRefund' && row) {
      const refund = await service.requestRefund(merchant, {
        tradeNo: row.tradeNo, amountMinor: '25', idempotencyKey: 'audit-matching-refund-' + row.tradeNo,
      });
      await service.queryRefund(merchant, refund.refundNo);
      lastAuditRefund = refund.refundNo;
      await trades.update({ tradeNo: row.tradeNo }, { updatedAt: req.body.updatedAt });
      await db.getRepository(PaymentRefundDO).update({ refundNo: refund.refundNo }, { updatedAt: req.body.updatedAt });
    }
    if (mode === 'deliver') await service.deliverCallbacksOnce();
    res.json({
      creates,
      queries,
      providerQueries,
      auditRefund: lastAuditRefund,
      count: rows.length,
      requests,
      trade: row?.tradeNo,
      delivered: (await events.find()).filter((e) => e.status === 'delivered').length,
    });
  });
  app.use((req, res, next) => {
    if (req.path.endsWith('/transactions/query')) queries++;
    if (req.path.endsWith('/transactions/list') && listFailureOnSecondPage && req.body.cursor) {
      listFailureOnSecondPage = false;
      return res.sendStatus(503);
    }
    if (req.path.endsWith('/refunds/query') && mode === 'refundOffline') return res.destroy();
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
