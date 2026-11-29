'use strict';

const { fetch } = require('undici');

class KurvProvider {
  constructor(key, config = {}) {
    this.key = key;
    this.type = 'kurv';
    this.name = config.name || 'Kurv';
    this.config = config;
    this.apiKey = String(config.apiKey || '');
    this.environment = String(config.environment || 'sandbox').toLowerCase();
    this.baseUrl = this.environment === 'production'
      ? 'https://api.kurv.app'
      : 'https://api-sandbox.kurv.app';
    this.defaultCurrency = config.currency || 'USD';
    this.capabilities = { hostedPaymentRequest: true, paymentStatusQuery: true, sale: false, preAuthorization: false };
  }

  async request(path, options = {}) {
    if (!this.apiKey) throw Object.assign(new Error('Kurv API key yapılandırılmamış'), { statusCode: 503, code: 'KURV_NOT_CONFIGURED' });
    const expectedPrefix = this.environment === 'production' ? 'kp_live_' : 'kp_test_';
    if (!this.apiKey.startsWith(expectedPrefix)) {
      throw Object.assign(new Error('Kurv API key seçili ortamla eşleşmiyor'), { statusCode: 503, code: 'KURV_ENVIRONMENT_KEY_MISMATCH' });
    }
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json', ...options.headers },
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = Object.assign(new Error('Kurv API isteği başarısız oldu'), {
        statusCode: response.status >= 500 ? 502 : response.status,
        code: `KURV_HTTP_${response.status}`,
      });
      throw error;
    }
    return data;
  }

  async createHostedPaymentRequest(input) {
    const methods = Array.isArray(input.requestMethods) ? input.requestMethods.map((v) => String(v).toUpperCase()) : ['WEB'];
    if (!methods.length || methods.some((method) => !['WEB', 'EMAIL', 'SMS'].includes(method))) {
      throw Object.assign(new Error('requestMethods WEB, EMAIL veya SMS değerlerinden oluşmalı'), { statusCode: 400, code: 'KURV_REQUEST_METHOD_INVALID' });
    }
    if (methods.includes('EMAIL') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.email || ''))) {
      throw Object.assign(new Error('EMAIL yöntemi için geçerli email gerekli'), { statusCode: 400, code: 'KURV_EMAIL_REQUIRED' });
    }
    if (methods.includes('SMS') && !/^\+[1-9]\d{7,14}$/.test(String(input.mobileNumber || ''))) {
      throw Object.assign(new Error('SMS yöntemi için E.164 telefon numarası gerekli'), { statusCode: 400, code: 'KURV_MOBILE_REQUIRED' });
    }
    if (methods.includes('WEB') && !input.email && !input.mobileNumber) {
      throw Object.assign(new Error('WEB yöntemi için müşteri e-posta veya telefonu gerekli'), { statusCode: 400, code: 'KURV_CONTACT_REQUIRED' });
    }
    if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.email))) {
      throw Object.assign(new Error('Geçerli müşteri e-postası gerekli'), { statusCode: 400, code: 'KURV_EMAIL_INVALID' });
    }
    const amount = Number(input.amount);
    const currency = String(input.currency || this.defaultCurrency).toUpperCase();
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000 || !/^[A-Z]{3}$/.test(currency)) {
      throw Object.assign(new Error('Pozitif tutar ve ISO 4217 para birimi gerekli'), { statusCode: 400, code: 'KURV_AMOUNT_INVALID' });
    }
    const firstName = String(input.customerFirstName || '').trim();
    const lastName = String(input.customerLastName || '').trim();
    if (!firstName || firstName.length > 100 || lastName.length > 100) {
      throw Object.assign(new Error('Müşteri adı gerekli ve 100 karakterden kısa olmalı'), { statusCode: 400, code: 'KURV_CUSTOMER_NAME_INVALID' });
    }
    const payload = {
      request_methods: methods,
      reference_number: String(input.referenceNumber || '').slice(0, 120) || undefined,
      email: input.email || undefined,
      mobile_number: input.mobileNumber || undefined,
      customer_first_name: firstName,
      customer_last_name: lastName || undefined,
      amount,
      currency,
      fixed_amount: true,
      payment_type: 'DB',
      payment_frequency: 'ONE-TIME',
      send_confirmation: 'true',
      redirect_url: input.redirectUrl,
      cancel_url: input.cancelUrl,
      response_url: input.responseUrl,
    };
    const data = await this.request('/payment-requests/', { method: 'POST', body: JSON.stringify(payload) });
    const row = data.transaction || data.payment_request || data;
    const transactionId = row.transaction_id || data.transaction_id;
    const checkoutUrl = row.short_url || row.long_url || row.url || row.checkout_url || data.short_url || data.long_url || data.url || data.checkout_url;
    if (!transactionId || !checkoutUrl || !/^https:\/\//i.test(checkoutUrl)) {
      throw Object.assign(new Error('Kurv güvenli hosted ödeme bağlantısı döndürmedi'), { statusCode: 502, code: 'KURV_RESPONSE_INVALID' });
    }
    return { provider: 'kurv', transactionId: String(transactionId), checkoutUrl, status: row.status || 'pending' };
  }

  async testAuthentication() {
    await this.request('/payment-requests?page=1&limit=1', { method: 'GET' });
    return { success: true, provider: this.key, environment: this.environment };
  }

  async getPaymentRequest(transactionId) {
    const id = String(transactionId || '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw Object.assign(new Error('Kurv transaction id geçersiz'), { statusCode: 400, code: 'KURV_TRANSACTION_ID_INVALID' });
    const data = await this.request(`/payment-requests/${encodeURIComponent(id)}`, { method: 'GET' });
    const row = data.transaction || data.payment_request || data;
    return {
      provider: 'kurv', transactionId: String(row.transaction_id || id),
      status: String(row.status || 'unknown'), paymentDate: row.payment_date || null,
      amount: Number.isFinite(Number(row.amount)) ? Number(row.amount) : null,
      currency: /^[A-Z]{3}$/.test(String(row.currency || '').toUpperCase()) ? String(row.currency).toUpperCase() : null,
    };
  }
}

module.exports = KurvProvider;
