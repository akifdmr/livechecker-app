const express = require('express');
const { QistPaymentService, verifyWebhookSignature } = require('../services/QistPaymentService');
const db = require('../db');

const router = express.Router();
const payments = new QistPaymentService(db.pool);

router.post('/webhooks/qist', async (req, res) => {
  const secret = process.env.QIST_WEBHOOK_SECRET;
  const signature = req.get('x-peptidepay-signature') || req.get('x-webhook-signature');
  const rawBody = req.rawBody;
  if (!secret || !verifyWebhookSignature(rawBody, signature, secret)) {
    return res.status(401).json({ error: 'Webhook imzası geçersiz' });
  }

  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); }
  catch { return res.status(400).json({ error: 'Webhook JSON biçimi geçersiz' }); }
  if (event.event !== 'order.paid') return res.status(200).json({ received: true, ignored: true });
  if (typeof event.session_id !== 'string') return res.status(400).json({ error: 'Webhook oturum numarası eksik' });

  try {
    if (process.env.QIST_WEBHOOK_TEST_MODE === 'true' && String(process.env.QIST_API_KEY || '').startsWith('sk_test_')) {
      const creditRequestId = await payments.validateWebhookReference(event.session_id, event);
      return res.status(200).json({ received: true, testMode: true, credited: false, creditRequestId });
    }
    // Qist specifically requires fetching the session before trusting a paid event.
    const verified = await payments.verifySession(event.session_id);
    const result = await payments.applyPaidSession(event.session_id, verified, event);
    return res.status(200).json({ received: true, creditRequestId: result.creditRequestId });
  } catch (error) {
    console.warn('[QIST_WEBHOOK] Payment verification/credit failed:', error.statusCode || 'processing_error');
    return res.status(error.statusCode === 400 ? 400 : 503).json({ error: 'Ödeme doğrulanamadı; Qist bildirimi yeniden deneyebilir' });
  }
});

module.exports = router;
