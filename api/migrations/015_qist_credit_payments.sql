CREATE TABLE IF NOT EXISTS credit_payment_sessions (
  id BIGSERIAL PRIMARY KEY,
  credit_request_id BIGINT NOT NULL REFERENCES credit_requests(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL CHECK (attempt > 0),
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_session_id VARCHAR(255) NOT NULL UNIQUE,
  checkout_url TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency VARCHAR(3) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'expired', 'failed')),
  transaction_id VARCHAR(255),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (credit_request_id, attempt)
);

CREATE INDEX IF NOT EXISTS idx_credit_payment_sessions_user_date
  ON credit_payment_sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_payment_sessions_request_attempt
  ON credit_payment_sessions(credit_request_id, attempt DESC);
