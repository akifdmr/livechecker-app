const express = require('express');
const crypto = require('node:crypto');
const router = express.Router();
const { authMiddleware, requirePermission } = require('../auth');
const { CreditsSettingsService } = require('../services/CreditsSettingsService');
const { getSetting, saveSettings } = require('../services/settings');
const financeService = new CreditsSettingsService();

module.exports = (deps) => {
  const { paymentService, dbService, providers } = deps;
  const paymentProviders = deps.paymentProviders || providers;
  const resolveProviderKey = (value) => {
    const requested = String(value || '').trim();
    return Object.keys(paymentProviders || {}).find((key) => key.toLowerCase() === requested.toLowerCase())
      || requested.toLowerCase();
  };

  router.get('/pos/poynt/setup', authMiddleware, async (req, res) => {
    const provider = paymentProviders['poynt-terminal'];
    if (!provider) return res.json({ configured: false, connected: false, terminals: [] });
    const setup = await getSetting('poynt_terminal_setup', null);
    if (req.user.role === 'admin') {
      const origin = String(req.get('origin') || '');
      const oauthCallbackUrl = /^https:\/\//i.test(origin)
        ? `${origin.replace(/\/$/, '')}/api/pos/poynt/oauth/callback`
        : null;
      return res.json({
        configured: true,
        connected: Boolean(setup?.businessId),
        businessName: setup?.businessName || null,
        terminals: Array.isArray(setup?.terminals) ? setup.terminals : [],
        selectedDeviceId: setup?.selectedDeviceId || null,
        oauthCallbackUrl,
      });
    }
    await provider.loadTerminalSelection();
    return res.json({
      configured: true,
      connected: Boolean(provider.defaultTerminalId),
      businessName: setup?.businessName || null,
      terminals: [],
      selectedDeviceId: provider.defaultTerminalId || null,
    });
  });

  router.post('/pos/poynt/authorize', authMiddleware, async (req, res) => {
    try {
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'Poynt kurulumu için yönetici yetkisi gerekli.' });
      const provider = paymentProviders['poynt-terminal'];
      if (!provider) return res.status(503).json({ error: 'POYNT_APP_ID ve Poynt PEM özel anahtarı yapılandırılmalı.' });
      const originValue = String(req.get('origin') || '');
      let origin;
      try { origin = new URL(originValue); } catch { return res.status(400).json({ error: 'Uygulama adresi doğrulanamadı.' }); }
      if (origin.protocol !== 'https:' || origin.origin !== originValue.replace(/\/$/, '')) {
        return res.status(400).json({ error: 'Poynt OAuth bağlantısı için HTTPS uygulama adresi gerekli.' });
      }
      const redirectUri = `${origin.origin}/api/pos/poynt/oauth/callback`;
      const paymentCallbackUrl = `${origin.origin}/api/pos/poynt/callback`;
      const context = provider.createOAuthContext({
        origin: origin.origin,
        redirectUri,
        paymentCallbackUrl,
        initiatedBy: Number(req.user.id),
      });
      res.set('Cache-Control', 'no-store');
      return res.json({ authorizationUrl: provider.createAuthorizationUrl(redirectUri, context) });
    } catch (error) {
      return res.status(error.statusCode || 503).json({ error: 'Poynt OAuth başlatılamadı.' });
    }
  });

  router.get('/pos/poynt/oauth/callback', async (req, res) => {
    const provider = paymentProviders['poynt-terminal'];
    if (!provider) return res.status(503).send('Poynt kurulumu etkin değil.');
    const context = provider.readOAuthContext(req.query.context);
    if (!context || !/^https:\/\//i.test(String(context.origin || '')) ||
        !String(context.redirectUri || '').startsWith(`${context.origin}/`)) {
      return res.status(400).send('Poynt OAuth durumu geçersiz veya süresi dolmuş.');
    }
    const returnToPos = (result) => res.redirect(`${context.origin}/pos?poynt=${encodeURIComponent(result)}`);
    if (!req.query.code || ['denied', 'error', 'cancelled'].includes(String(req.query.status || '').toLowerCase())) {
      return returnToPos('cancelled');
    }
    try {
      const merchant = await provider.exchangeMerchantAuthorization(String(req.query.code), context.redirectUri);
      const discovered = await provider.discoverTerminals(merchant.businessId, merchant.accessToken);
      const selectedDeviceId = discovered.terminals.length === 1 ? discovered.terminals[0].deviceId : null;
      await saveSettings({
        poynt_terminal_setup: {
          businessId: discovered.businessId,
          businessName: discovered.businessName,
          terminals: discovered.terminals,
          selectedDeviceId,
          paymentCallbackUrl: context.paymentCallbackUrl,
          updatedBy: Number(context.initiatedBy) || null,
          updatedAt: new Date().toISOString(),
        },
      });
      await provider.loadTerminalSelection();
      return returnToPos('connected');
    } catch (error) {
      console.warn('[POYNT]', JSON.stringify({ event: 'merchant_authorization_failed', code: error.code || null }));
      return returnToPos(error.code || 'setup_failed');
    }
  });

  router.post('/pos/poynt/terminal', authMiddleware, async (req, res) => {
    try {
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'Poynt terminal seçimi için yönetici yetkisi gerekli.' });
      const setup = await getSetting('poynt_terminal_setup', null);
      const deviceId = String(req.body?.deviceId || '');
      const selected = setup?.terminals?.find((terminal) => terminal.deviceId === deviceId);
      if (!selected) return res.status(400).json({ error: 'Seçilen Poynt terminali yetkili işletme listesinde bulunamadı.' });
      await saveSettings({ poynt_terminal_setup: { ...setup, selectedDeviceId: selected.deviceId, updatedBy: Number(req.user.id), updatedAt: new Date().toISOString() } });
      await paymentProviders['poynt-terminal']?.loadTerminalSelection();
      return res.json({ success: true, deviceId: selected.deviceId });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ error: 'Poynt terminali kaydedilemedi.' });
    }
  });

  // Poynt sends this callback after the cardholder completes the terminal flow.
  // Keep it outside user-session auth, but require the per-merchant shared secret.
  router.post('/pos/poynt/callback', async (req, res) => {
    const provider = paymentProviders['poynt-terminal'];
    const configuredSecret = String(provider?.getCallbackSecret?.() || '');
    const suppliedSecret = String(req.get('x-poynt-callback-secret') || '');
    const expected = Buffer.from(configuredSecret);
    const supplied = Buffer.from(suppliedSecret);
    if (!configuredSecret || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      return res.status(401).json({ error: 'Callback doğrulanamadı.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const referenceId = String(body.referenceId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(referenceId)) {
      return res.status(400).json({ error: 'Callback referansı geçersiz.' });
    }

    try {
      const pending = await dbService.pool.query(
        `SELECT id, operation FROM merchant_transactions
          WHERE provider = 'poynt-terminal' AND provider_transaction_id = $1 AND status = 'pending'
          ORDER BY id DESC LIMIT 1`,
        [referenceId]
      );
      if (!pending.rowCount) {
        const duplicate = await dbService.pool.query(
          `SELECT 1 FROM merchant_transactions
            WHERE provider = 'poynt-terminal' AND raw_response->>'referenceId' = $1 LIMIT 1`,
          [referenceId]
        );
        return duplicate.rowCount
          ? res.status(200).json({ received: true })
          : res.status(404).json({ error: 'Bekleyen işlem bulunamadı.' });
      }

      const transaction = Array.isArray(body.transactions) ? body.transactions[0] : null;
      const providerStatus = String(transaction?.status || body.status || '').toUpperCase();
      const successStatuses = new Set(['AUTHORIZED', 'CAPTURED', 'SUCCESSFUL', 'APPROVED', 'REFUNDED', 'VOIDED', 'REVERSED']);
      const isSuccess = successStatuses.has(providerStatus);
      const status = isSuccess
        ? pending.rows[0].operation === 'preauth' ? 'approved'
          : pending.rows[0].operation === 'capture' ? 'captured'
            : pending.rows[0].operation === 'refund' ? 'refunded'
              : pending.rows[0].operation === 'void' ? 'voided'
                : 'approved'
        : ['CANCELED', 'CANCELLED'].includes(providerStatus) ? 'canceled'
          : ['DECLINED', 'FAILED', 'ERROR'].includes(providerStatus) ? 'declined'
            : 'pending';
      const terminalTransactionId = typeof transaction?.id === 'string' && transaction.id.length <= 255
        ? transaction.id
        : null;
      const rawLast4 = transaction?.fundingSource?.card?.numberLast4;
      const last4 = /^\d{4}$/.test(String(rawLast4 || '')) ? String(rawLast4) : null;
      const rawBrand = transaction?.fundingSource?.card?.type;
      const brand = typeof rawBrand === 'string' && /^[A-Z_ -]{1,40}$/i.test(rawBrand) ? rawBrand : null;
      const rawCode = transaction?.processorResponse?.statusCode;
      const code = /^[A-Za-z0-9_.-]{1,40}$/.test(String(rawCode || '')) ? String(rawCode) : null;
      const safeResponse = {
        referenceId,
        status: providerStatus || 'UNKNOWN',
        transactionId: terminalTransactionId,
        currency: /^[A-Z]{3}$/.test(String(transaction?.amounts?.currency || ''))
          ? transaction.amounts.currency
          : null,
        cardBrand: brand,
        last4,
      };
      const statusMessage = status === 'approved' || status === 'captured' || status === 'refunded' || status === 'voided'
        ? null
        : status === 'canceled' ? 'Terminal işlemi iptal edildi.'
          : status === 'declined' ? 'Terminal işlemi sağlayıcı tarafından reddedildi.'
            : status === 'pending' ? null
              : 'Terminal yanıtı tamamlanmış bir ödeme sonucu içermiyor.';

      await dbService.pool.query(
        `UPDATE merchant_transactions
            SET provider_transaction_id = COALESCE($2, provider_transaction_id),
                status = $3,
                error_code = $4,
                error_message = $5,
                raw_response = $6::jsonb,
                updated_at = NOW()
          WHERE id = $1 AND status = 'pending'`,
        [pending.rows[0].id, terminalTransactionId, status, code, statusMessage, JSON.stringify(safeResponse)]
      );
      return res.status(200).json({ received: true });
    } catch (error) {
      console.warn('[POYNT]', JSON.stringify({ requestId: req.requestId, event: 'callback_persist_failed', code: error.code || null }));
      return res.status(503).json({ error: 'Callback şu anda kaydedilemiyor.' });
    }
  });

  router.get('/pos/providers', authMiddleware, requirePermission('providers.view'), async (req, res) => {
    await paymentProviders['poynt-terminal']?.loadTerminalSelection();
    await deps.providerRegistry?.ensureLoaded();
    const configuredDefault = await financeService.getDefaultProvider();
    const defaultProvider = req.user.role === 'admin' ? null : configuredDefault;
    if (req.user.role !== 'admin' && !defaultProvider) return res.json({ providers: [] });
    const catalog = await deps.providerRegistry?.list() || [];
    const catalogByKey = new Map(catalog.map((row) => [row.key, row]));
    const data = Object.entries(paymentProviders || {}).flatMap(([key, p]) => {
      const catalogRow = catalogByKey.get(key);
      const active = catalogRow ? catalogRow.enabled && catalogRow.available : p.config?.enabled === true;
      if (!active) return [];
      if (catalogRow && !catalogRow.operations.some((operation) => ['sale', 'preauth'].includes(operation))) return [];
      if (defaultProvider && key !== defaultProvider) return [];
      const rawCapabilities = typeof p.capabilities === 'function'
        ? p.capabilities()
        : p.capabilities || {};
      const capabilities = {
        ...rawCapabilities,
        sale: (rawCapabilities.sale === true && typeof p.sale === 'function') || rawCapabilities.hostedCheckout === true || rawCapabilities.hostedPaymentRequest === true,
        preAuthorization: rawCapabilities.preAuthorization === true &&
          (typeof p.preAuth === 'function' || typeof p.preauth === 'function'),
      };
      const tokenized = rawCapabilities.tokenizedPayment === true &&
        (capabilities.sale || capabilities.preAuthorization);
      const hostedTokenization = rawCapabilities.hostedTokenization === true && capabilities.sale;
      const terminal = rawCapabilities.terminalPayment === true &&
        Boolean(p.defaultTerminalId) && capabilities.sale;
      const hostedCheckout = rawCapabilities.hostedCheckout === true;
      const hostedPaymentRequest = rawCapabilities.hostedPaymentRequest === true;

      // Keep unsupported and raw-card-only providers out of the tokenized POS selector.
      if (!tokenized && !terminal && !hostedCheckout && !hostedTokenization && !hostedPaymentRequest) return [];
      return [{
        key,
        name: p.name,
        type: p.type,
        capabilities,
        defaultTerminalId: p.defaultTerminalId || null,
        defaultCurrency: p.defaultCurrency || p.config?.currency || null,
        hostedCheckout,
        hostedPaymentRequest,
        hostedTokenization,
        priority: catalogRow?.priority || 100,
        operationPriorities: catalogRow?.operationPriorities || {},
      }];
    }).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
    res.set('Cache-Control', 'no-store');
    res.json({ providers: data, defaultProvider: configuredDefault });
  });

  router.post('/pos/providers/:providerKey/test', authMiddleware, async (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Yalnızca yönetici processor bağlantısını sınayabilir.' });
    try {
      const providerKey = resolveProviderKey(req.params.providerKey);
      const provider = paymentProviders[providerKey];
      if (!provider) return res.status(404).json({ code: 'PROVIDER_UNAVAILABLE', error: 'Provider etkin değil veya bulunamadı.' });
      if (!['authorize', 'kurv'].includes(provider.type) || typeof provider.testAuthentication !== 'function') {
        return res.status(400).json({ code: 'TEST_NOT_SUPPORTED', error: 'Bu provider için güvenli bağlantı testi desteklenmiyor.' });
      }
      const row = (await deps.providerRegistry?.list() || []).find((entry) => entry.key === providerKey);
      const enabled = row ? row.enabled && row.available : provider.config?.enabled === true;
      if (!enabled) return res.status(409).json({ code: 'PROVIDER_DISABLED', error: 'Önce Authorize.Net providerını etkinleştirin.' });
      const result = await provider.testAuthentication();
      return res.status(result.success ? 200 : 422).json(result);
    } catch (error) {
      return res.status(error.statusCode || 502).json({
        success: false,
        code: error.code || 'PROVIDER_CONNECTION_FAILED',
        error: 'Provider bağlantı testi başarısız oldu.',
      });
    }
  });

  router.get('/pos/providers/:providerKey/authorize-hosted-config', authMiddleware, async (req, res) => {
    try {
      await deps.providerRegistry?.ensureLoaded();
      const providerKey = resolveProviderKey(req.params.providerKey);
      const permissions = req.user.role === 'admin'
        ? ['*']
        : await dbService.getUserPermissions(req.user.id);
      if (req.user.role !== 'admin' && !['payments.sale', 'payments.preauth'].some((p) => permissions.includes(p))) {
        return res.status(403).json({ error: 'Ödeme yetkisi gerekli.' });
      }
      if (req.user.role !== 'admin' && resolveProviderKey(await financeService.getDefaultProvider()) !== providerKey) {
        return res.status(409).json({ code: 'PROVIDER_NOT_CONFIGURED', error: 'Yönetici bu providerı varsayılan seçmeli.' });
      }
      const provider = paymentProviders[providerKey];
      if (!provider || provider.type !== 'authorize' || !provider.config?.apiLoginId || !provider.config?.clientKey) {
        return res.status(503).json({ code: 'AUTHORIZE_HOSTED_NOT_CONFIGURED', error: 'Authorize.Net Accept hosted tokenization yapılandırılmamış.' });
      }
      const row = (await deps.providerRegistry?.list() || []).find((entry) => entry.key === providerKey);
      const active = row ? row.enabled && row.available : provider.config?.enabled === true;
      if (!active) return res.status(409).json({ code: 'PROVIDER_DISABLED', error: 'Provider yönetici tarafından kapatılmış.' });
      res.set('Cache-Control', 'no-store');
      res.json({ apiLoginId: provider.config.apiLoginId, clientKey: provider.config.clientKey, environment: provider.config.environment || 'production' });
    } catch (e) {
      res.status(e.statusCode || 503).json({ error: 'Authorize.Net hosted form yapılandırması alınamadı.' });
    }
  });

  router.get('/pos/providers/:providerKey/clover-hosted-config', authMiddleware, async (req, res) => {
    try {
      await deps.providerRegistry?.ensureLoaded();
      const providerKey = resolveProviderKey(req.params.providerKey);
      const permissions = req.user.role === 'admin'
        ? ['*']
        : await dbService.getUserPermissions(req.user.id);
      if (req.user.role !== 'admin' && !['payments.sale', 'payments.preauth'].some((p) => permissions.includes(p))) {
        return res.status(403).json({ error: 'Ödeme yetkisi gerekli.' });
      }
      if (req.user.role !== 'admin' && resolveProviderKey(await financeService.getDefaultProvider()) !== providerKey) {
        return res.status(409).json({ code: 'PROVIDER_NOT_CONFIGURED', error: 'Yönetici bu providerı varsayılan seçmeli.' });
      }
      const provider = paymentProviders[providerKey];
      if (!provider || provider.type !== 'clover' || !provider.config?.publicKey ||
          !provider.config?.privateKey || !provider.config?.merchantId) {
        return res.status(503).json({ code: 'CLOVER_HOSTED_NOT_CONFIGURED', error: 'Clover Hosted iFrame public/private anahtar çifti yapılandırılmamış.' });
      }
      const row = (await deps.providerRegistry?.list() || []).find((entry) => entry.key === providerKey);
      const active = row ? row.enabled && row.available : provider.config?.enabled === true;
      if (!active) return res.status(409).json({ code: 'PROVIDER_DISABLED', error: 'Provider yönetici tarafından kapatılmış.' });
      res.set('Cache-Control', 'no-store');
      res.json({
        publicKey: provider.config.publicKey,
        merchantId: provider.config.merchantId,
        environment: provider.config.environment === 'sandbox' ? 'sandbox' : 'production',
      });
    } catch (e) {
      res.status(e.statusCode || 503).json({ error: 'Clover Hosted iFrame yapılandırması alınamadı.' });
    }
  });

  // Issue a session-scoped, tokenization-only GP access token for the hosted
  // browser fields. The regular App Key and transaction token stay server-side.
  router.post('/pos/providers/globalpayments-genius/hosted-token', authMiddleware, async (req, res) => {
    try {
      const permissions = req.user.role === 'admin'
        ? ['*']
        : await dbService.getUserPermissions(req.user.id);
      if (req.user.role !== 'admin' && !['payments.sale', 'payments.preauth'].some((p) => permissions.includes(p))) {
        return res.status(403).json({ error: 'Yetki yok: payments.sale veya payments.preauth' });
      }
      if (req.user.role !== 'admin' && await financeService.getDefaultProvider() !== 'globalpayments-genius') {
        return res.status(409).json({ code: 'PROVIDER_NOT_CONFIGURED', error: 'Yönetici Global Payments Genius providerını varsayılan olarak seçmelidir.' });
      }
      const provider = paymentProviders['globalpayments-genius'];
      if (!provider || typeof provider.createHostedFieldsAccessToken !== 'function') {
        return res.status(503).json({ code: 'GENIUS_NOT_CONFIGURED', error: 'Global Payments hosted ödeme formu yapılandırılmamış.' });
      }
      const result = await provider.createHostedFieldsAccessToken();
      res.set('Cache-Control', 'no-store');
      res.json({
        accessToken: result.accessToken,
        environment: result.environment,
        ...(provider.config?.tokenizationAccountName
          ? { accountName: provider.config.tokenizationAccountName }
          : {}),
      });
    } catch (e) {
      res.status(e.statusCode || 503).json({ code: e.code || 'GENIUS_TOKENIZATION_UNAVAILABLE', error: e.message, requestId: req.requestId });
    }
  });

  router.get('/pos/enrollments', authMiddleware, requirePermission('enrollments.view'), async (req, res) => {
    try {
      const enrollments = await dbService.listEnrollments(req.user.id);
      res.json({ enrollments: enrollments.map(({ external_payment_method_id: token, ...row }) => ({
        ...row,
        payment_method_hint: token ? '••••••••' : null,
      })) });
    } catch (e) {
      console.error('[POS] listEnrollments hatası:', e.message);
      const unavailable = ['ENOTFOUND', 'EHOSTUNREACH', 'ETIMEDOUT', 'ECONNREFUSED'].includes(e.code);
      res.status(unavailable ? 503 : 500).json({
        code: unavailable ? 'DB_UNAVAILABLE' : null,
        error: unavailable ? 'Veritabanına erişilemiyor.' : 'Enrollment listesi alınamadı',
        requestId: req.requestId,
      });
    }
  });

  router.post('/pos/enrollments', authMiddleware, requirePermission('enrollments.manage'), async (req, res) => {
    try {
      const {
        liveCardId, provider, externalPaymentMethodId, brand, last4,
        expMonth, expYear, enrollmentUrl, loginReference, status, notes,
        contactName, mailingAddress, contactPhone, contactEmail
      } = req.body || {};

      if (!provider || !externalPaymentMethodId) {
        return res.status(400).json({ error: 'provider ve externalPaymentMethodId gerekli' });
      }
      const contactLimits = { contactName: 160, mailingAddress: 500, contactPhone: 40, contactEmail: 254 };
      for (const [key, limit] of Object.entries(contactLimits)) {
        if (req.body?.[key] != null && String(req.body[key]).length > limit) {
          return res.status(400).json({ error: `${key} alanı çok uzun` });
        }
      }
      if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(contactEmail))) {
        return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin' });
      }
      const providerKey = String(provider).toLowerCase();
      const providerClient = paymentProviders[providerKey];
      const capabilities = providerClient && (typeof providerClient.capabilities === 'function'
        ? providerClient.capabilities()
        : providerClient.capabilities || {});
      if (!providerClient || capabilities?.tokenizedPayment !== true) {
        return res.status(400).json({ error: 'Seçilen provider token tabanlı enrollment desteklemiyor' });
      }
      if (providerKey === 'globalpayments-genius') {
        return res.status(400).json({ error: 'Global Payments hosted form tek kullanımlık token üretir; tokenı enrollment yerine ödeme isteğinde kullanın.' });
      }

      const paymentMethodToken = String(externalPaymentMethodId).trim();
      if (paymentMethodToken.length > 2048 || paymentMethodToken.includes('|') ||
          /(?:\d[ -]?){12,19}/.test(paymentMethodToken)) {
        return res.status(400).json({ error: 'Kart numarası değil, provider tarafından üretilmiş token girin' });
      }
      if (last4 != null && !/^\d{4}$/.test(String(last4))) return res.status(400).json({ error: 'last4 dört rakam olmalı' });

      let linkedLiveCardId = null;
      if (liveCardId != null && liveCardId !== '') {
        linkedLiveCardId = Number(liveCardId);
        if (!Number.isSafeInteger(linkedLiveCardId) || linkedLiveCardId < 1) {
          return res.status(400).json({ error: 'Seçili kart kaydı geçersiz' });
        }
        const card = await dbService.pool.query(
          `SELECT id FROM live_cards_full
           WHERE id = $1 AND (user_id = $2 OR checked_by_user_id = $2)
           LIMIT 1`,
          [linkedLiveCardId, req.user.id]
        );
        if (!card.rowCount) return res.status(404).json({ error: 'Seçili kart kaydı bulunamadı' });
      }

      const enrollment = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation: 'enrollment_create',
        referenceId: String(req.requestId),
        idempotencyKey: `operation-enrollment-${req.requestId}`,
        execute: () => dbService.createEnrollment({
          userId: req.user.id,
          liveCardId: linkedLiveCardId,
          provider: providerKey,
          externalPaymentMethodId: paymentMethodToken,
          brand, last4, expMonth, expYear, enrollmentUrl,
          loginReference, status: status === 'inactive' ? 'inactive' : 'active', notes,
          contactName, mailingAddress, contactPhone, contactEmail,
        }),
      });
      await dbService.auditEvent(req.user.id, 'enrollment.create', 'card_enrollment', enrollment.id, {
        provider: enrollment.provider,
        last4: enrollment.last4
      });
      res.status(201).json({ enrollment: { ...enrollment, external_payment_method_id: undefined, payment_method_hint: '••••••••' } });
    } catch (e) {
      res.status(e.statusCode || 400).json({ code: e.code || null, error: e.message });
    }
  });

  router.patch('/pos/enrollments/:id', authMiddleware, requirePermission('enrollments.manage'), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const fieldMap = {
        enrollment_url: 'enrollment_url', login_reference: 'login_reference', status: 'status',
        notes: 'notes', brand: 'brand', last4: 'last4', exp_month: 'exp_month', exp_year: 'exp_year',
        contactName: 'contact_name', mailingAddress: 'mailing_address',
        contactPhone: 'contact_phone', contactEmail: 'contact_email',
      };
      const entries = Object.entries(req.body || {}).filter(([key]) => fieldMap[key]).map(([key, value]) => [fieldMap[key], value]);
      if (!entries.length) return res.status(400).json({ error: 'Güncellenecek alan yok' });

      const limits = { contact_name: 160, mailing_address: 500, contact_phone: 40, contact_email: 254, notes: 500 };
      for (const [key, value] of entries) {
        if (value != null && limits[key] && String(value).length > limits[key]) {
          return res.status(400).json({ error: `${key} alanı çok uzun` });
        }
      }
      const email = entries.find(([key]) => key === 'contact_email')?.[1];
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email))) {
        return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin' });
      }

      const sets = entries.map(([k], i) => `${k}=$${i+1}`).join(', ');
      const values = entries.map(([,v]) => v);
      values.push(id, req.user.id);
      const q = await dbService.pool.query(
        `UPDATE card_enrollments SET ${sets}, updated_at=NOW()
         WHERE id=$${values.length-1} AND user_id=$${values.length} RETURNING *`,
        values
      );
      if (!q.rowCount) return res.status(404).json({ error: 'Enrollment bulunamadı' });
      const { external_payment_method_id: token, ...enrollment } = q.rows[0];
      res.json({ enrollment: {
        ...enrollment,
        payment_method_hint: token ? '••••••••' : null,
      } });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Attach an existing owner-scoped bank account to an enrollment. Only masked
  // account metadata is returned from these endpoints.
  router.get('/pos/enrollments/:id/bank-accounts', authMiddleware, requirePermission('enrollments.view'), async (req, res) => {
    const result = await dbService.pool.query(
      `SELECT ba.id, ba.account_name, RIGHT(ba.account_number, 4) AS account_last4,
              ba.routing_number, ba.account_type, ba.bank_name, ba.is_active, eba.created_at AS linked_at
         FROM enrollment_bank_accounts eba
         JOIN card_enrollments ce ON ce.id = eba.enrollment_id AND ce.user_id = $2
         JOIN bank_accounts ba ON ba.id = eba.bank_account_id AND ba.user_id = $2
        WHERE eba.enrollment_id = $1 AND eba.user_id = $2
        ORDER BY eba.created_at DESC, ba.id DESC`,
      [req.params.id, req.user.id]
    );
    res.json({ accounts: result.rows });
  });

  router.post('/pos/enrollments/:id/bank-accounts', authMiddleware, requirePermission('enrollments.manage'), async (req, res) => {
    const enrollmentId = Number(req.params.id);
    const bankAccountId = Number(req.body?.bankAccountId);
    if (!Number.isSafeInteger(enrollmentId) || enrollmentId < 1 || !Number.isSafeInteger(bankAccountId) || bankAccountId < 1) {
      return res.status(400).json({ error: 'Geçerli enrollmentId ve bankAccountId gerekli' });
    }
    const result = await dbService.pool.query(
      `INSERT INTO enrollment_bank_accounts (enrollment_id, bank_account_id, user_id)
       SELECT ce.id, ba.id, $3 FROM card_enrollments ce
       JOIN bank_accounts ba ON ba.id = $2 AND ba.user_id = $3
       WHERE ce.id = $1 AND ce.user_id = $3
       ON CONFLICT (enrollment_id, bank_account_id) DO NOTHING
       RETURNING enrollment_id, bank_account_id`,
      [enrollmentId, bankAccountId, req.user.id]
    );
    if (!result.rowCount) {
      const check = await dbService.pool.query(
        `SELECT 1 FROM enrollment_bank_accounts WHERE enrollment_id=$1 AND bank_account_id=$2 AND user_id=$3`,
        [enrollmentId, bankAccountId, req.user.id]
      );
      if (!check.rowCount) return res.status(404).json({ error: 'Enrollment veya banka hesabı bulunamadı' });
    }
    res.status(201).json({ ok: true });
  });

  router.delete('/pos/enrollments/:id/bank-accounts/:bankAccountId', authMiddleware, requirePermission('enrollments.manage'), async (req, res) => {
    const result = await dbService.pool.query(
      `DELETE FROM enrollment_bank_accounts eba USING card_enrollments ce
       WHERE eba.enrollment_id=ce.id AND ce.user_id=$3 AND eba.user_id=$3
         AND eba.enrollment_id=$1 AND eba.bank_account_id=$2`,
      [req.params.id, req.params.bankAccountId, req.user.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Bağlantı bulunamadı' });
    res.json({ ok: true });
  });

  router.get('/pos/enrollments/:id/credit-applications', authMiddleware, requirePermission('enrollments.view'), async (req, res) => {
    const result = await dbService.pool.query(
      `SELECT id, enrollment_id, issuer_name, product_name, application_reference,
              status, submitted_at, decided_at, notes, created_at, updated_at
         FROM credit_card_applications WHERE enrollment_id=$1 AND user_id=$2
        ORDER BY updated_at DESC, id DESC`,
      [req.params.id, req.user.id]
    );
    res.json({ applications: result.rows });
  });

  router.post('/pos/enrollments/:id/credit-applications', authMiddleware, requirePermission('enrollments.manage'), async (req, res) => {
    const { issuerName, productName, applicationReference, status = 'submitted', submittedAt, notes } = req.body || {};
    if (!String(issuerName || '').trim()) return res.status(400).json({ error: 'issuerName gerekli' });
    if (!['draft', 'submitted', 'under_review', 'approved', 'declined', 'withdrawn'].includes(status)) {
      return res.status(400).json({ error: 'Başvuru durumu geçersiz' });
    }
    const textValues = [issuerName, productName, applicationReference, notes].filter((value) => value != null).map(String);
    if (textValues.some((value) => /(?:\d[ -]?){13,19}/.test(value) || /\b\d{3}-\d{2}-\d{4}\b/.test(value))) {
      return res.status(400).json({ error: 'Başvuru alanlarına kart numarası veya SSN girmeyin' });
    }
    const result = await dbService.pool.query(
      `INSERT INTO credit_card_applications
        (enrollment_id, user_id, issuer_name, product_name, application_reference, status, submitted_at, notes)
       SELECT ce.id, $2, $3, $4, $5, $6, $7, $8 FROM card_enrollments ce
        WHERE ce.id=$1 AND ce.user_id=$2
       RETURNING id, enrollment_id, issuer_name, product_name, application_reference, status, submitted_at, decided_at, notes, created_at, updated_at`,
      [req.params.id, req.user.id, String(issuerName).trim().slice(0, 120), productName ? String(productName).slice(0, 120) : null,
        applicationReference ? String(applicationReference).slice(0, 120) : null, status, submittedAt || null, notes ? String(notes).slice(0, 1000) : null]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Enrollment bulunamadı' });
    res.status(201).json({ application: result.rows[0] });
  });

  router.patch('/pos/credit-applications/:applicationId', authMiddleware, requirePermission('enrollments.manage'), async (req, res) => {
    const map = { issuerName: 'issuer_name', productName: 'product_name', applicationReference: 'application_reference', status: 'status', submittedAt: 'submitted_at', decidedAt: 'decided_at', notes: 'notes' };
    const entries = Object.entries(req.body || {}).filter(([key]) => map[key]);
    if (!entries.length) return res.status(400).json({ error: 'Güncellenecek alan yok' });
    const status = entries.find(([key]) => key === 'status')?.[1];
    if (status && !['draft', 'submitted', 'under_review', 'approved', 'declined', 'withdrawn'].includes(status)) {
      return res.status(400).json({ error: 'Başvuru durumu geçersiz' });
    }
    const textValues = entries.filter(([key]) => !['status', 'submittedAt', 'decidedAt'].includes(key)).map(([, value]) => String(value || ''));
    if (textValues.some((value) => /(?:\d[ -]?){13,19}/.test(value) || /\b\d{3}-\d{2}-\d{4}\b/.test(value))) {
      return res.status(400).json({ error: 'Başvuru alanlarına kart numarası veya SSN girmeyin' });
    }
    const columns = entries.map(([key]) => map[key]);
    const sets = columns.map((key, index) => `${key}=$${index + 1}`).join(', ');
    const limits = { issuer_name: 120, product_name: 120, application_reference: 120, notes: 1000, status: 30, submitted_at: 40, decided_at: 40 };
    const values = entries.map(([key, value]) => {
      if (value == null || ['submittedAt', 'decidedAt'].includes(key)) return value == null ? null : value;
      return String(value).slice(0, limits[map[key]] || 120);
    });
    values.push(req.params.applicationId, req.user.id);
    const result = await dbService.pool.query(
      `UPDATE credit_card_applications SET ${sets}, updated_at=NOW()
       WHERE id=$${values.length - 1} AND user_id=$${values.length}
       RETURNING id, enrollment_id, issuer_name, product_name, application_reference, status, submitted_at, decided_at, notes, created_at, updated_at`,
      values
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Başvuru bulunamadı' });
    res.json({ application: result.rows[0] });
  });

  router.get('/pos/transactions', authMiddleware, requirePermission('payments.view'), async (req, res) => {
    res.json({ transactions: await dbService.getMerchantTransactions(req.user.id, req.query.limit) });
  });

  router.post('/pos/transactions/:id/refresh', authMiddleware, requirePermission('payments.view'), async (req, res) => {
    try {
      const result = await paymentService.refreshTransaction({
        userId: req.user.id,
        requestId: req.requestId,
        transactionId: Number(req.params.id),
      });
      // A status lookup itself succeeded even when the underlying payment was declined.
      res.json(result);
    } catch (e) {
      res.status(400).json({ success: false, error: e.message });
    }
  });

  router.post('/pos/payments', authMiddleware, async (req, res) => {
    try {
      await deps.providerRegistry?.ensureLoaded();
      const { operation } = req.body || {};
      const permission = `payments.${operation}`;
      // New payment actions start a sale or authorization. Capture/refund/void
      // must reference an existing, user-owned merchant transaction below.
      const allowed = ['sale','preauth'];
      if (!allowed.includes(operation)) return res.status(400).json({ error: 'Yeni işlem için sale/preauth seçin; capture/refund/void mevcut işlem kaydından yapılır.' });

      const defaultProvider = req.user.role === 'admin'
        ? null
        : await financeService.getDefaultProvider();
      if (req.user.role !== 'admin' && !defaultProvider) {
        return res.status(409).json({ code: 'PROVIDER_NOT_CONFIGURED', error: 'Yönetici varsayılan token tabanlı provider seçmelidir.' });
      }
      const providerKey = resolveProviderKey(req.user.role === 'admin' ? req.body.providerKey : defaultProvider);
      const provider = paymentProviders[providerKey];
      if (providerKey === 'poynt-terminal') await provider?.loadTerminalSelection();
      if (!provider) return res.status(400).json({ error: 'Provider bulunamadı' });
      const providerRow = (await deps.providerRegistry?.list() || []).find((entry) => entry.key === providerKey);
      const providerEnabled = providerRow ? providerRow.enabled && providerRow.available : provider.config?.enabled === true;
      if (!providerEnabled) return res.status(409).json({ code: 'PROVIDER_DISABLED', error: 'Provider yönetici tarafından kapatılmış.' });
      if (providerRow && !providerRow.operations.includes(operation)) return res.status(409).json({ code: 'PROVIDER_OPERATION_DISABLED', error: 'Bu işlem provider ayarlarında kapalı.' });
      const capabilities = typeof provider.capabilities === 'function' ? provider.capabilities() : {};
      const authorizeOpaqueData = providerKey !== 'globalpayments-genius' &&
        provider.type === 'authorize' && req.body.opaqueData;
      if (operation === 'preauth' && capabilities.preAuthorization === false) {
        return res.status(400).json({ error: `${provider.name} provizyon işlemini desteklemiyor.` });
      }
      const hostedAuthorizePayment = capabilities.hostedTokenization === true && Boolean(authorizeOpaqueData);
      if (capabilities.tokenizedPayment !== true && capabilities.terminalPayment !== true && !hostedAuthorizePayment) {
        return res.status(400).json({ error: 'POS işlemleri yalnızca sağlayıcı tokenı veya tanımlı terminal ile yapılabilir.' });
      }

      const permissions = req.user.role === 'admin'
        ? ['*']
        : await dbService.getUserPermissions(req.user.id);
      if (req.user.role !== 'admin' && !permissions.includes(permission)) {
        return res.status(403).json({ error: `Yetki yok: ${permission}` });
      }

      let paymentMethodId = req.body.paymentMethodId;
      let enrollment = null;
      const directGeniusToken = providerKey === 'globalpayments-genius' && !req.body.enrollmentId;
      const directCloverToken = provider.type === 'clover' && !req.body.enrollmentId;
      const directTerminalPayment = capabilities.terminalPayment === true && !req.body.enrollmentId;
      if (req.user.role !== 'admin' && !req.body.enrollmentId && !directGeniusToken && !directCloverToken && !directTerminalPayment && !authorizeOpaqueData) {
        return res.status(400).json({ error: 'Ödeme için kendi kayıtlı token enrollment seçilmeli' });
      }
      if (req.body.enrollmentId) {
        enrollment = await dbService.getEnrollmentById(Number(req.body.enrollmentId), req.user.id);
        if (!enrollment) return res.status(404).json({ error: 'Enrollment bulunamadı' });
        if (enrollment.provider !== providerKey) {
          return res.status(400).json({ error: 'Enrollment provider ile seçilen provider uyuşmuyor' });
        }
        paymentMethodId = enrollment.external_payment_method_id;
      } else if (authorizeOpaqueData) {
        if (authorizeOpaqueData.dataDescriptor !== 'COMMON.ACCEPT.INAPP.PAYMENT' ||
            typeof authorizeOpaqueData.dataValue !== 'string' ||
            authorizeOpaqueData.dataValue.length < 8 || authorizeOpaqueData.dataValue.length > 2048) {
          return res.status(400).json({ error: 'Authorize.Net Accept tarafından döndürülen opaqueData gerekli.' });
        }
        paymentMethodId = authorizeOpaqueData;
      } else if (capabilities.terminalPayment === true) {
        if (!provider.defaultTerminalId || String(paymentMethodId || '') !== String(provider.defaultTerminalId)) {
          return res.status(400).json({ error: 'Tanımlı terminal seçimi geçersiz.' });
        }
      } else if (directGeniusToken) {
        if (!/^PMT_[A-Za-z0-9_-]{8,245}$/.test(String(paymentMethodId || '').trim())) {
          return res.status(400).json({ error: 'Global Payments tarafından üretilmiş tek kullanımlık PMT tokenı gerekli.' });
        }
      } else if (directCloverToken) {
        if (!/^clv_[A-Za-z0-9]{8,250}$/.test(String(paymentMethodId || '').trim())) {
          return res.status(400).json({ error: 'Clover Hosted iFrame tarafından üretilmiş clv_ kaynak tokenı gerekli.' });
        }
      } else {
        const token = String(paymentMethodId || '').trim();
        if (!token || token.length > 2048 || token.includes('|') ||
            /(?:\d[ -]?){12,19}/.test(token)) {
          return res.status(400).json({ error: 'Kart numarası değil, sağlayıcı tarafından üretilmiş ödeme tokenı kullanın.' });
        }
      }
      if (!paymentMethodId) return res.status(400).json({ error: 'enrollmentId veya paymentMethodId gerekli' });

      const feeOperation = operation === 'sale' ? 'pos_sale' : 'pos_preauth';
      const result = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation: feeOperation,
        referenceId: String(req.requestId),
        idempotencyKey: `operation-${feeOperation}-${req.requestId}`,
        execute: () => paymentService.execute({
          ...req.body,
          requestId: req.requestId,
          providerKey,
          paymentMethodId,
          userId: req.user.id,
        }),
      });
      res.status(result.actionRequired ? 202 : result.success ? 200 : 422).json(result);
    } catch (e) {
      const unavailable = ['ENOTFOUND', 'EHOSTUNREACH', 'ETIMEDOUT', 'ECONNREFUSED'].includes(e.code);
      res.status(unavailable ? 503 : (e.statusCode || 400)).json({
        success: false,
        code: unavailable ? 'DB_UNAVAILABLE' : (e.code || null),
        error: unavailable ? 'Veritabanına erişilemiyor; sağlayıcıya istek gönderilmedi.' : e.message,
        requestId: req.requestId,
      });
    }
  });

  router.post('/pos/transactions/:id/action', authMiddleware, async (req, res) => {
    try {
      const operation = String(req.body?.operation || '');
      if (!['capture','refund','void'].includes(operation)) {
        return res.status(400).json({ error: 'operation capture/refund/void olmalı' });
      }
      const permission = `payments.${operation}`;
      const permissions = req.user.role === 'admin'
        ? ['*']
        : await dbService.getUserPermissions(req.user.id);
      if (req.user.role !== 'admin' && !permissions.includes(permission)) {
        return res.status(403).json({ error: `Yetki yok: ${permission}` });
      }

      const transaction = await dbService.pool.query('SELECT provider FROM merchant_transactions WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
      const providerKey = transaction.rows[0]?.provider;
      if (!providerKey) return res.status(404).json({ error: 'İşlem bulunamadı' });
      const catalogRow = (await deps.providerRegistry?.list() || []).find((entry) => entry.key === providerKey);
      if (catalogRow && (!catalogRow.enabled || !catalogRow.available || !catalogRow.operations.includes(operation))) {
        return res.status(409).json({ code: 'PROVIDER_OPERATION_DISABLED', error: 'Provider bu işlem için etkin değil.' });
      }

      const referenceId = String(Number(req.params.id));
      const idempotencyKey = `operation-${operation}-${req.requestId}`;

      console.info('[PAYMENT]', JSON.stringify({
        requestId: req.requestId,
        event: 'transaction_action_requested',
        userId: req.user.id,
        transactionId: Number(req.params.id),
        operation,
      }));
      const result = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation,
        referenceId,
        idempotencyKey,
        execute: () => paymentService.operateOnTransaction({
          userId: req.user.id,
          requestId: req.requestId,
          transactionId: Number(req.params.id),
          operation,
          amount: req.body.amount,
          captureMode: req.body.captureMode,
          reason: req.body.reason,
          idempotencyKey: req.body.idempotencyKey,
        }),
      });
      res.status(result.actionRequired ? 202 : result.success ? 200 : 422).json(result);
    } catch (e) {
      console.warn('[PAYMENT]', JSON.stringify({
        requestId: req.requestId,
        event: 'transaction_action_failed',
        userId: req.user.id,
        transactionId: Number(req.params.id),
        operation: req.body?.operation || null,
        code: e.code || null,
      }));
      res.status(e.statusCode || 400).json({ success: false, code: e.code || null, error: e.message, requestId: req.requestId });
    }
  });

  return router;
};
