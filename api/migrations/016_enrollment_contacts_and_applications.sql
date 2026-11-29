-- Enrollment contact details and linked bank accounts/card applications.
-- Payment method records remain provider-token-only; no card application fields
-- for PAN, CVV, SSN, or online banking credentials are stored here.
ALTER TABLE card_enrollments
  ADD COLUMN IF NOT EXISTS contact_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS mailing_address VARCHAR(500),
  ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS contact_email VARCHAR(254);

-- Some legacy installations created this table outside the numbered migration
-- chain. Keep a compatible base schema for fresh databases.
CREATE TABLE IF NOT EXISTS bank_accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_name VARCHAR(160) NOT NULL,
  account_number TEXT NOT NULL,
  routing_number VARCHAR(32) NOT NULL,
  account_type VARCHAR(30) NOT NULL DEFAULT 'checking',
  bank_name VARCHAR(160), bank_city VARCHAR(100), bank_state VARCHAR(100),
  address_line1 VARCHAR(200), address_line2 VARCHAR(200), city VARCHAR(100),
  state VARCHAR(100), zip VARCHAR(20), country VARCHAR(2) DEFAULT 'US',
  phone VARCHAR(40), email VARCHAR(254), ein_number VARCHAR(80),
  balance NUMERIC(14,2) NOT NULL DEFAULT 0, notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS enrollment_bank_accounts (
  id BIGSERIAL PRIMARY KEY,
  enrollment_id BIGINT NOT NULL REFERENCES card_enrollments(id) ON DELETE CASCADE,
  bank_account_id BIGINT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (enrollment_id, bank_account_id)
);
CREATE INDEX IF NOT EXISTS idx_enrollment_bank_accounts_owner
  ON enrollment_bank_accounts(user_id, enrollment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS credit_card_applications (
  id BIGSERIAL PRIMARY KEY,
  enrollment_id BIGINT NOT NULL REFERENCES card_enrollments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issuer_name VARCHAR(120) NOT NULL,
  product_name VARCHAR(120),
  application_reference VARCHAR(120),
  status VARCHAR(30) NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('draft', 'submitted', 'under_review', 'approved', 'declined', 'withdrawn')),
  submitted_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  notes VARCHAR(1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_credit_card_applications_owner
  ON credit_card_applications(user_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_credit_card_applications_enrollment
  ON credit_card_applications(enrollment_id, updated_at DESC, id DESC);
