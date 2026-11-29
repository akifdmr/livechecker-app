// ============================================================
// apps/api/middleware/credits.js
// ============================================================
const CreditService = require('../services/CreditService');

function creditsMiddleware(db) {
  const creditService = new CreditService(db);

  function inject(req, _res, next) {
    req.creditService = creditService;
    next();
  }

  function requireCredits(action, getQuantity = () => 1) {
    return async (req, res, next) => {
      try {
        if (req.user && req.user.isAdmin) return next();
        const qty = Math.max(1, Number(getQuantity(req)) || 1);
        await creditService.assertEnough(req.user.id, action, qty);
        next();
      } catch (e) {
        if (e.code === 'INSUFFICIENT_CREDITS') {
          return res.status(402).json({
            error: e.message,
            code: e.code,
            required: e.required,
            balance: e.balance,
            action: e.action,
            topUpUrl: '/ledger',
          });
        }
        next(e);
      }
    };
  }

  return { creditService, inject, requireCredits };
}

module.exports = creditsMiddleware;