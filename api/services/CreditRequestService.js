// ============================================================
// apps/api/services/CreditRequestService.js
// ============================================================
const CreditService = require('./CreditService');

class CreditRequestService {
  constructor(db) {
    this.db = db;
    this.credits = new CreditService(db);
  }

  async createRequest(userId, { amount, message }) {
    const numeric = Number(amount);
    if (!numeric || numeric <= 0) throw new Error('Geçersiz tutar');
    const r = await this.db.pool.query(
      `INSERT INTO credit_requests (user_id, requested_amount, message, status)
       VALUES ($1, $2, $3, 'pending')
       RETURNING id, user_id, requested_amount, currency, status, created_at`,
      [userId, numeric, message || null]
    );
    return r.rows[0];
  }

  async listMine(userId) {
    const r = await this.db.pool.query(
      `SELECT id, requested_amount, currency, message, status, payment_status,
              checkout_url, created_at, approved_at
         FROM credit_requests
        WHERE user_id = $1
        ORDER BY created_at DESC`,
      [userId]
    );
    return r.rows;
  }

  async attachCheckout(requestId, checkoutUrl, qistSessionId) {
    await this.db.pool.query(
      `UPDATE credit_requests
          SET checkout_url = $2, qist_session_id = $3, payment_status = 'pending', updated_at = NOW()
        WHERE id = $1`,
      [requestId, checkoutUrl, qistSessionId || null]
    );
  }

  async markPaid(requestId) {
    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query(
        `SELECT id, user_id, requested_amount, status
           FROM credit_requests
          WHERE id = $1 FOR UPDATE`,
        [requestId]
      );
      const req = r.rows[0];
      if (!req) { await client.query('ROLLBACK'); return { ok: false, reason: 'not_found' }; }
      if (req.status !== 'pending') {
        await client.query('ROLLBACK');
        return { ok: false, reason: `status=${req.status}` };
      }

      await client.query(
        `UPDATE credit_requests
            SET status = 'approved', payment_status = 'paid',
                approved_at = NOW(), updated_at = NOW()
          WHERE id = $1`,
        [requestId]
      );

      await client.query(
        `INSERT INTO credit_ledger
           (user_id, amount, entry_type, reference_type, reference_id, note)
         VALUES ($1, $2, 'credit_payment', 'credit_request', $3, $4)`,
        [req.user_id, req.requested_amount, String(req.id), 'Qist kart ödemesi']
      );

      const cur = await client.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS balance
           FROM credit_ledger WHERE user_id = $1`,
        [req.user_id]
      );
      const newBalance = Number(cur.rows[0]?.balance || 0);
      await client.query(
        `UPDATE users SET credit_balance = $2 WHERE id = $1`,
        [req.user_id, newBalance]
      ).catch(() => {});

      await client.query('COMMIT');
      return { ok: true, userId: req.user_id, amount: Number(req.requested_amount), balanceAfter: newBalance };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async markPaymentStatus(requestId, paymentStatus) {
    await this.db.pool.query(
      `UPDATE credit_requests
          SET payment_status = $2, updated_at = NOW()
        WHERE id = $1`,
      [requestId, paymentStatus]
    );
  }
}

module.exports = CreditRequestService;