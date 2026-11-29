// ============================================================
// apps/api/providers/CloverProvider.js — v17.1
//
// v17 → v17.1 değişiklikler:
//  ⭐ FIX: _chargeWithEcomRetry — retry koşulu sadece /ecomind/i (statusCode 400 ile sınırlı)
//  ⭐ FIX: verify() — options normalizasyonu netleştirildi, fallbackToAuth doğru okunuyor
//  ⭐ DIAG: ProxyAgent oluşturma hatası syscall bilgisiyle loglanıyor
//  ⭐ DIAG: _safeFetch içindeki ENOSYS hataları [CLOVER-...-ENOSYS] olarak işaretleniyor
// ============================================================
const BaseProvider = require('../core/BaseProvider');

let ProxyAgent = null;
try {
  ({
    ProxyAgent
  } = require('undici'));
} catch (_) {}

const TOKEN_REGEX = /^clv_[A-Za-z0-9]+$/;

// FALLBACK tetikleyen sebepler — sadece "belki LIVE" durumları
const FALLBACK_REASONS = new Set([
  'do_not_honor',
  'zero_auth_unsupported',
  'invalid_payment_method',
  'invalid_amount',
]);

class CloverProvider extends BaseProvider {
  constructor(key, config) {
    if (config === undefined && typeof key === 'object' && key !== null) {
      config = key;
      key = 'clover3';
    }
    super(key, config);
    this.config = config || {};

    if (!this.config.chargeUrl) {
      console.warn(`[CLOVER-INIT][${this.key}] ⚠ chargeUrl eksik`);
    }
    if (!this.config.tokenUrl) {
      this.config.tokenUrl = 'https://token.clover.com/v1/tokens';
    }
    if (!this.config.publicKey) {
      console.warn(`[CLOVER-INIT][${this.key}] ⚠ publicKey eksik — tokenize çalışmayacak`);
    }

    this.staticProxy = String(
      this.config.staticProxy ||
      this.config.proxy ||
      process.env.CLOVER_STATIC_PROXY ||
      ''
    ).trim() || null;

    this.staticForwardedFor = String(
      this.config.forwardedFor ||
      process.env.CLOVER_FORWARDED_FOR ||
      ''
    ).trim() || null;

    this.proxyDispatcher = null;
    if (this.staticProxy) {
      if (!ProxyAgent) {
        console.warn(`[CLOVER-INIT][${this.key}] ⚠ undici yüklü değil`);
      } else {
        try {
          this.proxyDispatcher = new ProxyAgent(this.staticProxy);
          console.log(
            `[CLOVER-INIT][${this.key}] ✅ Static proxy: ${this.staticProxy.replace(/\/\/[^@]+@/, '//***@')}`
          );
        } catch (e) {
          // ⭐ DIAG: ENOSYS detayı
          console.error(
            `[CLOVER-INIT][${this.key}] ❌ ProxyAgent: ${e.message}`, {
              code: e.code,
              syscall: e.syscall,
              errno: e.errno
            }
          );
        }
      }
    } else {
      console.log(`[CLOVER-INIT][${this.key}] ℹ️  Proxy YOK — direct`);
    }

    console.log(
      `[CLOVER-INIT][${this.key}] tokenUrl=${this.config.tokenUrl} ` +
      `chargeUrl=${this.config.chargeUrl} ` +
      `publicKey=${String(this.config.publicKey || '').slice(0, 8)}…`
    );
  }

  // ============================================================
  _safeFetch(url, opts = {}) {
    const call = this.proxyDispatcher ?
      fetch(url, {
        ...opts,
        dispatcher: this.proxyDispatcher
      }) :
      fetch(url, opts);

    // ⭐ DIAG: ENOSYS hatasını zenginleştir
    return call.catch((e) => {
      if (e && (e.code === 'ENOSYS' || /function not implemented/i.test(String(e.message || '')))) {
        console.error(
          `[CLOVER-${this.key}-ENOSYS] Function not implemented\n` +
          `   url: ${url}\n` +
          `   code: ${e.code}\n` +
          `   syscall: ${e.syscall || 'N/A'}\n` +
          `   errno: ${e.errno || 'N/A'}\n` +
          `   → Konteyner seccomp/kernel kısıtlaması; kod fix değil.`
        );
      }
      throw e;
    });
  }

  _forwardedFor() {
    return this.staticForwardedFor || '127.0.0.1';
  }

  _p(tag) {
    return `[CLOVER-${this.key}-${tag}]`;
  }

  _safeStr(v, fallback = null) {
    if (v === null || v === undefined) return fallback;
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v === 'object') {
      if (typeof v.message === 'string') return v.message;
      if (typeof v.error === 'string') return v.error;
      try {
        const s = JSON.stringify(v);
        return s.length > 500 ? s.slice(0, 500) + '…' : s;
      } catch (_) {
        return String(v);
      }
    }
    return String(v);
  }

  _parseExpiry(card) {
    let expMonth = card.expMonth;
    let expYear = card.expYear;
    if ((!expMonth || !expYear) && card.exp) {
      const parts = String(card.exp).split('/');
      expMonth = Number(parts[0]);
      const yearPart = parts[1] || '';
      expYear = yearPart.length === 2 ? 2000 + Number(yearPart) : Number(yearPart);
    }
    return {
      expMonth,
      expYear
    };
  }

  _validateCard(card) {
    const cleanPan = card && card.pan ? String(card.pan).replace(/\D/g, '') : '';
    if (!cleanPan || cleanPan.length < 12 || cleanPan.length > 19) {
      return {
        ok: false,
        reason: 'invalid_pan',
        raw: {
          message: 'Invalid PAN length'
        }
      };
    }
    if (!/^\d+$/.test(cleanPan)) {
      return {
        ok: false,
        reason: 'invalid_pan',
        raw: {
          message: 'PAN contains non-numeric'
        }
      };
    }

    const {
      expMonth,
      expYear
    } = this._parseExpiry(card);
    if (!expMonth || expMonth < 1 || expMonth > 12) {
      return {
        ok: false,
        reason: 'invalid_expiry',
        raw: {
          message: `Invalid expMonth: ${expMonth}`
        }
      };
    }
    const yy = Number(expYear);
    if (!yy || yy < 2024 || yy > 2099) {
      return {
        ok: false,
        reason: 'invalid_expiry',
        raw: {
          message: `Invalid expYear: ${expYear}`
        }
      };
    }
    if (!card.cvv || !/^\d{3,4}$/.test(String(card.cvv))) {
      return {
        ok: false,
        reason: 'invalid_cvv',
        raw: {
          message: 'Invalid CVV'
        }
      };
    }

    return {
      ok: true,
      pan: cleanPan,
      expMonth,
      expYear,
      cvv: String(card.cvv)
    };
  }

  _isToken(value) {
    return typeof value === 'string' && TOKEN_REGEX.test(value);
  }

  // ============================================================
  // TOKENİZASYON
  // ============================================================
  async _createToken(card) {
    const {
      config
    } = this;

    if (!config.publicKey) {
      return {
        success: false,
        reason: 'provider_config_error',
        message: 'Clover publicKey eksik (tokenize için gerekli)',
      };
    }

    const v = this._validateCard(card);
    if (!v.ok) {
      return {
        success: false,
        reason: v.reason,
        message: v.raw && v.raw.message,
        raw: v.raw,
      };
    }

    const tokenUrl = config.tokenUrl || 'https://token.clover.com/v1/tokens';

    console.log(
      `${this._p('TOKENIZE')} pan=${v.pan.slice(0, 6)}****${v.pan.slice(-4)} ` +
      `exp=${v.expMonth}/${v.expYear}` +
      (this.staticProxy ? ' | proxy' : ' | direct')
    );

    let res;
    try {
      res = await this._safeFetch(tokenUrl, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          apikey: config.publicKey,
          'x-forwarded-for': this._forwardedFor(),
        },
        body: JSON.stringify({
          card: {
            number: v.pan,
            exp_month: v.expMonth,
            exp_year: Number(v.expYear),
            cvv: v.cvv,
          },
        }),
      });
    } catch (err) {
      console.error(`${this._p('TOKENIZE')} 💥 Fetch: ${err.message}`);
      throw new Error(
        `PROVIDER_ERROR: Clover tokenize fetch - ${this._safeStr(err.message, 'network')}`
      );
    }

    const text = await res.text();
    console.log(`${this._p('TOKENIZE')} HTTP ${res.status}`);

    if (res.status === 401) {
      throw new Error(`PROVIDER_ERROR: Clover tokenize 401 - publicKey geçersiz`);
    }
    if (res.status === 404) {
      throw new Error(`PROVIDER_ERROR: Clover tokenize 404 - endpoint yok: ${tokenUrl}`);
    }
    if (res.status === 429) {
      throw new Error(`PROVIDER_ERROR: Clover tokenize 429 - rate limit`);
    }
    if (res.status >= 500) {
      throw new Error(`PROVIDER_ERROR: Clover tokenize ${res.status}`);
    }

    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch (_) {
      throw new Error(`PROVIDER_ERROR: Clover tokenize parse - ${text.substring(0, 200)}`);
    }

    if (res.status === 400) {
      const errCode = String((data.error && data.error.code) || '').toLowerCase();
      const errMsg = this._safeStr((data.error && data.error.message) || data.message, null);
      const msgLower = (errMsg || '').toLowerCase();

      let reason = 'invalid_card';
      if (errCode === 'expired_card' || /expired/i.test(msgLower)) reason = 'expired_card';
      else if (errCode === 'invalid_card' || /invalid.*(card|pan|number)/i.test(msgLower)) reason = 'invalid_card_number';
      else if (/cvv|cvc/i.test(msgLower)) reason = 'cvv_mismatch';
      else if (/expiry|expiration/i.test(msgLower)) reason = 'invalid_expiry';

      console.log(`${this._p('TOKENIZE')} 400 kart reddi: ${reason} (${errMsg})`);
      return {
        success: false,
        reason,
        message: errMsg,
        raw: data
      };
    }

    if (res.status === 402) {
      const errMsg = this._safeStr((data.error && data.error.message) || data.message, null);
      const msgLower = (errMsg || '').toLowerCase();
      let reason = 'declined';
      if (/insufficient/i.test(msgLower)) reason = 'insufficient_funds';
      else if (/do not honor/i.test(msgLower)) reason = 'do_not_honor';
      else if (/pick up|stolen/i.test(msgLower)) reason = 'pick_up_card';
      else if (/expired/i.test(msgLower)) reason = 'expired_card';
      return {
        success: false,
        reason,
        message: errMsg,
        raw: data
      };
    }

    const token = data.id || data.token || data.source;
    if (!token || !TOKEN_REGEX.test(String(token))) {
      throw new Error(
        `PROVIDER_ERROR: Clover tokenize geçerli clv_ token döndürmedi (aldı: ${this._safeStr(token, 'yok')})`
      );
    }

    console.log(`${this._p('TOKENIZE')} ✅ token=${String(token).slice(0, 12)}…`);
    return {
      success: true,
      token: String(token),
      raw: data
    };
  }

  async _resolveToken(cardOrToken) {
    if (this._isToken(cardOrToken)) {
      return {
        success: true,
        token: cardOrToken
      };
    }
    return {
      success: false,
      reason: 'hosted_token_required',
      message: 'Clover Hosted iFrame tarafından üretilmiş clv_ token gerekli.',
    };
  }

  // ============================================================
  // PUBLIC — preauth / sale
  // ============================================================
  async preauth(cardOrToken, amount, _proxyStr = null, extra = {}) {
    const t = await this._resolveToken(cardOrToken);
    if (!t.success) return t;
    return this._chargeWithEcomRetry({
      token: t.token,
      amount,
      capture: false,
      tag: 'PREAUTH',
      extra,
    });
  }

  async preAuth(cardOrToken, amount, _proxyStr = null, extra = {}) {
    return this.preauth(cardOrToken, amount, _proxyStr, extra);
  }

  async sale(cardOrToken, amount, _proxyStr = null, extra = {}) {
    const t = await this._resolveToken(cardOrToken);
    if (!t.success) return t;
    return this._chargeWithEcomRetry({
      token: t.token,
      amount,
      capture: true,
      tag: 'SALE',
      extra,
    });
  }

  // ============================================================
  // PUBLIC — verify
  // ============================================================
  async verify(card, proxyStr = null, options = {}) {
    // proxyStr bazen options objesi olarak gelebilir (backward compat)
    if (
      proxyStr !== null &&
      typeof proxyStr === 'object' &&
      !Array.isArray(proxyStr) &&
      (options === undefined || options === null || Object.keys(options).length === 0)
    ) {
      options = proxyStr;
      proxyStr = null;
    }
    if (options == null) options = {};

    const fallbackToAuth = options.fallbackToAuth === true;

    const t = await this._resolveToken(card);
    if (!t.success) return t;

    const supportsZero = this.config.zeroAuth !== false;
    const requestedAmount = Number(
      options.amount != null ? options.amount :
      card && card._amount != null ? card._amount : 0
    );
    const amount = Number.isFinite(requestedAmount) && requestedAmount > 0 ?
      requestedAmount :
      0;

    if (amount === 0 && !supportsZero) {
      if (fallbackToAuth) {
        console.warn(
          `${this._p('VERIFY')} ⚠ zeroAuth=false → $1.2 + void fallback (kullanıcı istedi)`
        );
        return this._verifyWithFallback(t.token);
      }
      console.log(`${this._p('VERIFY')} ⚠ zeroAuth=false, fallback istenmedi → DEAD`);
      return {
        success: false,
        reason: 'zero_auth_unsupported',
        status: 'DEAD',
        message: 'Bu merchant $0 auth desteklemiyor.',
        provider: this.name,
        providerKey: this.key,
        actionType: 'verify',
      };
    }

    const result = await this._chargeWithEcomRetry({
      token: t.token,
      amount,
      capture: options.capture === true || (card && card._capture === true),
      tag: 'VERIFY',
      extra: {},
      allowZero: true,
    });

    if (amount === 0 && !result.success && fallbackToAuth === true && FALLBACK_REASONS.has(result.reason))
      {
      console.warn(
        `${this._p('VERIFY')} ⚠ $0 declined (${result.reason}) → $1.2 + void fallback (kullanıcı istedi)`
      );
      const fallback = await this._verifyWithFallback(t.token);
      if (fallback.success) {
        return {
          ...fallback,
          fallbackAttempted: true,
          fallbackFrom: result.reason,
        };
      }
      return {
        ...result,
        fallbackAttempted: true,
        fallbackResult: fallback,
      };
    }

    if (amount === 0 && !result.success) {
      if (fallbackToAuth === true) {
        console.log(
          `${this._p('VERIFY')} ⚠ $0 declined (${result.reason}) — fallback listesinde yok → DEAD`
        );
      } else {
        console.log(
          `${this._p('VERIFY')} ⚠ $0 declined (${result.reason}) — fallback istenmedi → DEAD`
        );
      }
    }

    return result;
  }

  // ============================================================
  async _verifyWithFallback(token) {
    const FALLBACK_AMOUNT = 1.2;
    const result = await this._chargeWithEcomRetry({
      token,
      amount: FALLBACK_AMOUNT,
      capture: false,
      tag: 'VERIFY-FALLBACK',
      extra: {},
      allowZero: false,
    });

    result.verifyAmount = FALLBACK_AMOUNT;
    result.zeroAuthSupported = false;

    if (result.success && result.transactionId) {
      try {
        const voidRes = await this._safeFetch(
          `${this.config.chargeUrl}/${result.transactionId}/void`, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              Authorization: `Bearer ${this.config.privateKey}`,
              'content-type': 'application/json',
              'x-forwarded-for': this._forwardedFor(),
            },
          }
        );
        const voidText = await voidRes.text();
        console.log(`${this._p('VERIFY-FALLBACK')} void HTTP ${voidRes.status}`);
        result.voided = voidRes.ok;
      } catch (e) {
        console.warn(`${this._p('VERIFY-FALLBACK')} void hatası: ${e.message}`);
        result.voided = false;
      }
    }

    return result;
  }

  // ============================================================
  async _chargeWithEcomRetry({
    token,
    amount,
    capture,
    tag,
    extra = {},
    allowZero = false,
  }) {
    const value = Number(amount);
    if (!allowZero && (!Number.isFinite(value) || value <= 0)) {
      return {
        success: false,
        reason: 'invalid_amount',
        message: 'Tutar pozitif olmalı.'
      };
    }
    if (allowZero && (!Number.isFinite(value) || value < 0)) {
      return {
        success: false,
        reason: 'invalid_amount',
        message: 'Tutar negatif olamaz.'
      };
    }

    const idempotencyKey =
      extra.idempotencyKey ||
      `${this.key}-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const primaryEcomind = this.config.ecomind || 'ecom';

    let result = await this._createCharge({
      amountCents: Math.round(value * 100),
      capture,
      source: token,
      tag,
      ecomind: primaryEcomind,
      idempotencyKey,
      currency: extra.currency,
      allowZero: allowZero && value === 0,
    });

    // ⭐ FIX: retry sadece /ecomind/i mesajlı 400'de
    if (result && !result.success && result.statusCode === 400 && /ecomind/i.test(String(result.message || ''))) {
      console.log(`${this._p(tag)} ecomind=${primaryEcomind} reddi → moto denenecek`);
      result = await this._createCharge({
        amountCents: Math.round(value * 100),
        capture,
        source: token,
        tag,
        ecomind: 'moto',
        idempotencyKey: `${idempotencyKey}-moto`,
        currency: extra.currency,
        allowZero: allowZero && value === 0,
      });
    }

    return result;
  }

  // ============================================================
  async _createCharge({
    amountCents,
    capture,
    source,
    tag = 'CHARGE',
    ecomind,
    idempotencyKey,
    currency: requestedCurrency,
    allowZero = false,
  }) {
    const {
      config
    } = this;

    if (!this._isToken(source)) {
      return {
        success: false,
        reason: 'invalid_payment_method',
        message: 'clv_ token gerekli.'
      };
    }
    if (!allowZero && amountCents <= 0) {
      return {
        success: false,
        reason: 'invalid_amount',
        message: 'Geçersiz tutar.'
      };
    }
    if (!idempotencyKey || String(idempotencyKey).length > 120) {
      return {
        success: false,
        reason: 'idempotency_key_required',
        message: 'Clover işlem anahtarı gerekli.'
      };
    }

    let currency = String(requestedCurrency || config.currency || 'USD').toLowerCase();
    const finalEcomind = ecomind || config.ecomind || 'ecom';
    const clientIp = this._forwardedFor();

    const headers = {
      accept: 'application/json',
      Authorization: `Bearer ${config.privateKey}`,
      'content-type': 'application/json',
      'idempotency-key': String(idempotencyKey),
      'x-forwarded-for': clientIp,
    };

    console.log(
      `${this._p(tag + '-CHARGE')} amountCents=${amountCents} capture=${capture === true} ` +
      `currency=${currency} ecomind=${finalEcomind} source=${String(source).slice(0, 12)}…` +
      (this.staticProxy ? ' | proxy' : ' | direct')
    );

    const sendCharge = (chargeCurrency) =>
      this._safeFetch(config.chargeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          amount: amountCents,
          currency: chargeCurrency,
          capture: capture === true,
          source,
          ecomind: finalEcomind,
        }),
      });

    let chargeRes;
    try {
      chargeRes = await sendCharge(currency);
      const fallbackCurrency = String(config.fallbackCurrency || '').toUpperCase();
      if (chargeRes.status === 400 && fallbackCurrency && fallbackCurrency !== currency.toUpperCase()) {
        console.log(`${this._p(tag + '-CHARGE')} HTTP 400; retry with ${fallbackCurrency}`);
        currency = fallbackCurrency;
        chargeRes = await sendCharge(currency);
      }
    } catch (fetchErr) {
      console.error(`${this._p(tag + '-CHARGE')} 💥 Fetch: ${fetchErr.message}`);
      throw new Error(
        `PROVIDER_ERROR: Clover ${tag} charge fetch - ${this._safeStr(fetchErr.message, 'network')}`
      );
    }

    const chargeText = await chargeRes.text();
    console.log(`${this._p(tag + '-CHARGE')} HTTP ${chargeRes.status}`);

    if (chargeRes.status === 401) {
      console.error(`${this._p(tag + '-CHARGE')} 🚨 401 — privateKey geçersiz`);
      throw new Error(`PROVIDER_ERROR: Clover ${tag} charge 401`);
    }

    if (chargeRes.status === 402) {
      let chargeData = {};
      try {
        chargeData = JSON.parse(chargeText);
      } catch (_) {}

      const declineCode = String((chargeData.error && chargeData.error.declineCode) || '').toLowerCase();
      const providerCode = String((chargeData.error && chargeData.error.code) || '').toLowerCase();
      const message = this._safeStr(chargeData.error && chargeData.error.message, null);
      const msg = (message || '').toLowerCase();

      let reason = 'declined';

      if (
        declineCode === 'issuer_declined' ||
        declineCode === 'card_declined' ||
        providerCode === 'card_declined' ||
        providerCode === 'processing_error'
      ) {
        if (/insufficient\s*funds?|over\s*limit/i.test(msg)) reason = 'insufficient_funds';
        else if (/limit\s*exceeded|activity\s*limit/i.test(msg)) reason = 'limit_exceeded';
        else if (/expired/i.test(msg)) reason = 'expired_card';
        else if (/pick\s*up|stolen|lost\s*card/i.test(msg)) reason = 'pick_up_card';
        else if (/do\s*not\s*honor/i.test(msg)) reason = 'do_not_honor';
        else if (/cvv|cvc|security\s*code/i.test(msg)) reason = 'cvv_mismatch';
        else if (/invalid\s*(card|account|number)/i.test(msg)) reason = 'invalid_account';
        else if (/restricted|blocked|not\s*allowed/i.test(msg)) reason = 'restricted_card';
      }

      if (declineCode === 'insufficient_funds') reason = 'insufficient_funds';
      else if (declineCode === 'expired_card') reason = 'expired_card';
      else if (declineCode === 'incorrect_cvc') reason = 'cvv_mismatch';
      else if (declineCode === 'pick_up_card') reason = 'pick_up_card';
      else if (declineCode === 'do_not_honor') reason = 'do_not_honor';
      else if (declineCode === 'invalid_account') reason = 'invalid_account';

      console.log(`${this._p(tag + '-CHARGE')} 402 DECLINED (${declineCode}) → ${reason}`);

      return {
        success: false,
        reason,
        message,
        providerCode: this._safeStr(chargeData.error && chargeData.error.code, null),
        declineCode: this._safeStr(chargeData.error && chargeData.error.declineCode, null),
        statusCode: 402,
        raw: chargeData,
      };
    }

    if (chargeRes.status === 400) {
      let chargeData = {};
      try {
        chargeData = JSON.parse(chargeText);
      } catch (_) {}
      const msg = this._safeStr((chargeData.error && chargeData.error.message) || chargeData.message, null);
      console.error(`${this._p(tag + '-CHARGE')} 🚨 400: ${msg || 'yok'}`);
      const lower = (msg || '').toLowerCase();
      if (/token|source/.test(lower)) {
        return {
          success: false,
          reason: 'invalid_payment_method',
          message: msg,
          statusCode: 400,
          raw: chargeData
        };
      }
      return {
        success: false,
        reason: 'invalid_amount',
        message: msg || 'Provider 400',
        statusCode: 400,
        raw: chargeData
      };
    }

    if (chargeRes.status === 403) throw new Error(`PROVIDER_ERROR: Clover ${tag} charge 403 - merchant kapalı`);
    if (chargeRes.status === 429) throw new Error(`PROVIDER_ERROR: Clover ${tag} charge 429 - rate limit`);
    if (chargeRes.status >= 500) throw new Error(`PROVIDER_ERROR: Clover ${tag} charge ${chargeRes.status}`);
    if (!chargeText || chargeText.trim() === '') {
      throw new Error(`PROVIDER_ERROR: Clover ${tag} charge boş`);
    }

    let chargeData;
    try {
      chargeData = JSON.parse(chargeText);
    } catch (_) {
      throw new Error(`PROVIDER_ERROR: Clover ${tag} charge parse`);
    }

    if (
      chargeData.paid === true ||
      chargeData.captured === true ||
      chargeData.status === 'succeeded' ||
      chargeData.status === 'authorized' ||
      chargeData.status === 'captured'
    ) {
      console.log(`${this._p(tag + '-CHARGE')} ✅ ${chargeData.id}`);
      return {
        success: true,
        reason: 'approved',
        authCode: chargeData.auth_code || null,
        transactionId: chargeData.id,
        providerKey: this.key,
        providerName: this.name,
        merchantId: config.merchantId || null,
        raw: chargeData,
      };
    }

    if (chargeData.error) {
      const code = String(chargeData.error.code || '').toLowerCase();
      const msg = String(chargeData.error.message || '').toLowerCase();
      const safeMessage = this._safeStr(chargeData.error.message, null);

      if (/inv\s*term\s*id/i.test(msg)) {
        throw new Error(`PROVIDER_ERROR: Clover ${tag} - ${safeMessage || 'config'}`);
      }

      if (
        code === 'authentication_error' || code === 'unauthorized' ||
        code === 'rate_limit' ||
        msg.includes('api key') || msg.includes('authentication') ||
        msg.includes('merchant account is not open') ||
        msg.includes('rate limit') || msg.includes('too many requests')
      ) {
        throw new Error(`PROVIDER_ERROR: Clover ${tag} - ${safeMessage || code || 'provider error'}`);
      }

      let reason = 'declined';
      if (code === 'expired_card') reason = 'expired_card';
      else if (code === 'incorrect_cvc') reason = 'cvv_mismatch';
      else if (code === 'token_already_used') reason = 'token_already_used';
      else if (msg.includes('do not honor')) reason = 'do_not_honor';
      else if (msg.includes('insufficient')) reason = 'insufficient_funds';
      else if (msg.includes('pick up') || msg.includes('stolen')) reason = 'pick_up_card';
      else if (msg.includes('invalid') || msg.includes('cancelled')) reason = 'invalid_account';
      else if (msg.includes('cvv') || msg.includes('cvc')) reason = 'cvv_mismatch';

      return {
        success: false,
        reason,
        message: safeMessage,
        providerCode: this._safeStr(chargeData.error.code, null),
        raw: chargeData,
      };
    }

    return {
      success: false,
      reason: 'unknown_response',
      unknown: true,
      message: 'Bilinmeyen yanıt.',
      raw: chargeData,
    };
  }

  // ============================================================
  async capture(paymentId, amount, _proxyStr = null) {
    const {
      config
    } = this;
    const cleanAmount = Math.round(Number(amount) * 100);
    if (!paymentId) return {
      success: false,
      reason: 'missing_payment_id',
      message: 'Payment ID gerekli.'
    };
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      return {
        success: false,
        reason: 'invalid_amount',
        message: 'Geçersiz capture tutarı.'
      };
    }

    const clientIp = this._forwardedFor();
    console.log(`${this._p('CAPTURE')} paymentId=${paymentId} amount=${cleanAmount}`);

    let res;
    try {
      res = await this._safeFetch(`${config.chargeUrl}/${paymentId}/capture`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          Authorization: `Bearer ${config.privateKey}`,
          'content-type': 'application/json',
          'x-forwarded-for': clientIp,
        },
        body: JSON.stringify({
          amount: cleanAmount
        }),
      });
    } catch (err) {
      throw new Error(`PROVIDER_ERROR: Clover capture fetch - ${this._safeStr(err.message, 'network')}`);
    }

    const text = await res.text();
    console.log(`${this._p('CAPTURE')} HTTP ${res.status}`);

    if (res.status === 401 || res.status === 403) {
      throw new Error(`PROVIDER_ERROR: Clover capture ${res.status}`);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error('PROVIDER_ERROR: Clover capture parse');
    }

    if (data.status === 'captured' || data.status === 'succeeded' || data.captured === true || data.paid === true) {
      return {
        success: true,
        reason: 'captured',
        transactionId: data.id || paymentId,
        providerKey: this.key,
        providerName: this.name,
        merchantId: config.merchantId || null,
        raw: data,
      };
    }

    if (data.error) {
      const code = String(data.error.code || '').toLowerCase();
      const safeMessage = this._safeStr(data.error.message, null);
      if (code === 'authentication_error' || code === 'unauthorized') {
        throw new Error(`PROVIDER_ERROR: Clover capture - ${safeMessage || 'auth'}`);
      }
      return {
        success: false,
        reason: code || 'capture_failed',
        message: safeMessage,
        raw: data
      };
    }

    return {
      success: false,
      reason: 'unknown_response',
      message: 'Bilinmeyen capture yanıtı.',
      raw: data
    };
  }

  async refund(paymentId, amount, _proxyStr = null) {
    const {
      config
    } = this;
    const cleanAmount = Math.round(Number(amount) * 100);
    if (!paymentId) return {
      success: false,
      reason: 'missing_payment_id',
      message: 'Payment ID gerekli.'
    };
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      return {
        success: false,
        reason: 'invalid_amount',
        message: 'Geçersiz refund tutarı.'
      };
    }

    const clientIp = this._forwardedFor();
    console.log(`${this._p('REFUND')} paymentId=${paymentId} amount=${cleanAmount}`);

    let res;
    try {
      res = await this._safeFetch(`${config.chargeUrl}/${paymentId}/refund`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          Authorization: `Bearer ${config.privateKey}`,
          'content-type': 'application/json',
          'x-forwarded-for': clientIp,
        },
        body: JSON.stringify({
          amount: cleanAmount
        }),
      });
    } catch (err) {
      throw new Error(`PROVIDER_ERROR: Clover refund fetch - ${this._safeStr(err.message, 'network')}`);
    }

    const text = await res.text();
    console.log(`${this._p('REFUND')} HTTP ${res.status}`);

    if (res.status === 401 || res.status === 403) {
      throw new Error(`PROVIDER_ERROR: Clover refund ${res.status}`);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error('PROVIDER_ERROR: Clover refund parse');
    }

    if (data.status === 'refunded' || data.refunded === true || data.type === 'REFUND') {
      return {
        success: true,
        reason: 'refunded',
        message: 'İade başarılı.',
        providerKey: this.key,
        providerName: this.name,
        merchantId: config.merchantId || null,
        raw: data,
      };
    }

    if (data.error) {
      const code = String(data.error.code || '').toLowerCase();
      const safeMessage = this._safeStr(data.error.message, null);
      if (code === 'authentication_error' || code === 'unauthorized') {
        throw new Error(`PROVIDER_ERROR: Clover refund - ${safeMessage || 'auth'}`);
      }
      return {
        success: false,
        reason: code || 'refund_failed',
        message: safeMessage,
        raw: data
      };
    }

    return {
      success: false,
      reason: 'unknown_response',
      message: 'Bilinmeyen refund yanıtı.',
      raw: data
    };
  }

  async voidTransaction(paymentId, _proxyStr = null) {
    const {
      config
    } = this;
    if (!paymentId) return {
      success: false,
      reason: 'missing_payment_id',
      message: 'Payment ID gerekli.'
    };

    const clientIp = this._forwardedFor();
    console.log(`${this._p('VOID')} paymentId=${paymentId}`);

    let res;
    try {
      res = await this._safeFetch(`${config.chargeUrl}/${paymentId}/void`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          Authorization: `Bearer ${config.privateKey}`,
          'content-type': 'application/json',
          'x-forwarded-for': clientIp,
        },
      });
    } catch (err) {
      throw new Error(`PROVIDER_ERROR: Clover void fetch - ${this._safeStr(err.message, 'network')}`);
    }

    const text = await res.text();
    console.log(`${this._p('VOID')} HTTP ${res.status}`);

    if (res.status === 401 || res.status === 403) {
      throw new Error(`PROVIDER_ERROR: Clover void ${res.status}`);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error('PROVIDER_ERROR: Clover void parse');
    }

    if (data.status === 'voided' || data.voided === true || data.status === 'succeeded') {
      return {
        success: true,
        reason: 'voided',
        transactionId: data.id || paymentId,
        providerKey: this.key,
        providerName: this.name,
        merchantId: config.merchantId || null,
        raw: data,
      };
    }

    if (data.error) {
      const code = String(data.error.code || '').toLowerCase();
      const safeMessage = this._safeStr(data.error.message, null);
      if (code === 'authentication_error' || code === 'unauthorized') {
        throw new Error(`PROVIDER_ERROR: Clover void - ${safeMessage || 'auth'}`);
      }
      return {
        success: false,
        reason: code || 'void_failed',
        message: safeMessage,
        raw: data
      };
    }

    return {
      success: false,
      reason: 'unknown_response',
      message: 'Bilinmeyen void yanıtı.',
      raw: data
    };
  }

  async void(paymentId, proxyStr) {
    return this.voidTransaction(paymentId, proxyStr);
  }

  // ============================================================
  extractChecks(raw) {
    const cloverSource = (raw && raw.source) || (raw && raw.response && raw.response.source);
    return {
      cvc: (cloverSource && cloverSource.cvc_check) || null,
      avsAddress: (cloverSource && cloverSource.address_line1_check) || null,
      avsZip: (cloverSource && cloverSource.address_zip_check) || null,
      networkStatus: (raw && raw.outcome && raw.outcome.network_status) ||
        (raw && raw.response && raw.response.outcome && raw.response.outcome.network_status) ||
        this._safeStr((raw && raw.error && (raw.error.message || raw.error.declineCode)), null),
    };
  }

  extractTransaction(raw) {
    return {
      authCode: (raw && raw.auth_code) || (raw && raw.response && raw.response.auth_code) || null,
      chargeId: (raw && raw.id) || (raw && raw.response && raw.response.id) || (raw && raw.error && raw.error.charge) || null,
    };
  }

  capabilities() {
    return {
      sale: true,
      preAuthorization: true,
      capture: true,
      refund: true,
      void: true,
      tokenizedPayment: true,
      rawCardVerification: true,
      requiresClientSideTokenization: false,
      serverSideTokenization: true,
      hostedTokenization: false,
    };
  }
}

module.exports = CloverProvider;
