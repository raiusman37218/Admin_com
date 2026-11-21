-- Phase 2 Migration:
-- 1. Expand customers (risk_score, is_blocked, segment_override, last_contacted_at)
-- 2. CRM tables: customer_communications, customer_segments
-- 3. COD confirmation & risk engine: cod_verifications, messaging_accounts
-- 4. Multi-return RMA & refunds ledger: expand order_returns, add order_return_items & refunds
-- 5. Unified shipping: order_fulfillment_items, shipment_events
-- 6. Strict PostgreSQL FORCE RLS + tenant_isolation_policy + updated_at triggers on all new tables

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS risk_score integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS segment_override text,
  ADD COLUMN IF NOT EXISTS last_contacted_at timestamptz;

CREATE TABLE IF NOT EXISTS customer_communications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid REFERENCES stores(id) ON DELETE SET NULL,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'note',
  direction text NOT NULL DEFAULT 'outbound',
  outcome text NOT NULL DEFAULT 'info',
  summary text NOT NULL DEFAULT '',
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_comms_customer_idx ON customer_communications (customer_id, created_at);
CREATE INDEX IF NOT EXISTS customer_comms_ws_idx ON customer_communications (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS customer_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  description text NOT NULL DEFAULT '',
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_segments_ws_slug_uniq ON customer_segments (workspace_id, slug);

CREATE TABLE IF NOT EXISTS cod_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending',
  risk_score integer NOT NULL DEFAULT 0,
  risk_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_suspected_duplicate boolean NOT NULL DEFAULT false,
  duplicate_of_order_id uuid,
  attempts_count integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  last_channel text,
  verified_by uuid REFERENCES users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cod_verifications_order_uniq ON cod_verifications (order_id);
CREATE INDEX IF NOT EXISTS cod_verifications_ws_status_idx ON cod_verifications (workspace_id, status);

ALTER TABLE order_returns
  ADD COLUMN IF NOT EXISTS store_id uuid REFERENCES stores(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rma_number text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS resolution_type text NOT NULL DEFAULT 'refund',
  ADD COLUMN IF NOT EXISTS qc_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS exchange_order_id uuid,
  ADD COLUMN IF NOT EXISTS refund_transaction_id uuid;

DROP INDEX IF EXISTS order_returns_order_uniq;
CREATE INDEX IF NOT EXISTS order_returns_order_idx ON order_returns (order_id);
CREATE INDEX IF NOT EXISTS order_returns_ws_idx ON order_returns (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS order_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  return_id uuid NOT NULL REFERENCES order_returns(id) ON DELETE CASCADE,
  order_item_id uuid,
  product_id uuid,
  variant_id uuid,
  title text NOT NULL DEFAULT 'Item',
  sku text NOT NULL DEFAULT '',
  quantity integer NOT NULL DEFAULT 1,
  unit_price_minor bigint NOT NULL DEFAULT 0,
  qc_outcome text NOT NULL DEFAULT 'pending',
  processed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_return_items_return_idx ON order_return_items (return_id);

CREATE TABLE IF NOT EXISTS refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid REFERENCES stores(id) ON DELETE SET NULL,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  return_id uuid REFERENCES order_returns(id) ON DELETE SET NULL,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  amount_minor bigint NOT NULL DEFAULT 0,
  currency_code text NOT NULL DEFAULT 'USD',
  method text NOT NULL DEFAULT 'bank_transfer',
  account_id uuid,
  finance_transaction_id uuid,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'completed',
  processed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_ws_order_idx ON refunds (workspace_id, order_id);

CREATE TABLE IF NOT EXISTS order_fulfillment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  fulfillment_id uuid NOT NULL REFERENCES order_fulfillments(id) ON DELETE CASCADE,
  order_item_id uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  quantity integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_fulfillment_items_fulfillment_idx ON order_fulfillment_items (fulfillment_id);

CREATE TABLE IF NOT EXISTS shipment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  fulfillment_id uuid REFERENCES order_fulfillments(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'booked',
  raw_status text NOT NULL DEFAULT '',
  location text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipment_events_order_idx ON shipment_events (order_id, occurred_at);

CREATE TABLE IF NOT EXISTS messaging_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  credentials_encrypted text NOT NULL DEFAULT '',
  templates jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messaging_accounts_ws_idx ON messaging_accounts (workspace_id, provider);

-- Enforce strict FORCE RLS on all new Phase 2 tables
DO $$
DECLARE
  tbl text;
  phase2_tables text[] := ARRAY[
    'customer_communications',
    'customer_segments',
    'cod_verifications',
    'order_return_items',
    'refunds',
    'order_fulfillment_items',
    'shipment_events',
    'messaging_accounts'
  ];
BEGIN
  FOREACH tbl IN ARRAY phase2_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON public.%I
       USING (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())
       WITH CHECK (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())',
      tbl
    );
  END LOOP;
END $$;

-- Attach updated_at triggers
DO $$
DECLARE
  tbl text;
  ts_tables text[] := ARRAY['customer_segments', 'cod_verifications', 'messaging_accounts'];
BEGIN
  FOREACH tbl IN ARRAY ts_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I_touch_updated_at ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER %I_touch_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION touch_updated_at()',
      tbl,
      tbl
    );
  END LOOP;
END $$;
