CREATE TABLE IF NOT EXISTS user_action_bans (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action_key VARCHAR(120) NOT NULL REFERENCES permissions(permission_key) ON DELETE CASCADE,
  reason VARCHAR(500),
  banned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, action_key)
);

CREATE INDEX IF NOT EXISTS idx_user_action_bans_action
  ON user_action_bans(action_key, user_id);

ALTER TABLE credit_ledger ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE credit_requests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
