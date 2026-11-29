const fs = require('fs');
const path = require('path');
const https = require('https');
const querystring = require('querystring');
const BaseProvider = require('../core/BaseProvider');

const NVP_VERSION = '204.0';
const DATA_DIR = path.resolve(__dirname, '..', 'data');

class PayPalNvpProvider extends BaseProvider {
  constructor(key, config) {
    super(key, config);
    this.config = config;
    this.environment = String(config.environment || 'sandbox').toLowerCase();
    this.endpoint = this.environment === 'production'
      ? 'https://api.paypal.com/nvp'
      : 'https://api.sandbox.paypal.com/nvp';
    this.approvalHost = this.environment === 'production' ? 'www.paypal.com' : 'www.sandbox.paypal.com';
  }

  _credentials() {
    if (!this.config.apiUsername || !this.config.apiPassword || !this.config.certificateFile) {
      throw Object.assign(new Error('PayPal NVP kimlik bilgileri yapılandırılmamış'), { statusCode: 503, code: 'PAYPAL_NVP_NOT_CONFIGURED' });
    }
    const filename = String(this.config.certificateFile);
    const renderSecret = /^\/etc\/secrets\/[A-Za-z0-9_. -]{1,180}$/.test(filename);
    if ((!renderSecret && path.basename(filename) !== filename) ||
        (!renderSecret && !/^[A-Za-z0-9_. -]{1,180}$/.test(filename))) {
      throw Object.assign(new Error('PayPal sertifika dosyası adı geçersiz'), { statusCode: 503, code: 'PAYPAL_NVP_CERT_INVALID' });
    }
    return renderSecret ? filename : path.join(DATA_DIR, filename);
  }

  async _certificate() {
    const requestedFilename = this._credentials();
    let filename;
    const trustedDirectory = requestedFilename.startsWith('/etc/secrets/') ? '/etc/secrets' : DATA_DIR;
    let pem;
    try {
      const stat = await fs.promises.lstat(requestedFilename);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('invalid certificate path');
      filename = await fs.promises.realpath(requestedFilename);
      if (path.dirname(filename) !== trustedDirectory) throw new Error('certificate path outside trusted directory');
      pem = await fs.promises.readFile(filename);
    } catch {
      throw Object.assign(new Error('PayPal NVP sertifika dosyası api/data veya /etc/secrets içinde geçerli bir dosya olmalı'), { statusCode: 503, code: 'PAYPAL_NVP_CERT_MISSING' });
    }
    if (!pem.includes(Buffer.from('-----BEGIN PRIVATE KEY-----')) &&
        !pem.includes(Buffer.from('-----BEGIN RSA PRIVATE KEY-----')) &&
        !pem.includes(Buffer.from('-----BEGIN ENCRYPTED PRIVATE KEY-----'))) {
      throw Object.assign(new Error('PayPal NVP PEM dosyasında private key bulunamadı'), { statusCode: 503, code: 'PAYPAL_NVP_CERT_INVALID' });
    }
    return pem;
  }

  async _request(method, params) {
    const pem = await this._certificate();
    const body = querystring.stringify({
      USER: this.config.apiUsername,
      PWD: this.config.apiPassword,
      VERSION: NVP_VERSION,
      METHOD: method,
      ...params,
    });
    const responseBody = await new Promise((resolve, reject) => {
      const request = https.request(this.endpoint, {
        method: 'POST',
        cert: pem,
        key: pem,
        passphrase: this.config.certificatePassphrase || undefined,
        rejectUnauthorized: true,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 20000,
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve({ statusCode: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      request.on('timeout', () => request.destroy(new Error('PayPal NVP isteği zaman aşımına uğradı')));
      request.on('error', reject);
      request.end(body);
    }).catch((error) => {
      throw Object.assign(new Error(error.message === 'PayPal NVP isteği zaman aşımına uğradı' ? error.message : 'PayPal NVP bağlantısı kurulamadı'), {
        statusCode: 502,
        code: 'PAYPAL_NVP_TRANSPORT_ERROR',
      });
    });
    if (responseBody.statusCode < 200 || responseBody.statusCode >= 300) {
      throw Object.assign(new Error('PayPal NVP isteği başarısız'), { statusCode: 502, code: 'PAYPAL_NVP_HTTP_ERROR' });
    }
    const data = querystring.parse(responseBody.body);
    const ack = String(data.ACK || '').toLowerCase();
    if (!['success', 'successwithwarning'].includes(ack)) {
      // PayPal's raw response can contain account and transaction data; never expose or log it.
      throw Object.assign(new Error('PayPal NVP işlemi reddedildi'), {
        statusCode: 422,
        code: 'PAYPAL_NVP_DECLINED',
        providerCode: String(data.L_ERRORCODE0 || 'PAYPAL_ERROR').slice(0, 40),
      });
    }
    return data;
  }

  async createCheckoutSession({ amount, currency, referenceId } = {}) {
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
    returnUrl.searchParams.set('paypalFlow', 'nvp');
    const cancelUrl = new URL(this.config.cancelUrl);
    cancelUrl.searchParams.set('providerKey', this.key);
    cancelUrl.searchParams.set('paypalFlow', 'nvp');
    cancelUrl.searchParams.set('paypalCancelled', '1');
    const data = await this._request('SetExpressCheckout', {
      RETURNURL: returnUrl.toString(),
      CANCELURL: cancelUrl.toString(),
      PAYMENTREQUEST_0_PAYMENTACTION: 'Sale',
      PAYMENTREQUEST_0_AMT: value.toFixed(2),
      PAYMENTREQUEST_0_CURRENCYCODE: isoCurrency,
      PAYMENTREQUEST_0_CUSTOM: String(referenceId || '').slice(0, 256),
      PAYMENTREQUEST_0_INVNUM: `pos-${String(referenceId || 'user').slice(0, 90)}-${Date.now()}`,
      NOSHIPPING: '1',
    });
    const token = String(data.TOKEN || '');
    if (!token) throw Object.assign(new Error('PayPal NVP onay tokenı oluşturulamadı'), { statusCode: 502, code: 'PAYPAL_NVP_TOKEN_MISSING' });
    const approvalUrl = new URL('https://' + this.approvalHost + '/cgi-bin/webscr');
    approvalUrl.searchParams.set('cmd', '_express-checkout');
    approvalUrl.searchParams.set('token', token);
    return { orderId: token, checkoutUrl: approvalUrl.toString(), status: 'CREATED' };
  }

  async captureOrder(token, payerId, expectedUserId, requestId) {
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(String(token || ''))) throw new Error('Geçersiz PayPal token');
    if (!/^[A-Za-z0-9]{1,13}$/.test(String(payerId || ''))) throw new Error('Geçersiz PayPal PayerID');
    const details = await this._request('GetExpressCheckoutDetails', { TOKEN: token });
    const amount = Number(details.PAYMENTREQUEST_0_AMT);
    const currency = String(details.PAYMENTREQUEST_0_CURRENCYCODE || '').toUpperCase();
    if (String(details.PAYERID || '') !== String(payerId) ||
        String(details.PAYMENTREQUEST_0_CUSTOM || '') !== String(expectedUserId) ||
        String(details.CHECKOUTSTATUS || '').toLowerCase() !== 'paymentactionnotinitiated' ||
        !Number.isFinite(amount) || amount <= 0 || !/^[A-Z]{3}$/.test(currency)) {
      throw Object.assign(new Error('PayPal onayı kullanıcı veya ödeme bilgileriyle eşleşmiyor'), { statusCode: 403, code: 'PAYPAL_NVP_ORDER_NOT_OWNED' });
    }
    const data = await this._request('DoExpressCheckoutPayment', {
      TOKEN: token,
      PAYERID: payerId,
      PAYMENTREQUEST_0_PAYMENTACTION: 'Sale',
      PAYMENTREQUEST_0_AMT: amount.toFixed(2),
      PAYMENTREQUEST_0_CURRENCYCODE: currency,
      ...(requestId && String(requestId).replace(/[^A-Za-z0-9]/g, '').slice(0, 38)
        ? { MSGSUBID: String(requestId).replace(/[^A-Za-z0-9]/g, '').slice(0, 38) }
        : {}),
    });
    const status = String(data.PAYMENTINFO_0_PAYMENTSTATUS || data.ACK || 'UNKNOWN');
    const success = ['completed', 'processed'].includes(status.toLowerCase());
    return {
      success,
      orderId: token,
      captureId: data.PAYMENTINFO_0_TRANSACTIONID || null,
      status,
      currency: data.PAYMENTINFO_0_CURRENCYCODE || currency,
      amount: data.PAYMENTINFO_0_AMT || amount.toFixed(2),
    };
  }

  capabilities() {
    return { hostedCheckout: true, capture: true, refund: false, void: false, tokenizedPayment: false, rawCardVerification: false };
  }
}

module.exports = PayPalNvpProvider;
