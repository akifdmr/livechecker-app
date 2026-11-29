const crypto = require('node:crypto');
const BaseProvider = require('../core/BaseProvider');

const API_VERSION = '2021-03-22';
const SANDBOX_BASE_URL = 'https://apis.sandbox.globalpay.com/ucp';
const PRODUCTION_BASE_URL = 'https://apis.globalpay.com/ucp';
const PENDING_STATUSES = new Set(['FOR_REVIEW', 'INITIATED', 'PENDING']);
const APPROVED_STATUSES = new Set(['PREAUTHORIZED', 'CAPTURED', 'FUNDED']);

function providerError(code, statusCode = 502) {
  return Object.assign(new Error('Global Payments işlemi tamamlanamadı.'), { code, statusCode });
}

class GlobalPaymentsGeniusProvider extends BaseProvider {
  constructor(key, config) {
    super(key, config);
    this.environment = String(config.environment || 'sandbox').toLowerCase();
    this.baseUrl = this.environment === 'production' ? PRODUCTION_BASE_URL : SANDBOX_BASE_URL;
    this.defaultCurrency = String(config.currency || 'USD').toUpperCase();
    this._accessToken = null;
    this._accessTokenExpiresAt = 0;
  }

  _config() {
    const { appId, appKey, accountName, country } = this.config;
    if (!appId || !appKey) throw providerError('GENIUS_CREDENTIALS_MISSING', 503);
    if (!accountName || !/^[A-Za-z0-9_-]{1,50}$/.test(accountName)) throw providerError('GENIUS_ACCOUNT_NAME_INVALID', 503);
    if (!/^[A-Z]{2}$/.test(String(country || '').toUpperCase())) throw providerError('GENIUS_COUNTRY_REQUIRED', 503);
    if (!['sandbox', 'production'].includes(this.environment)) throw providerError('GENIUS_ENVIRONMENT_INVALID', 503);
    return { appId, appKey, accountName, country: String(country).toUpperCase() };
  }

  _amountCents(amount) {
    const value = Number(amount);
    const cents = Math.round(value * 100);
    if (!Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(cents)) {
      throw Object.assign(new Error('Tutar pozitif ve geçerli olmalı.'), { statusCode: 400, code: 'INVALID_AMOUNT' });
    }
    return cents;
  }

  _paymentMethodId(value) {
    const token = String(value || '').trim();
    if (!/^PMT_[A-Za-z0-9_-]{8,245}$/.test(token)) {
      throw Object.assign(new Error('Global Payments tarafından üretilmiş PMT_ ödeme tokenı gerekli.'), {
        statusCode: 400,
        code: 'GENIUS_PAYMENT_TOKEN_REQUIRED',
      });
    }
    return token;
  }

  async _getAccessToken() {
    if (this._accessToken && Date.now() < this._accessTokenExpiresAt - 30000) return this._accessToken;
    const { appId, appKey } = this._config();
    const nonce = crypto.randomBytes(24).toString('hex');
    const secret = crypto.createHash('sha512').update(`${nonce}${appKey}`, 'utf8').digest('hex');
    let response;
    try {
      response = await fetch(`${this.baseUrl}/accesstoken`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-GP-Version': API_VERSION },
        body: JSON.stringify({ app_id: appId, nonce, secret, grant_type: 'client_credentials', seconds_to_expire: 3600 }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw providerError('GENIUS_AUTH_UNAVAILABLE', 503);
    }
    let data;
    try { data = await response.json(); } catch { throw providerError('GENIUS_AUTH_INVALID_RESPONSE'); }
    if (!response.ok || typeof data.token !== 'string' || !data.token) {
      throw providerError(response.status === 401 ? 'GENIUS_AUTH_REJECTED' : 'GENIUS_AUTH_FAILED', response.status === 401 ? 503 : 502);
    }
    const expiresIn = Math.max(60, Number(data.seconds_to_expire) || 3600);
    this._accessToken = data.token;
    this._accessTokenExpiresAt = Date.now() + expiresIn * 1000;
    return this._accessToken;
  }

  // The browser receives a short-lived, restricted token that can only create
  // a single-use PMT. The application key never leaves this server.
  async createHostedFieldsAccessToken() {
    const { appId, appKey } = this._config();
    const nonce = crypto.randomBytes(24).toString('hex');
    const secret = crypto.createHash('sha512').update(`${nonce}${appKey}`, 'utf8').digest('hex');
    let response;
    try {
      response = await fetch(`${this.baseUrl}/accesstoken`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-GP-Version': API_VERSION },
        body: JSON.stringify({
          app_id: appId,
          nonce,
          secret,
          grant_type: 'client_credentials',
          interval_to_expire: '10_MINUTES',
          restricted_token: 'YES',
          permissions: ['PMT_POST_Create_Single'],
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw providerError('GENIUS_TOKENIZATION_AUTH_UNAVAILABLE', 503);
    }
    let data;
    try { data = await response.json(); } catch { throw providerError('GENIUS_TOKENIZATION_AUTH_INVALID_RESPONSE'); }
    if (!response.ok || typeof data.token !== 'string' || !data.token) {
      throw providerError(response.status === 401 ? 'GENIUS_AUTH_REJECTED' : 'GENIUS_TOKENIZATION_AUTH_FAILED', 503);
    }
    return { accessToken: data.token, environment: this.environment };
  }

  async _request(path, { method = 'GET', body, idempotencyKey } = {}) {
    const token = await this._getAccessToken();
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-GP-Version': API_VERSION,
    };
    if (idempotencyKey) headers['X-GP-Idempotency'] = idempotencyKey;
    let response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw providerError('GENIUS_NETWORK_ERROR', 503);
    }
    let data;
    try { data = await response.json(); } catch { throw providerError('GENIUS_INVALID_RESPONSE'); }
    if (!response.ok) {
      const code = response.status === 401 ? 'GENIUS_AUTH_REJECTED'
        : response.status === 403 ? 'GENIUS_PERMISSION_DENIED'
          : response.status === 429 ? 'GENIUS_RATE_LIMITED'
            : response.status === 409 ? 'GENIUS_DUPLICATE_REQUEST'
              : 'GENIUS_REQUEST_FAILED';
      throw providerError(code, response.status === 400 ? 400 : response.status === 401 || response.status === 403 || response.status === 429 ? 503 : 502);
    }
    return data;
  }

  _idempotencyKey(value, fallback) {
    const candidate = String(value || fallback || crypto.randomUUID()).trim();
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(candidate)) {
      throw Object.assign(new Error('İdempotency anahtarı geçersiz.'), { statusCode: 400, code: 'INVALID_IDEMPOTENCY_KEY' });
    }
    return candidate.length <= 50 ? candidate : crypto.createHash('sha256').update(candidate).digest('hex').slice(0, 50);
  }

  _map(data, action, fallbackId = null) {
    const statusRaw = String(data?.status || '').toUpperCase();
    const id = data?.id || fallbackId;
    const pending = PENDING_STATUSES.has(statusRaw);
    const success = APPROVED_STATUSES.has(statusRaw) ||
      (action === 'void' && statusRaw === 'REVERSED') ||
      (action === 'refund' && ['REFUNDED', 'CAPTURED', 'FUNDED'].includes(statusRaw));
    const redirectUrl = data?.payment_method?.apm?.redirect_url ||
      data?.payment_method?.authentication?.three_ds?.redirect_url || null;
    const providerCode = data?.action?.result_code || data?.payment_method?.result || null;
    const currency = String(data?.currency || this.defaultCurrency).toUpperCase();
    const amount = Number(data?.amount);

    return {
      success,
      pending,
      requiresAction: Boolean(redirectUrl),
      action,
      status: pending ? 'pending' : statusRaw === 'PREAUTHORIZED' ? 'preauthorized'
        : ['CAPTURED', 'FUNDED'].includes(statusRaw) ? 'captured'
          : statusRaw === 'REVERSED' ? 'voided'
            : statusRaw === 'REFUNDED' ? 'refunded'
              : statusRaw ? 'declined' : 'error',
      providerStatus: statusRaw || null,
      reason: success ? 'approved' : pending ? 'processing' : (providerCode || 'provider_declined'),
      providerCode: providerCode && /^[A-Za-z0-9_.-]{1,80}$/.test(String(providerCode)) ? String(providerCode) : null,
      message: null,
      transactionId: id,
      amount: Number.isFinite(amount) ? amount / 100 : null,
      currency,
      redirectUrl,
      raw: {
        id,
        status: statusRaw || null,
        type: data?.type || null,
        amount: data?.amount ?? null,
        currency,
        reference: data?.reference || null,
        resultCode: providerCode || null,
      },
    };
  }

  async _createTransaction(paymentMethodId, amount, extra = {}, captureMode = 'AUTO') {
    const { accountName, country } = this._config();
    const token = this._paymentMethodId(paymentMethodId);
    const cents = this._amountCents(amount);
    const currency = String(extra.currency || this.defaultCurrency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw Object.assign(new Error('Para birimi kodu geçersiz.'), { statusCode: 400, code: 'INVALID_CURRENCY' });
    const reference = String(extra.orderId || extra.invoiceNumber || extra.idempotencyKey || crypto.randomUUID()).slice(0, 50);
    if (!/^[A-Za-z0-9._:-]{1,50}$/.test(reference)) throw Object.assign(new Error('Sipariş referansı geçersiz.'), { statusCode: 400, code: 'INVALID_REFERENCE' });

    const data = await this._request('/transactions', {
      method: 'POST',
      idempotencyKey: this._idempotencyKey(extra.idempotencyKey, `genius-${reference}-${captureMode}`),
      body: {
        account_name: accountName,
        type: 'SALE',
        channel: 'CNP',
        amount: String(cents),
        currency,
        reference,
        country,
        capture_mode: captureMode,
        payment_method: { id: token, entry_mode: 'ECOM' },
      },
    });
    if (!data?.id) throw providerError('GENIUS_TRANSACTION_ID_MISSING');
    return this._map(data, captureMode === 'LATER' ? 'preAuthorization' : 'sale');
  }

  async sale(paymentMethodId, amount, _proxy, extra = {}) {
    return this._createTransaction(paymentMethodId, amount, extra, 'AUTO');
  }

  async preAuth(paymentMethodId, amount, _proxy, extra = {}) {
    return this._createTransaction(paymentMethodId, amount, extra, 'LATER');
  }

  async capture(transactionId, amount, _proxy, extra = {}) {
    const cents = this._amountCents(amount);
    const data = await this._request(`/transactions/${encodeURIComponent(transactionId)}/capture`, {
      method: 'POST',
      idempotencyKey: this._idempotencyKey(extra.idempotencyKey, `capture-${transactionId}`),
      body: { amount: String(cents) },
    });
    return this._map(data, 'capture', transactionId);
  }

  async refund(transactionId, amount, _proxy, extra = {}) {
    const cents = this._amountCents(amount);
    const data = await this._request(`/transactions/${encodeURIComponent(transactionId)}/refund`, {
      method: 'POST',
      idempotencyKey: this._idempotencyKey(extra.idempotencyKey, `refund-${transactionId}`),
      body: { amount: String(cents) },
    });
    return this._map(data, 'refund', transactionId);
  }

  async voidTransaction(transactionId, _proxy, extra = {}) {
    const data = await this._request(`/transactions/${encodeURIComponent(transactionId)}/reverse`, {
      method: 'POST',
      idempotencyKey: this._idempotencyKey(extra.idempotencyKey, `reverse-${transactionId}`),
      body: {},
    });
    return this._map(data, 'void', transactionId);
  }

  async getPaymentStatus(transactionId) {
    const data = await this._request(`/transactions/${encodeURIComponent(transactionId)}`);
    return this._map(data, 'status', transactionId);
  }

  async verify() {
    throw Object.assign(new Error('Genius yalnızca Global Payments ödeme tokenları kabul eder.'), { code: 'TOKENIZED_PAYMENT_ONLY' });
  }

  capabilities() {
    return {
      sale: true,
      preAuthorization: true,
      capture: true,
      refund: true,
      void: true,
      tokenizedPayment: true,
      terminalPayment: false,
      paymentStatusQuery: true,
      rawCardVerification: false,
    };
  }
}

module.exports = GlobalPaymentsGeniusProvider;
