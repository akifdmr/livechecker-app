const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { QistPaymentService, verifyWebhookSignature } = require('../services/QistPaymentService');

function signedHeader(raw, secret, timestamp) {
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

test('Qist webhook signature accepts the exact raw body and fresh timestamp', () => {
  const raw = Buffer.from('{"event":"order.paid","amount":1250}');
  const timestamp = Math.floor(Date.now() / 1000);
  assert.equal(verifyWebhookSignature(raw, signedHeader(raw, 'test-webhook-secret', timestamp), 'test-webhook-secret'), true);
});

test('Qist webhook signature rejects modified body, stale timestamp, and missing secret', () => {
  const raw = Buffer.from('{"event":"order.paid"}');
  const timestamp = Math.floor(Date.now() / 1000);
  const header = signedHeader(raw, 'test-webhook-secret', timestamp);
  assert.equal(verifyWebhookSignature(Buffer.from(`${raw.toString()} `), header, 'test-webhook-secret'), false);
  assert.equal(verifyWebhookSignature(raw, signedHeader(raw, 'test-webhook-secret', timestamp - 301), 'test-webhook-secret'), false);
  assert.equal(verifyWebhookSignature(raw, header, ''), false);
});

test('Qist test webhook must match the local request, amount, and currency', async () => {
  const pool = { query: async (_sql, params) => ({
    rows: params[0] === 'cs_test_12345'
      ? [{ credit_request_id: 42, amount_cents: 2500, currency: 'USD' }]
      : [],
  }) };
  const payments = new QistPaymentService(pool, {});
  assert.equal(await payments.validateWebhookReference('cs_test_12345', {
    order_id: 'cr_42', amount: 2500, currency: 'USD',
  }), 42);
  await assert.rejects(
    payments.validateWebhookReference('cs_test_12345', { order_id: 'cr_42', amount: 2499, currency: 'USD' }),
    /eşleşmedi/
  );
});

test('Qist session verification uses the configured bearer API key', async () => {
  const previousKey = process.env.QIST_API_KEY;
  const previousFetch = global.fetch;
  process.env.QIST_API_KEY = 'sk_test_example';
  let observed;
  global.fetch = async (url, options) => {
    observed = { url, options };
    return { ok: true, json: async () => ({ id: 'cs_test_12345', status: 'pending' }) };
  };
  try {
    const payments = new QistPaymentService({});
    await payments.verifySession('cs_test_12345');
    assert.equal(observed.url, 'https://pay.qistdigital.com/api/v1/sessions/cs_test_12345');
    assert.equal(observed.options.headers.Authorization, 'Bearer sk_test_example');
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.QIST_API_KEY;
    else process.env.QIST_API_KEY = previousKey;
  }
});

test('Qist paid session grants credits equal to the verified USD amount', async () => {
  const grants = [];
  const pool = { query: async () => ({ rows: [{
    id: 7, credit_request_id: 42, user_id: 11, provider_session_id: 'cs_test_12345',
    amount_cents: 2500, currency: 'USD', request_status: 'pending',
  }] }) };
  const payments = new QistPaymentService(pool, { grant: async (input) => { grants.push(input); } });
  await payments.applyPaidSession('cs_test_12345', {
    id: 'cs_test_12345', status: 'paid', amount_cents: 2500, currency: 'USD',
  });
  assert.equal(grants.length, 1);
  assert.equal(grants[0].amount, 25);
});
