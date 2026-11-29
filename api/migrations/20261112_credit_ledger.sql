-- ============================================================
-- Credit ledger + users.credit_balance
-- ============================================================
CREATE TABLE IF NOT EXISTS credit_ledger (
  id             BIGSERIAL PRIMARY KEY,
  user_id        INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount         NUMERIC(14, 2) NOT NULL,
  balance_after  NUMERIC(14, 2),
  entry_type     TEXT NOT NULL,
  reference_type TEXT,
  reference_id   TEXT,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_user
  ON credit_ledger(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_ref
  ON credit_ledger(reference_type, reference_id);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS credit_balance NUMERIC(14, 2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS credit_requests (
  id               BIGSERIAL PRIMARY KEY,
  user_id          INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_amount NUMERIC(14, 2) NOT NULL CHECK (requested_amount > 0),
  currency         TEXT NOT NULL DEFAULT 'USD',
  message          TEXT,
  status           TEXT NOT NULL DEFAULT 'pending',
  payment_status   TEXT,
  checkout_url     TEXT,
  qist_session_id  TEXT,
  approved_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_requests_user
  ON credit_requests(user_id, created_at DESC);