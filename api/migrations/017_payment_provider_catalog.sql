CREATE TABLE IF NOT EXISTS payment_provider_catalog (
  provider_key VARCHAR(64) PRIMARY KEY,
  provider_type VARCHAR(40) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  currency VARCHAR(3) NOT NULL DEFAULT 'USD',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  priority INTEGER NOT NULL DEFAULT 100,
  operations JSONB NOT NULL DEFAULT '["sale"]'::jsonb,
  managed BOOLEAN NOT NULL DEFAULT FALSE,
  config_public JSONB NOT NULL DEFAULT '{}'::jsonb,
  encrypted_config JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_provider_catalog_priority
  ON payment_provider_catalog(enabled, priority, provider_key);
