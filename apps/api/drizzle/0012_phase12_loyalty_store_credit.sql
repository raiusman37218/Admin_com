-- Phase 12: Self-Service RMA Policy, Store Credit Wallet & Loyalty Points Engine

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS store_credit_balance_minor BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loyalty_points_balance INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS loyalty_programs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  points_per_unit INTEGER NOT NULL DEFAULT 1,
  spend_unit_minor BIGINT NOT NULL DEFAULT 10000,
  point_value_minor BIGINT NOT NULL DEFAULT 100,
  min_redeem_points INTEGER NOT NULL DEFAULT 50,
  return_window_days INTEGER NOT NULL DEFAULT 14,
  allow_self_service_returns BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_programs_ws_uniq
  ON loyalty_programs (workspace_id);

CREATE TABLE IF NOT EXISTS store_credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  return_id UUID REFERENCES order_returns(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'credit_issued',
  amount_minor BIGINT NOT NULL DEFAULT 0,
  points_delta INTEGER NOT NULL DEFAULT 0,
  balance_after_minor BIGINT NOT NULL DEFAULT 0,
  points_after INTEGER NOT NULL DEFAULT 0,
  currency_code TEXT NOT NULL DEFAULT 'USD',
  reason TEXT NOT NULL DEFAULT '',
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS store_credit_tx_ws_created_idx
  ON store_credit_transactions (workspace_id, created_at);

CREATE INDEX IF NOT EXISTS store_credit_tx_customer_idx
  ON store_credit_transactions (customer_id, created_at);

-- Enforce strict multi-tenant Row-Level Security (RLS)
ALTER TABLE loyalty_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_programs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_loyalty_programs ON loyalty_programs;
CREATE POLICY tenant_isolation_loyalty_programs ON loyalty_programs
  USING (
    current_setting('app.platform_scope', true) = 'true'
    OR workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform_scope', true) = 'true'
    OR workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  );

ALTER TABLE store_credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_credit_transactions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_store_credit_tx ON store_credit_transactions;
CREATE POLICY tenant_isolation_store_credit_tx ON store_credit_transactions
  USING (
    current_setting('app.platform_scope', true) = 'true'
    OR workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.platform_scope', true) = 'true'
    OR workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
  );
