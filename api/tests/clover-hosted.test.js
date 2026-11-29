const test = require('node:test');
const assert = require('node:assert/strict');
const CloverProvider = require('../providers/CloverProvider');

test('Clover sale sends only iframe source token with e-commerce idempotency metadata', async () => {
  const provider = new CloverProvider('mykanos-test', {
    type: 'clover',
    name: 'MyKanos test',
    merchantId: 'merchant-test',
    publicKey: 'a'.repeat(32),
    privateKey: 'server-private-test',
    currency: 'USD',
    chargeUrl: 'https://clover.invalid/v1/charges',
    enabled: true,
  });
  let request;
  provider._safeFetch = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return { status: 200, text: async () => JSON.stringify({ id: 'ch_test_1', status: 'succeeded' }) };
  };

  const result = await provider.sale('clv_testToken123456789', 12.34, null, {
    currency: 'USD',
    idempotencyKey: 'request-test-1',
  });

  assert.equal(result.success, true);
  assert.equal(request.body.source, 'clv_testToken123456789');
  assert.equal(request.body.amount, 1234);
  assert.equal(request.body.currency, 'usd');
  assert.equal(request.body.ecomind, 'ecom');
  assert.equal(request.options.headers['idempotency-key'], 'request-test-1');
  assert.equal(request.options.headers.Authorization, 'Bearer server-private-test');
  assert.equal('card' in request.body, false);
  assert.equal('number' in request.body, false);
  assert.equal('cvv' in request.body, false);
});

test('Clover raw card inputs fail closed before any provider request', async () => {
  const provider = new CloverProvider('mykanos-test', { type: 'clover', enabled: true });
  let requests = 0;
  provider._safeFetch = async () => { requests += 1; throw new Error('unexpected provider call'); };

  const result = await provider.sale({ number: 'not-a-real-card', cvv: 'not-retained' }, 10);
  assert.equal(result.reason, 'hosted_token_required');
  assert.equal(requests, 0);
});
