// ============================================================
// apps/api/routes/credits.js
// ============================================================
const express = require('express');
const creditsMiddleware = require('../middleware/credits');

module.exports = function(db) {
  const router = express.Router();
  const { creditService } = creditsMiddleware(db);

  router.get('/balance', async (req, res, next) => {
    try {
      const balance = await creditService.getBalance(req.user.id);
      res.json({
        balance,
        costs: creditService.getCosts(),
        isAdmin: !!req.user.isAdmin,
      });
    } catch (e) { next(e); }
  });

  router.get('/costs', (_req, res) => {
    res.json({ costs: creditService.getCosts() });
  });

  router.get('/ledger', async (req, res, next) => {
    try {
      const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
      const r = await db.pool.query(
        `SELECT id, amount, balance_after, entry_type, reference_type, reference_id, note, created_at
           FROM credit_ledger
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT $2`,
        [req.user.id, limit]
      );
      res.json({ entries: r.rows });
    } catch (e) { next(e); }
  });

  return router;
};