ALTER TABLE payment_provider_catalog
  ADD COLUMN IF NOT EXISTS operation_priorities JSONB NOT NULL DEFAULT '{}'::jsonb;
