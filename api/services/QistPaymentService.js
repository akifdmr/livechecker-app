const crypto = require('node:crypto');
const db = require('../db');
const { CreditsSettingsService } = require('./CreditsSettingsService');

const API_BASE = 'https://pay.qistdigital.com/api/v1';

function providerError(message, statusCode = 502) {
  return Object.assign(new Error(message), { statusCode });
}

function parseSignature(header) {
  const values = Object.fromEntries(String(header || '').split(',').map((part) => {
    const index = part.indexOf('=');
    return index < 0 ? ['', ''] : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
  }).filter(([key, value]) => key && value));
  return { timestamp: values.t, signature: values.v1 };
}

function verifyWebhookSignature(rawBody, header, secret, nowSeconds = Date.now() / 1000) {
  if (!Buffer.isBuffer(rawBody) || !secret) return false;
  const { timestamp, signature } = parseSignature(header);
  if (!timestamp || !/^\d{10}$/.test(timestamp) || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

async function qistFetch(path, { apiKey, method = 'GET', body, idempotencyKey } = {}) {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw providerError('Qist ödeme servisine ulaşılamadı', 503);
  }
  let data;
  try { data = await response.json(); }
  catch { throw providerError('Qist geçerli bir yanıt vermedi'); }
  if (!response.ok) {
    const statusCode = response.status === 401 ? 503 : response.status === 429 ? 503 : 502;
    throw providerError('Qist ödeme isteğini tamamlayamadı', statusCode);
  }
  return data;
}

class QistPaymentService {
  constructor(pool = db.pool, credits = new CreditsSettingsService(pool)) {
    this.pool = pool;
    this.credits = credits;
  }

  currency() {
    return 'USD';
  }

  async createCheckoutForRequest(request) {
    const existing = await this.pool.query(
      `SELECT provider_session_id, checkout_url, amount_cents, currency, status, attempt
         FROM credit_payment_sessions WHERE credit_request_id = $1 ORDER BY attempt DESC LIMIT 1`,
      [request.id]
    );
    if (existing.rowCount && !['expired', 'failed'].includes(existing.rows[0].status)) return existing.rows[0];

    const apiKey = process.env.QIST_API_KEY;
    if (!apiKey) throw providerError('QIST_API_KEY yapılandırılmalı', 503);
    if (!process.env.QIST_WEBHOOK_SECRET) throw providerError('QIST_WEBHOOK_SECRET yapılandırılmalı', 503);
    const amountCents = Math.round(Number(request.requested_amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents < 100 || amountCents > 10000000) {
      throw providerError('Talep tutarı Qist sınırları dışında (1–100,000)', 400);
    }
    const currency = this.currency();
    const attempt = existing.rowCount ? Number(existing.rows[0].attempt) + 1 : 1;
    const payload = {
      amount_cents: amountCents,
      currency,
      product_name: `Hesap bakiyesi #${request.id}`,
      metadata: { order_id: `cr_${request.id}` },
    };
    for (const [envKey, payloadKey] of [
      ['QIST_WEBHOOK_URL', 'webhook_url'],
      ['QIST_SUCCESS_URL', 'success_url'],
      ['QIST_CANCEL_URL', 'cancel_url'],
    ]) {
      const value = process.env[envKey];
      if (!value) continue;
      let url;
      try { url = new URL(value); } catch { throw providerError(`${envKey} geçerli bir URL olmalı`, 503); }
      if (url.protocol !== 'https:') throw providerError(`${envKey} HTTPS olmalı`, 503);
      payload[payloadKey] = url.toString();
    }

    const data = await qistFetch('/checkout/init', {
      apiKey,
      method: 'POST',
      body: payload,
      idempotencyKey: `credit-request-${request.id}-${attempt}`,
    });
    const sessionId = String(data.id || '');
    let checkoutUrl;
    try {
      const url = new URL(data.url);
      if (url.protocol !== 'https:' || url.hostname !== 'pay.qistdigital.com' || !url.pathname.startsWith('/session/')) {
        throw new Error('invalid url');
      }
      checkoutUrl = url.toString();
    } catch {
      throw providerError('Qist güvenli ödeme bağlantısı döndürmedi');
    }
    if (!/^cs_[A-Za-z0-9_-]{4,250}$/.test(sessionId)) throw providerError('Qist geçerli bir oturum kimliği döndürmedi');

    await this.pool.query(
      `INSERT INTO credit_payment_sessions
         (credit_request_id, attempt, user_id, provider_session_id, checkout_url, amount_cents, currency)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (credit_request_id, attempt) DO NOTHING`,
      [request.id, attempt, request.user_id, sessionId, checkoutUrl, amountCents, currency]
    );
    const saved = await this.pool.query(
      `SELECT provider_session_id, checkout_url, amount_cents, currency, status, attempt
         FROM credit_payment_sessions WHERE credit_request_id = $1 AND attempt=$2`,
      [request.id, attempt]
    );
    return saved.rows[0];
  }

  async verifySession(sessionId) {
    if (!/^cs_[A-Za-z0-9_-]{4,250}$/.test(String(sessionId || ''))) throw providerError('Qist oturum kimliği geçersiz', 400);
    const apiKey = process.env.QIST_API_KEY;
    if (!apiKey) throw providerError('QIST_API_KEY yapılandırılmalı', 503);
    return qistFetch(`/sessions/${encodeURIComponent(sessionId)}`, { apiKey });
  }

  async validateWebhookReference(sessionId, event) {
    const result = await this.pool.query(
      `SELECT credit_request_id, amount_cents, currency
         FROM credit_payment_sessions WHERE provider_session_id=$1`,
      [sessionId]
    );
    const payment = result.rows[0];
    if (!payment) throw providerError('Qist test oturumu yerel talep ile eşleşmedi', 409);
    if (String(event.order_id || '') !== `cr_${payment.credit_request_id}` ||
        Number(event.amount) !== Number(payment.amount_cents) ||
        String(event.currency || '').toUpperCase() !== payment.currency) {
      throw providerError('Qist test webhook bilgileri yerel taleple eşleşmedi', 409);
    }
    return Number(payment.credit_request_id);
  }

  async applyPaidSession(sessionId, verified, event = {}) {
    const result = await this.pool.query(
      `SELECT cps.id, cps.credit_request_id, cps.user_id, cps.provider_session_id,
              cps.amount_cents, cps.currency, cr.status AS request_status
       FROM credit_payment_sessions cps
         JOIN credit_requests cr ON cr.id = cps.credit_request_id
        WHERE cps.provider_session_id = $1`,
      [sessionId]
    );
    const payment = result.rows[0];
    if (!payment) throw providerError('Qist oturumu uygulamadaki talep ile eşleşmedi', 409);
    const expectedOrderId = `cr_${payment.credit_request_id}`;
    const verifiedAmount = Number(verified.amount_cents ?? verified.amount);
    if (verified.id && String(verified.id) !== String(payment.provider_session_id)) throw providerError('Qist oturum kimliği eşleşmedi', 409);
    if (verified.status !== 'paid' || verifiedAmount !== Number(payment.amount_cents) || String(verified.currency || '').toUpperCase() !== payment.currency) {
      throw providerError('Qist ödeme durumu veya tutarı doğrulanamadı', 409);
    }
    if (event.order_id && String(event.order_id) !== expectedOrderId) throw providerError('Webhook sipariş referansı eşleşmedi', 409);
    if (event.amount != null && Number(event.amount) !== Number(payment.amount_cents)) throw providerError('Webhook tutarı eşleşmedi', 409);
    if (event.currency && String(event.currency).toUpperCase() !== payment.currency) throw providerError('Webhook para birimi eşleşmedi', 409);

    const creditedAmount = Number(payment.amount_cents) / 100;
    await this.credits.grant({
      userId: payment.user_id,
      amount: creditedAmount,
      entryType: 'credit_payment',
      referenceType: 'credit_request',
      referenceId: String(payment.credit_request_id),
      idempotencyKey: `qist-session-${sessionId}`,
      note: `Qist ödemesi: $${creditedAmount.toFixed(2)} karşılığı kredi`,
    });
    await this.pool.query(
      `UPDATE credit_payment_sessions SET status='paid', transaction_id=$2,
              paid_at=COALESCE(paid_at, NOW()), updated_at=NOW()
        WHERE id=$1`,
      [payment.id, event.txid ? String(event.txid).slice(0, 255) : null]
    );
    await this.pool.query(
      `UPDATE credit_requests SET status='approved', approved_amount=$2,
              resolved_at=COALESCE(resolved_at, NOW()), admin_note='Qist ödeme doğrulandı'
        WHERE id=$1`,
      [payment.credit_request_id, Number(payment.amount_cents) / 100]
    );
    return { creditRequestId: Number(payment.credit_request_id) };
  }

  async syncRequestPayment(requestId, userId) {
    const result = await this.pool.query(
      `SELECT cps.provider_session_id, cps.status, cps.amount_cents, cps.currency
         FROM credit_payment_sessions cps
         JOIN credit_requests cr ON cr.id=cps.credit_request_id
        WHERE cr.id=$1 AND cr.user_id=$2 ORDER BY cps.attempt DESC LIMIT 1`,
      [requestId, userId]
    );
    if (!result.rowCount) return null;
    const payment = result.rows[0];
    if (!['pending', 'paid'].includes(payment.status)) return payment;
    const verified = await this.verifySession(payment.provider_session_id);
    if (verified.status === 'paid') {
      await this.applyPaidSession(payment.provider_session_id, verified);
    } else if (['expired', 'failed'].includes(verified.status)) {
      await this.pool.query(
        `UPDATE credit_payment_sessions SET status=$2, updated_at=NOW()
          WHERE provider_session_id=$1 AND status='pending'`,
        [payment.provider_session_id, verified.status]
      );
    }
    return { ...payment, status: verified.status };
  }
}

module.exports = { QistPaymentService, verifyWebhookSignature, qistFetch };
