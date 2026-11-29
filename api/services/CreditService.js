// ============================================================
// apps/api/services/CreditService.js
// ============================================================
const ACTION_COSTS = Object.freeze({
  live_check_zero: 1,
  live_check_fallback: 3,
  preauth: 5,
  sale: 5,
  capture: 2,
  refund: 2,
  void: 1,
  resin_check: 4,
});

class CreditService {
  constructor(db) {
    this.db = db;
  }

  async getBalance(userId) {
    const r = await this.db.pool.query(
      `SELECT COALESCE(SUM(amount), 0)::numeric AS balance
         FROM credit_ledger
        WHERE user_id = $1`,
      [userId]
    );
    return Number(r.rows[0]?.balance || 0);
  }

  async assertEnough(userId, action, quantity = 1) {
    const unit = ACTION_COSTS[action];
    if (!unit) throw new Error(`Bilinmeyen action: ${action}`);
    const required = unit * quantity;
    const balance = await this.getBalance(userId);
    if (balance < required) {
      const err = new Error(
        `Yetersiz kredi: bu işlem için ${required} kredi gerekli, bakiyeniz ${balance}.`
      );
      err.status = 402;
      err.code = 'INSUFFICIENT_CREDITS';
      err.required = required;
      err.balance = balance;
      err.action = action;
      throw err;
    }
    return { required, balance, unit };
  }

  async consume(userId, action, opts = {}) {
    const { quantity = 1, referenceType, referenceId, note } = opts;
    const unit = ACTION_COSTS[action];
    if (!unit) throw new Error(`Bilinmeyen action: ${action}`);
    const amount = -(unit * quantity);

    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');

      const bal = await client.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS balance
           FROM credit_ledger
          WHERE user_id = $1
          FOR UPDATE`,
        [userId]
      );
      const current = Number(bal.rows[0]?.balance || 0);
      if (current + amount < 0) {
        const err = new Error(
          `Yetersiz kredi: ${action} için ${Math.abs(amount)} kredi gerekli, bakiyeniz ${current}.`
        );
        err.status = 402;
        err.code = 'INSUFFICIENT_CREDITS';
        err.required = Math.abs(amount);
        err.balance = current;
        throw err;
      }

      const ins = await client.query(
        `INSERT INTO credit_ledger
           (user_id, amount, entry_type, reference_type, reference_id, note)
         VALUES ($1, $2, 'action_consumption', $3, $4, $5)
         RETURNING id`,
        [userId, amount, referenceType || action, referenceId || null, note || action]
      );

      const newBalance = current + amount;

      await client.query(
        `UPDATE users SET credit_balance = $2 WHERE id = $1`,
        [userId, newBalance]
      ).catch(() => {});

      await client.query(
        `UPDATE credit_ledger SET balance_after = $2 WHERE id = $1`,
        [ins.rows[0].id, newBalance]
      ).catch(() => {});

      await client.query('COMMIT');
      return {
        ledgerId: ins.rows[0].id,
        balanceAfter: newBalance,
        consumed: Math.abs(amount),
        action,
      };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async refund(userId, action, opts = {}) {
    const { quantity = 1, referenceType, referenceId, reason } = opts;
    const unit = ACTION_COSTS[action];
    if (!unit) throw new Error(`Bilinmeyen action: ${action}`);
    const amount = unit * quantity;

    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      const ins = await client.query(
        `INSERT INTO credit_ledger
           (user_id, amount, entry_type, reference_type, reference_id, note)
         VALUES ($1, $2, 'action_refund', $3, $4, $5)
         RETURNING id`,
        [userId, amount, referenceType || action, referenceId || null, reason || `${action} iadesi`]
      );
      const cur = await client.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS balance
           FROM credit_ledger WHERE user_id = $1`,
        [userId]
      );
      const newBalance = Number(cur.rows[0]?.balance || 0);

      await client.query(
        `UPDATE credit_ledger SET balance_after = $2 WHERE id = $1`,
        [ins.rows[0].id, newBalance]
      ).catch(() => {});
      await client.query(
        `UPDATE users SET credit_balance = $2 WHERE id = $1`,
        [userId, newBalance]
      ).catch(() => {});

      await client.query('COMMIT');
      return { ledgerId: ins.rows[0].id, refunded: amount, balanceAfter: newBalance };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async creditPayment(userId, amount, referenceType, referenceId, note) {
    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      const ins = await client.query(
        `INSERT INTO credit_ledger
           (user_id, amount, entry_type, reference_type, reference_id, note)
         VALUES ($1, $2, 'credit_payment', $3, $4, $5)
         RETURNING id`,
        [userId, amount, referenceType, referenceId, note || 'Kredi yüklemesi']
      );
      const cur = await client.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS balance
           FROM credit_ledger WHERE user_id = $1`,
        [userId]
      );
      const newBalance = Number(cur.rows[0]?.balance || 0);
      await client.query(
        `UPDATE credit_ledger SET balance_after = $2 WHERE id = $1`,
        [ins.rows[0].id, newBalance]
      ).catch(() => {});
      await client.query(
        `UPDATE users SET credit_balance = $2 WHERE id = $1`,
        [userId, newBalance]
      ).catch(() => {});
      await client.query('COMMIT');
      return { ledgerId: ins.rows[0].id, balanceAfter: newBalance };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  getCosts() {
    return { ...ACTION_COSTS };
  }
}

module.exports = CreditService;
module.exports.ACTION_COSTS = ACTION_COSTS;