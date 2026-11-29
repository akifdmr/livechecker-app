// ============================================================
// PAYMENTS ROUTES — PreAuth / Capture / Refund (STUB)
// ============================================================
const express = require('express');
const router = express.Router();
const { authMiddleware, requirePermission } = require('../auth');
const { CreditsSettingsService } = require('../services/CreditsSettingsService');

module.exports = (deps) => {
  const { dbService } = deps;
  const financeService = new CreditsSettingsService(dbService.pool);

  // Hosted recurring checkout: card details are entered only on Stripe Checkout.
  router.post('/payments/stripe/checkout-session', authMiddleware, requirePermission('payments.sale'), async (req, res) => {
    try {
      const stripeProvider = Object.values(deps.providers || {}).find((provider) =>
        String(provider.type || provider.config?.type || '').toLowerCase() === 'stripe'
      );
      if (!stripeProvider || typeof stripeProvider.createSubscriptionCheckoutSession !== 'function') {
        return res.status(503).json({ error: 'Stripe provider etkin değil' });
      }

      const session = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation: 'hosted_checkout',
        referenceId: String(req.requestId),
        idempotencyKey: `operation-hosted-checkout-${req.requestId}`,
        execute: async () => {
          const created = await stripeProvider.createSubscriptionCheckoutSession({
            customerEmail: req.user.email,
            userId: req.user.id,
          });
          if (!created.url || !created.url.startsWith('https://checkout.stripe.com/')) {
            throw Object.assign(new Error('Stripe Checkout URL oluşturulamadı'), { statusCode: 502, code: 'CHECKOUT_URL_INVALID' });
          }
          return created;
        },
      });
      if (String(req.headers.accept || '').includes('text/html')) {
        return res.redirect(303, session.url);
      }
      return res.status(201).json({ sessionId: session.id, checkoutUrl: session.url });
    } catch (error) {
      console.error('[STRIPE_CHECKOUT]', JSON.stringify({
        requestId: req.requestId || null,
        userId: req.user?.id || null,
        code: error.code || error.type || 'CHECKOUT_SESSION_FAILED',
      }));
      return res.status(error.statusCode || 400).json({ code: error.code || null, error: error.message || 'Stripe Checkout oturumu oluşturulamadı' });
    }
  });

  router.get('/payments/stripe/checkout-session/:sessionId/status', authMiddleware, requirePermission('payments.sale'), async (req, res) => {
    try {
      const stripeProvider = Object.values(deps.providers || {}).find((provider) =>
        String(provider.type || provider.config?.type || '').toLowerCase() === 'stripe'
      );
      if (!stripeProvider || typeof stripeProvider.getSubscriptionCheckoutStatus !== 'function') {
        return res.status(503).json({ error: 'Stripe provider etkin değil' });
      }
      const status = await stripeProvider.getSubscriptionCheckoutStatus(req.params.sessionId, req.user.id);
      return res.json(status);
    } catch (error) {
      return res.status(error.statusCode || 400).json({ error: 'Checkout durumu doğrulanamadı' });
    }
  });

  // Legacy raw-card / unmetered endpoints are disabled. Use hosted/tokenized POS routes.
  for (const legacyPath of ['/payments/preauth', '/payments/capture', '/payments/refund']) {
    router.post(legacyPath, authMiddleware, (_req, res) => res.status(410).json({
      success: false,
      code: 'LEGACY_PAYMENT_ROUTE_DISABLED',
      error: 'Bu ödeme uç noktası kapatıldı; hosted/tokenized POS akışını kullanın.',
    }));
  }


  // ------------------------------------------------------------
  // Merchant-safe provider actions (tokenized payment methods)
  // These endpoints intentionally accept a provider Payment Method ID,
  // not raw PAN/CVV data.
  // ------------------------------------------------------------
  const merchantProvider = async (providerKey, { allowDisabled = false } = {}) => {
    if (!providerKey) throw new Error('providerKey gerekli');
    await deps.providerRegistry?.ensureLoaded();
    const provider = deps.paymentProviders?.[providerKey] || deps.providers?.[providerKey];
    if (!provider) throw new Error(`Provider bulunamadı: ${providerKey}`);
    const catalog = await deps.providerRegistry?.list() || [];
    const configured = catalog.find((entry) => entry.key === providerKey);
    const enabled = configured ? configured.enabled && configured.available : provider.config?.enabled === true;
    if (!enabled && !allowDisabled) throw Object.assign(new Error('Provider yönetici tarafından kapatılmış'), { statusCode: 409, code: 'PROVIDER_DISABLED' });
    return provider;
  };

  // Kurv's hosted payment request keeps card entry and tokenization on Kurv.
  // Only summary identifiers and the hosted URL are returned to this client.
  router.post('/payments/kurv/payment-requests', authMiddleware, requirePermission('payments.sale'), async (req, res) => {
    try {
      const provider = await merchantProvider(req.body?.providerKey || 'kurv');
      if (provider.type !== 'kurv' || typeof provider.createHostedPaymentRequest !== 'function') {
        throw Object.assign(new Error('Kurv hosted payment isteği kullanılamıyor'), { statusCode: 503, code: 'PROVIDER_UNAVAILABLE' });
      }
      const catalogRow = (await deps.providerRegistry?.list() || []).find((entry) => entry.key === provider.key);
      if (catalogRow && !catalogRow.operations.includes('sale')) {
        throw Object.assign(new Error('Kurv hesabında sale işlemi kapalı.'), { statusCode: 409, code: 'PROVIDER_OPERATION_DISABLED' });
      }
      if (req.user.role !== 'admin' && await financeService.getDefaultProvider() !== provider.key) {
        throw Object.assign(new Error('Yönetici Kurv hesabını varsayılan provider olarak seçmeli.'), { statusCode: 409, code: 'PROVIDER_NOT_CONFIGURED' });
      }
      const body = req.body || {};
      const result = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation: 'hosted_checkout',
        referenceId: String(req.requestId),
        idempotencyKey: `operation-kurv-checkout-${req.requestId}`,
        execute: async () => {
          await dbService.pool.query('SELECT 1');
          const transaction = await dbService.createMerchantTransaction({
            userId: req.user.id,
            provider: provider.key,
            providerTransactionId: null,
            operation: 'sale',
            status: 'pending',
            amount: Number(body.amount),
            currency: String(body.currency || provider.defaultCurrency || 'USD').toUpperCase(),
            orderId: body.referenceNumber || req.requestId,
            idempotencyKey: req.requestId,
            rawResponse: { provider: 'kurv', status: 'requesting' },
          });
          if (!transaction) throw Object.assign(new Error('İşlem kaydı oluşturulamadı; ödeme isteği gönderilmedi.'), { statusCode: 503, code: 'PAYMENT_LOG_WRITE_FAILED' });
          try {
            const created = await provider.createHostedPaymentRequest({
              requestMethods: body.requestMethods,
              amount: body.amount,
              currency: body.currency,
              referenceNumber: body.referenceNumber || req.requestId,
              customerFirstName: body.customerFirstName,
              customerLastName: body.customerLastName,
              email: body.email,
              mobileNumber: body.mobileNumber,
            });
            await dbService.pool.query(
              `UPDATE merchant_transactions SET provider_transaction_id=$2, status=$3, raw_response=$4::jsonb, updated_at=NOW() WHERE id=$1 AND user_id=$5`,
              [transaction.id, created.transactionId, String(created.status || 'pending').slice(0, 40),
                JSON.stringify({ provider: 'kurv', status: String(created.status || 'pending').slice(0, 40) }), req.user.id]
            );
            return { ...created, internalTransactionId: transaction.id };
          } catch (error) {
            await dbService.pool.query(
              `UPDATE merchant_transactions SET status='error', error_code=$2, raw_response=$3::jsonb, updated_at=NOW() WHERE id=$1 AND user_id=$4`,
              [transaction.id, String(error.code || 'KURV_REQUEST_FAILED').slice(0, 120), JSON.stringify({ provider: 'kurv', status: 'error' }), req.user.id]
            ).catch(() => {});
            throw error;
          }
        },
      });
      return res.status(201).json(result);
    } catch (error) {
      return res.status(error.statusCode || 400).json({ success: false, code: error.code || null, error: error.message || 'Kurv hosted payment request failed' });
    }
  });

  router.get('/payments/kurv/payment-requests/:transactionId', authMiddleware, requirePermission('payments.view'), async (req, res) => {
    try {
      const providerKey = String(req.query.providerKey || 'kurv');
      const provider = await merchantProvider(providerKey, { allowDisabled: true });
      if (provider.type !== 'kurv' || typeof provider.getPaymentRequest !== 'function') {
        throw Object.assign(new Error('Kurv payment status query kullanılamıyor'), { statusCode: 503, code: 'PROVIDER_UNAVAILABLE' });
      }
      const transaction = await dbService.pool.query(
        'SELECT id FROM merchant_transactions WHERE provider=$1 AND provider_transaction_id=$2 AND user_id=$3 LIMIT 1',
        [provider.key, req.params.transactionId, req.user.id]
      );
      if (!transaction.rowCount && req.user.role !== 'admin') return res.status(404).json({ code: 'TRANSACTION_NOT_FOUND', error: 'Ödeme isteği bulunamadı.' });
      const status = await provider.getPaymentRequest(req.params.transactionId);
      if (transaction.rowCount) {
        await dbService.pool.query(
          `UPDATE merchant_transactions SET status=$2, amount=COALESCE($3,amount), currency=COALESCE($4,currency),
             raw_response=$5::jsonb, updated_at=NOW() WHERE id=$1`,
          [transaction.rows[0].id, String(status.status || 'pending').slice(0, 40), status.amount, status.currency,
            JSON.stringify({ provider: 'kurv', status: String(status.status || 'unknown').slice(0, 40), paymentDate: status.paymentDate || null })]
        );
      }
      return res.json(status);
    } catch (error) {
      return res.status(error.statusCode || 400).json({ success: false, code: error.code || null, error: error.message || 'Kurv payment request could not be queried' });
    }
  });

  router.post('/payments/paypal/checkout-session', authMiddleware, requirePermission('payments.sale'), async (req, res) => {
    try {
      const provider = await merchantProvider(req.body?.providerKey || 'paypal');
      if (!['paypal', 'paypal-nvp'].includes(provider.type) || typeof provider.createCheckoutSession !== 'function') {
        throw Object.assign(new Error('PayPal hosted checkout kullanılamıyor'), { statusCode: 503, code: 'PROVIDER_UNAVAILABLE' });
      }
      const amount = Number(req.body?.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('amount pozitif bir sayı olmalı');
      const session = await provider.createCheckoutSession({
        amount,
        currency: req.body?.currency,
        referenceId: req.user.id,
        requestId: req.requestId,
      });
      res.status(201).json(session);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  router.post('/payments/paypal/capture', authMiddleware, requirePermission('payments.sale'), async (req, res) => {
    try {
      const provider = await merchantProvider(req.body?.providerKey || 'paypal');
      if (!['paypal', 'paypal-nvp'].includes(provider.type) || typeof provider.captureOrder !== 'function') {
        throw Object.assign(new Error('PayPal capture kullanılamıyor'), { statusCode: 503, code: 'PROVIDER_UNAVAILABLE' });
      }
      const orderId = String(req.body?.orderId || '');
      if (!orderId) throw new Error('orderId gerekli');
      const result = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation: 'pos_sale',
        referenceId: String(req.requestId),
        idempotencyKey: `operation-paypal-capture-${req.requestId}`,
        execute: () => deps.paymentService.captureHostedOrder({
          userId: req.user.id,
          requestId: req.requestId,
          providerKey: provider.key,
          orderId,
          payerId: String(req.body?.payerId || ''),
        }),
      });
      res.status(result.success ? 200 : 422).json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  const runBillable = (req, operation, execute) => financeService.runBilledOperation({
    userId: req.user.id,
    role: req.user.role,
    operation,
    referenceId: String(req.requestId),
    idempotencyKey: `operation-${operation}-${req.requestId}`,
    execute,
  });

  const merchantInput = (body) => {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('amount pozitif bir sayı olmalı');
    const paymentMethod = body.opaqueData || body.paymentMethodId;
    if (!paymentMethod) throw new Error('paymentMethodId veya opaqueData gerekli');
    return {
      paymentMethodId: typeof paymentMethod === 'object' ? paymentMethod : String(paymentMethod),
      amount,
      currency: body.currency || 'CAD',
      orderId: body.orderId,
      invoiceNumber: body.invoiceNumber,
      idempotencyKey: body.idempotencyKey,
      finalCompletion: body.finalCompletion,
      reason: body.reason,
    };
  };

  router.post('/payments/merchant/preauth', authMiddleware, requirePermission('payments.preauth'), async (req, res) => {
    try {
      const input = merchantInput(req.body || {});
      const provider = await merchantProvider(req.body.providerKey);
      if (typeof provider.preAuth !== 'function') throw new Error('Provider preauthorization desteklemiyor');
      const result = await runBillable(req, 'pos_preauth', () => provider.preAuth(input.paymentMethodId, input.amount, null, input));
      res.status(result.success ? 200 : 422).json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  router.post('/payments/merchant/sale', authMiddleware, requirePermission('payments.sale'), async (req, res) => {
    try {
      const input = merchantInput(req.body || {});
      const provider = await merchantProvider(req.body.providerKey);
      if (typeof provider.sale !== 'function') throw new Error('Provider sale desteklemiyor');
      const result = await runBillable(req, 'pos_sale', () => provider.sale(input.paymentMethodId, input.amount, null, input));
      res.status(result.success ? 200 : 422).json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  router.post('/payments/merchant/capture', authMiddleware, requirePermission('payments.capture'), async (req, res) => {
    try {
      const provider = await merchantProvider(req.body.providerKey);
      if (!req.body.paymentId) throw new Error('paymentId gerekli');
      const result = await runBillable(req, 'capture', () => provider.capture(req.body.paymentId, Number(req.body.amount), null, req.body));
      res.status(result.success ? 200 : 422).json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  router.post('/payments/merchant/refund', authMiddleware, requirePermission('payments.refund'), async (req, res) => {
    try {
      const provider = await merchantProvider(req.body.providerKey);
      if (!req.body.paymentId) throw new Error('paymentId gerekli');
      const result = await runBillable(req, 'refund', () => provider.refund(req.body.paymentId, Number(req.body.amount), null, req.body));
      res.status(result.success ? 200 : 422).json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  router.post('/payments/merchant/void', authMiddleware, requirePermission('payments.void'), async (req, res) => {
    try {
      const provider = await merchantProvider(req.body.providerKey);
      if (!req.body.paymentId) throw new Error('paymentId gerekli');
      const result = await runBillable(req, 'void', () => provider.voidTransaction(req.body.paymentId, null, req.body));
      res.status(result.success ? 200 : 422).json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message });
    }
  });

  router.get('/payments/merchant/capabilities', authMiddleware, async (req, res) => {
    try {
      const provider = await merchantProvider(req.query.providerKey);
      res.json({ provider: req.query.providerKey, capabilities: provider.capabilities?.() || {} });
    } catch (e) {
      res.status(400).json({ success: false, error: e.message });
    }
  });

  return router;
};
