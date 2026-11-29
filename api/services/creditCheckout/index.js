// apps/api/services/creditCheckout/index.js
const Stripe = require('stripe');

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 20000 })
  : null;

const MIN = 5;
const MAX = 1000;

async function createStripeSession({ userId, amount, currency }) {
  if (!stripe) {
    throw Object.assign(new Error('Ödeme sağlayıcı yapılandırılmamış'), { status: 503 });
  }
  const value = Number(amount);
  if (!Number.isFinite(value) || value < MIN || value > MAX) {
    throw Object.assign(new Error(`Tutar $${MIN}-$${MAX} arasında olmalı`), { status: 400 });
  }
  const idempotencyKey = `credit-${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const appUrl = process.env.APP_URL || 'http://localhost:5173';

  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: (currency || 'usd').toLowerCase(),
          product_data: { name: `LiveChecker Kredi — $${value.toFixed(2)}` },
          unit_amount: Math.round(value * 100),
        },
        quantity: 1,
      }],
      success_url: `${appUrl}/buy-credits?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/buy-credits?canceled=1`,
      client_reference_id: String(userId),
      metadata: {
        user_id: String(userId),
        credits_to_add: String(value),
        idempotency_key: idempotencyKey,
      },
    },
    { idempotencyKey }
  );

  return { id: session.id, url: session.url };
}

async function getStripeStatus({ sessionId, userId }) {
  if (!stripe) {
    throw Object.assign(new Error('Ödeme sağlayıcı yapılandırılmamış'), { status: 503 });
  }
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (String(session.client_reference_id) !== String(userId)) {
    throw Object.assign(new Error('Oturum bulunamadı'), { status: 404 });
  }
  return {
    status: session.status,
    paymentStatus: session.payment_status,
    amount: (session.amount_total || 0) / 100,
    creditsToAdd: Number(session.metadata?.credits_to_add || 0),
    idempotencyKey: session.metadata?.idempotency_key,
  };
}

const providers = {
  stripe: { createSession: createStripeSession, getStatus: getStripeStatus },
};

const active = () => providers[process.env.CREDIT_CHECKOUT_PROVIDER || 'stripe'] || providers.stripe;

module.exports = {
  createSession: (args) => active().createSession(args),
  getStatus: (args) => active().getStatus(args),
};