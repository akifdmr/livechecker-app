const BaseProvider = require('../core/BaseProvider');

class PayPalProvider extends BaseProvider {
  constructor(key, config) {
    super(key, config);
    this.config = config;
    this.environment = String(config.environment || 'sandbox').toLowerCase();
    this.baseUrl = this.environment === 'production'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';
  }

  async _accessToken() {
    if (!this.config.clientId || !this.config.clientSecret) {
      throw Object.assign(new Error('PayPal API credentials yapılandırılmamış'), { statusCode: 503, code: 'PAYPAL_NOT_CONFIGURED' });
    }
    const response = await fetch(`${this.baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw Object.assign(new Error('PayPal access token alınamadı'), { statusCode: 502, code: 'PAYPAL_AUTH_FAILED' });
    }
    return data.access_token;
  }

  async _request(path, method, body, requestId) {
    const accessToken = await this._accessToken();
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        ...(requestId ? { 'PayPal-Request-Id': String(requestId).slice(0, 108) } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error('PayPal API isteği başarısız'), {
        statusCode: response.status >= 500 ? 502 : 422,
        code: data.name || 'PAYPAL_API_ERROR',
      });
    }
    return data;
  }

  async createCheckoutSession({ amount, currency, referenceId, requestId } = {}) {
    const value = Number(amount);
    const isoCurrency = String(currency || this.config.currency || 'USD').toUpperCase();
    if (!Number.isFinite(value) || value <= 0) throw new Error('amount pozitif bir sayı olmalı');
    if (!/^[A-Z]{3}$/.test(isoCurrency)) throw new Error('Geçerli ISO para birimi gerekli');
    for (const field of ['returnUrl', 'cancelUrl']) {
      if (!/^https:\/\//i.test(String(this.config[field] || ''))) {
        throw Object.assign(new Error(`PayPal ${field} HTTPS URL olarak yapılandırılmalı`), { statusCode: 503, code: 'PAYPAL_RETURN_URL_NOT_CONFIGURED' });
      }
    }
    const returnUrl = new URL(this.config.returnUrl);
    returnUrl.searchParams.set('providerKey', this.key);
    const order = await this._request('/v2/checkout/orders', 'POST', {
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: String(referenceId || this.key).slice(0, 256),
        custom_id: String(referenceId || this.key).slice(0, 127),
        amount: { currency_code: isoCurrency, value: value.toFixed(2) },
      }],
      application_context: {
        return_url: returnUrl.toString(),
        cancel_url: this.config.cancelUrl,
        user_action: 'PAY_NOW',
      },
    }, requestId);
    const approval = (order.links || []).find((link) => link.rel === 'payer-action' || link.rel === 'approve');
    const approvalUrl = (() => { try { return new URL(approval?.href); } catch { return null; } })();
    const expectedApprovalHost = this.environment === 'production' ? 'www.paypal.com' : 'www.sandbox.paypal.com';
    if (!order.id || !approvalUrl || approvalUrl.protocol !== 'https:' || approvalUrl.hostname !== expectedApprovalHost) {
      throw Object.assign(new Error('PayPal onay bağlantısı oluşturulamadı'), { statusCode: 502, code: 'PAYPAL_APPROVAL_URL_MISSING' });
    }
    return { orderId: order.id, checkoutUrl: approvalUrl.toString(), status: order.status };
  }

  async captureOrder(orderId, requestId, expectedUserId) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(orderId || ''))) throw new Error('Geçersiz PayPal orderId');
    const order = await this._request(`/v2/checkout/orders/${encodeURIComponent(orderId)}`, 'GET');
    const owner = order.purchase_units?.[0]?.custom_id;
    if (order.status !== 'APPROVED' || String(owner) !== String(expectedUserId)) {
      throw Object.assign(new Error('PayPal order onaylanmamış veya bu kullanıcıya ait değil'), { statusCode: 403, code: 'PAYPAL_ORDER_NOT_OWNED' });
    }
    const result = await this._request(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, 'POST', {}, requestId);
    const capture = result.purchase_units?.[0]?.payments?.captures?.[0];
    return {
      success: result.status === 'COMPLETED',
      orderId: result.id || orderId,
      captureId: capture?.id || null,
      status: result.status || 'UNKNOWN',
      currency: capture?.amount?.currency_code || null,
      amount: capture?.amount?.value || null,
    };
  }

  async refund(captureId, amount, _proxy, extra = {}) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(captureId || ''))) throw new Error('Geçersiz PayPal capture ID');
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) throw new Error('İade tutarı pozitif olmalı');
    const data = await this._request(
      `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`,
      'POST',
      {
        amount: {
          currency_code: String(extra.currency || this.config.currency || 'USD').toUpperCase(),
          value: value.toFixed(2),
        },
      },
      extra.idempotencyKey,
    );
    return {
      success: data.status === 'COMPLETED',
      status: data.status === 'PENDING' ? 'pending' : data.status === 'COMPLETED' ? 'refunded' : 'declined',
      providerStatus: data.status || 'UNKNOWN',
      transactionId: data.id || null,
      amount: data.amount?.value || value.toFixed(2),
      currency: data.amount?.currency_code || extra.currency || this.config.currency || 'USD',
      providerCode: data.status === 'COMPLETED' ? null : 'PAYPAL_REFUND_NOT_COMPLETED',
      message: data.status === 'COMPLETED' ? 'PayPal refund completed' : 'PayPal refund is not completed',
    };
  }

  capabilities() {
    return { hostedCheckout: true, capture: true, refund: true, void: false, tokenizedPayment: false, rawCardVerification: false };
  }
}

module.exports = PayPalProvider;
