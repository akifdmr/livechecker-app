const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const BaseProvider = require('../core/BaseProvider');
const { getSetting } = require('../services/settings');

const API_HOST = 'https://services.poynt.net';
const API_VERSION = '1.2';

function providerError(code, statusCode = 502) {
  return Object.assign(new Error('Poynt terminal işlemi tamamlanamadı.'), { code, statusCode });
}

class PoyntTerminalProvider extends BaseProvider {
  constructor(key, config) {
    super(key, config);
    this.defaultCurrency = String(config.currency || 'USD').toUpperCase();
    this.defaultTerminalId = config.deviceId || '';
    this._accessToken = null;
    this._accessTokenExpiresAt = 0;
  }

  capabilities() {
    return {
      sale: true,
      preAuthorization: true,
      capture: true,
      refund: true,
      void: true,
      tokenizedPayment: false,
      terminalPayment: true,
      paymentStatusQuery: false,
      rawCardVerification: false,
    };
  }

  _config() {
    const config = this.config || {};
    const required = [config.appId, config.privateKey || config.privateKeyPath, config.businessId, config.storeId,
      config.deviceId, config.callbackUrl];
    if (required.some((value) => !String(value || '').trim())) {
      throw providerError('POYNT_CONFIGURATION_MISSING', 503);
    }
    let callback;
    try { callback = new URL(config.callbackUrl); } catch { throw providerError('POYNT_CALLBACK_URL_INVALID', 503); }
    if (callback.protocol !== 'https:' || !callback.pathname.endsWith('/pos/poynt/callback')) {
      throw providerError('POYNT_CALLBACK_URL_INVALID', 503);
    }
    return config;
  }

  getCallbackSecret() {
    const config = this.config || {};
    if (!config.appId || (!config.privateKey && !config.privateKeyPath)) return '';
    return crypto.createHmac('sha256', this._readPrivateKey())
      .update(`${config.appId}:poynt-payment-callback`, 'utf8')
      .digest('hex');
  }

  async loadTerminalSelection() {
    const setup = await getSetting('poynt_terminal_setup', null);
    const selected = setup?.terminals?.find((terminal) => terminal.deviceId === setup.selectedDeviceId);
    if (!selected) {
      this.config.businessId = '';
      this.config.storeId = '';
      this.config.deviceId = '';
      this.config.callbackUrl = '';
      this.defaultTerminalId = '';
      return setup;
    }
    this.config.businessId = setup.businessId;
    this.config.storeId = selected.storeId;
    this.config.deviceId = selected.deviceId;
    this.config.callbackUrl = setup.paymentCallbackUrl;
    this.defaultTerminalId = selected.deviceId;
    return setup;
  }

  createAuthorizationUrl(redirectUri, context) {
    const config = this.config || {};
    if (!config.appId || (!config.privateKey && !config.privateKeyPath)) throw providerError('POYNT_CONFIGURATION_MISSING', 503);
    const url = new URL('https://poynt.net/applications/authorize');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('client_id', config.appId);
    url.searchParams.set('context', context);
    return url.toString();
  }

  createOAuthContext(data) {
    const payload = Buffer.from(JSON.stringify({ ...data, expiresAt: Date.now() + 10 * 60_000 }))
      .toString('base64url');
    const signature = crypto.createHmac('sha256', this._readPrivateKey()).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  readOAuthContext(context) {
    const [payload, signature, extra] = String(context || '').split('.');
    if (!payload || !signature || extra) return null;
    const expected = Buffer.from(crypto.createHmac('sha256', this._readPrivateKey()).update(payload).digest('base64url'));
    const supplied = Buffer.from(signature);
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!Number.isFinite(data.expiresAt) || data.expiresAt < Date.now()) return null;
      return data;
    } catch { return null; }
  }

  async exchangeMerchantAuthorization(code, redirectUri) {
    if (typeof code !== 'string' || code.length < 20 || code.length > 8192) {
      throw providerError('POYNT_AUTHORIZATION_CODE_INVALID', 400);
    }
    let response;
    try {
      response = await fetch(`${API_HOST}/token`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this._createAssertion()}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'api-version': API_VERSION,
          'Poynt-Request-Id': crypto.randomUUID(),
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: this.config.appId,
          redirect_uri: redirectUri,
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw providerError('POYNT_MERCHANT_AUTH_UNAVAILABLE', 503); }
    let data;
    try { data = await response.json(); } catch { throw providerError('POYNT_MERCHANT_AUTH_INVALID_RESPONSE'); }
    if (!response.ok || typeof data.accessToken !== 'string') {
      throw providerError(response.status === 401 ? 'POYNT_MERCHANT_AUTH_REJECTED' : 'POYNT_MERCHANT_AUTH_FAILED', 503);
    }
    let claims;
    try { claims = JSON.parse(Buffer.from(data.accessToken.split('.')[1], 'base64url').toString('utf8')); }
    catch { throw providerError('POYNT_MERCHANT_TOKEN_INVALID'); }
    const businessId = String(claims['poynt.biz'] || '');
    if (!businessId) throw providerError('POYNT_BUSINESS_ID_MISSING');
    return { accessToken: data.accessToken, businessId };
  }

  async discoverTerminals(businessId, merchantAccessToken) {
    let response;
    try {
      response = await fetch(`${API_HOST}/businesses/${encodeURIComponent(businessId)}?ignoreDeactivatedDevices=true`, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${merchantAccessToken}`,
          'api-version': API_VERSION,
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw providerError('POYNT_BUSINESS_LOOKUP_UNAVAILABLE', 503); }
    let business;
    try { business = await response.json(); } catch { throw providerError('POYNT_BUSINESS_LOOKUP_INVALID_RESPONSE'); }
    if (!response.ok) {
      throw providerError(response.status === 403 ? 'POYNT_BUSINESS_READ_PERMISSION_REQUIRED' : 'POYNT_BUSINESS_LOOKUP_FAILED', 503);
    }
    const terminals = [];
    for (const store of Array.isArray(business.stores) ? business.stores : []) {
      for (const device of Array.isArray(store.storeDevices) ? store.storeDevices : []) {
        if (device.type && String(device.type).toUpperCase() !== 'TERMINAL') continue;
        if (device.status && String(device.status).toUpperCase() !== 'ACTIVATED') continue;
        if (!store.id || !device.deviceId) continue;
        terminals.push({
          storeId: String(store.id),
          storeName: String(store.displayName || store.name || 'Store').slice(0, 120),
          deviceId: String(device.deviceId),
          deviceName: String(device.name || device.serialNumber || 'Poynt terminal').slice(0, 120),
        });
      }
    }
    if (!terminals.length) throw providerError('POYNT_NO_ACTIVE_TERMINALS', 404);
    return {
      businessId,
      businessName: String(business.name || business.displayName || 'Poynt merchant').slice(0, 120),
      terminals,
    };
  }

  _readPrivateKey() {
    const privateKey = String(this.config?.privateKey || '').trim();
    if (privateKey) return privateKey.replace(/\\n/g, '\n');
    const configuredPath = String(this.config?.privateKeyPath || '');
    if (!configuredPath) throw providerError('POYNT_PRIVATE_KEY_UNAVAILABLE', 503);
    const keyPath = path.isAbsolute(configuredPath)
      ? configuredPath
      : path.resolve(__dirname, '..', configuredPath);
    try { return fs.readFileSync(keyPath, 'utf8'); }
    catch { throw providerError('POYNT_PRIVATE_KEY_UNAVAILABLE', 503); }
  }

  _createAssertion() {
    const config = this.config || {};
    if (!config.appId || (!config.privateKey && !config.privateKeyPath)) throw providerError('POYNT_CONFIGURATION_MISSING', 503);
    const now = Math.floor(Date.now() / 1000);
    const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const signingInput = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
      exp: now + 300,
      iat: now,
      iss: config.appId,
      sub: config.appId,
      aud: API_HOST,
      jti: crypto.randomUUID(),
    })}`;
    try {
      const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), this._readPrivateKey());
      return `${signingInput}.${signature.toString('base64url')}`;
    } catch {
      throw providerError('POYNT_PRIVATE_KEY_INVALID', 503);
    }
  }

  async _getAccessToken() {
    if (this._accessToken && Date.now() < this._accessTokenExpiresAt - 30000) return this._accessToken;
    let response;
    try {
      response = await fetch(`${API_HOST}/token`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'api-version': API_VERSION,
          'Poynt-Request-Id': crypto.randomUUID(),
        },
        body: new URLSearchParams({
          grantType: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: this._createAssertion(),
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw providerError('POYNT_AUTH_UNAVAILABLE', 503); }
    let data;
    try { data = await response.json(); } catch { throw providerError('POYNT_AUTH_INVALID_RESPONSE'); }
    if (!response.ok || typeof data.accessToken !== 'string' || !data.accessToken) {
      throw providerError(response.status === 401 ? 'POYNT_AUTH_REJECTED' : 'POYNT_AUTH_FAILED', 503);
    }
    this._accessToken = data.accessToken;
    this._accessTokenExpiresAt = Date.now() + Math.max(60, Number(data.expiresIn) || 3600) * 1000;
    return this._accessToken;
  }

  _amountInMinorUnits(amount) {
    const value = Number(amount);
    const minor = Math.round(value * 100);
    if (!Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(minor)) {
      throw Object.assign(new Error('Tutar pozitif ve geçerli olmalı.'), { statusCode: 400, code: 'INVALID_AMOUNT' });
    }
    return minor;
  }

  async _sendCloudMessage(data) {
    const config = this._config();
    const token = await this._getAccessToken();
    let response;
    try {
      response = await fetch(`${API_HOST}/cloudMessages`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'api-version': API_VERSION,
          'Poynt-Request-Id': crypto.randomUUID(),
        },
        body: JSON.stringify({
          ttl: 60,
          businessId: config.businessId,
          storeId: config.storeId,
          deviceId: config.deviceId,
          data: JSON.stringify({
            ...data,
            callbackUrl: config.callbackUrl,
            enableStatusUpdates: true,
            'custom-http-header': `X-Poynt-Callback-Secret: ${this.getCallbackSecret()}`,
          }),
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw providerError('POYNT_CLOUD_UNAVAILABLE', 503); }
    if (!response.ok) {
      throw providerError(response.status === 401 ? 'POYNT_AUTH_REJECTED'
        : response.status === 403 ? 'POYNT_PERMISSION_DENIED'
          : response.status === 404 ? 'POYNT_TERMINAL_UNAVAILABLE'
            : 'POYNT_CLOUD_MESSAGE_FAILED', response.status === 400 ? 400 : 502);
    }
    return true;
  }

  async _startPayment(amount, currency, authOnly, extra = {}) {
    const referenceId = crypto.randomUUID();
    const payment = {
      amount: this._amountInMinorUnits(amount),
      currency: String(currency || this.defaultCurrency).toUpperCase(),
      authzOnly: authOnly,
      referenceId,
      disableManual: true,
      disableMSR: true,
      disableTip: true,
      ...(extra.orderId ? { orderId: String(extra.orderId).slice(0, 120) } : {}),
      ...(extra.description ? { notes: String(extra.description).slice(0, 120) } : {}),
    };
    if (!/^[A-Z]{3}$/.test(payment.currency)) {
      throw Object.assign(new Error('Para birimi ISO kodu geçersiz.'), { statusCode: 400, code: 'INVALID_CURRENCY' });
    }
    await this._sendCloudMessage({ payment: JSON.stringify(payment) });
    return {
      success: false,
      pending: true,
      requiresAction: true,
      action: authOnly ? 'preauth' : 'sale',
      status: 'pending',
      providerStatus: 'TERMINAL_REQUESTED',
      reason: 'terminal_payment_pending',
      transactionId: referenceId,
      amount: Number(amount),
      currency: payment.currency,
      message: 'Ödeme isteği Poynt terminaline gönderildi; terminal sonucu bekleniyor.',
    };
  }

  async sale(_terminalId, amount, _proxy = null, extra = {}) {
    return this._startPayment(amount, extra.currency, false, extra);
  }

  async preAuth(_terminalId, amount, _proxy = null, extra = {}) {
    return this._startPayment(amount, extra.currency, true, extra);
  }

  async _transactionAction(action, transactionId, amount, extra = {}) {
    const originalId = String(transactionId || '').trim();
    if (!originalId || originalId.length > 255 || /[\r\n]/.test(originalId)) {
      throw Object.assign(new Error('Poynt transaction ID geçersiz.'), { statusCode: 400, code: 'POYNT_TRANSACTION_ID_INVALID' });
    }
    const referenceId = crypto.randomUUID();
    const data = {
      action,
      transactionId: originalId,
      referenceId,
      currency: String(extra.currency || this.defaultCurrency).toUpperCase(),
    };
    if (amount != null) data.purchaseAmount = this._amountInMinorUnits(amount);
    await this._sendCloudMessage(data);
    return {
      success: false,
      pending: true,
      requiresAction: true,
      action,
      status: 'pending',
      providerStatus: 'TERMINAL_REQUESTED',
      reason: 'terminal_action_pending',
      transactionId: referenceId,
      amount: amount == null ? null : Number(amount),
      currency: data.currency,
      message: 'İşlem isteği Poynt terminaline gönderildi; terminal sonucu bekleniyor.',
    };
  }

  async capture(transactionId, amount, _proxy = null, extra = {}) {
    return this._transactionAction('capture', transactionId, amount, extra);
  }

  async refund(transactionId, amount, _proxy = null, extra = {}) {
    return this._transactionAction('refund', transactionId, amount, extra);
  }

  async voidTransaction(transactionId, _proxy = null, extra = {}) {
    return this._transactionAction('void', transactionId, null, extra);
  }
}

module.exports = PoyntTerminalProvider;
