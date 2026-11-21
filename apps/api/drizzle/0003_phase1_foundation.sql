-- Phase 1 Foundation Migration:
-- 1. Multi-industry product catalog columns (product_type, brand, SEO, weight, dimensions, options_schema, bundle_items)
-- 2. Team invitations (`workspace_invitations`)
-- 3. Saved filter presets (`saved_views`)
-- 4. Multi-warehouse stock transfers (`stock_transfers`, `stock_transfer_items`)
-- 5. Incoming purchase orders (`purchase_orders`, `purchase_order_items`)
-- 6. Strict PostgreSQL FORCE RLS + tenant_isolation_policy + updated_at triggers on all new tables

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS product_type text NOT NULL DEFAULT 'variable',
  ADD COLUMN IF NOT EXISTS brand text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS seo_title text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS seo_description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS weight_grams integer,
  ADD COLUMN IF NOT EXISTS dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS options_schema jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS bundle_items jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE product_variants
  ADD COLUMN IF NOT EXISTS weight_grams integer;

CREATE TABLE IF NOT EXISTS workspace_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email text NOT NULL,
  name text NOT NULL DEFAULT '',
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  store_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_invitations_token_uniq ON workspace_invitations (token_hash);
CREATE INDEX IF NOT EXISTS workspace_invitations_ws_status_idx ON workspace_invitations (workspace_id, status);

CREATE TABLE IF NOT EXISTS saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  module text NOT NULL,
  name text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saved_views_ws_module_idx ON saved_views (workspace_id, module);

CREATE TABLE IF NOT EXISTS stock_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  transfer_number text NOT NULL,
  from_location_id uuid NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  to_location_id uuid NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'in_transit',
  notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  received_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS stock_transfers_ws_number_uniq ON stock_transfers (workspace_id, transfer_number);
CREATE INDEX IF NOT EXISTS stock_transfers_ws_status_idx ON stock_transfers (workspace_id, status);

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  transfer_id uuid NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity integer NOT NULL DEFAULT 1,
  received_quantity integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_transfer_items_transfer_idx ON stock_transfer_items (transfer_id);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  po_number text NOT NULL,
  vendor_id uuid REFERENCES vendors(id) ON DELETE SET NULL,
  location_id uuid NOT NULL REFERENCES inventory_locations(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'ordered',
  currency_code text NOT NULL DEFAULT 'USD',
  total_cost_minor bigint NOT NULL DEFAULT 0,
  expected_at timestamptz,
  received_at timestamptz,
  notes text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_ws_number_uniq ON purchase_orders (workspace_id, po_number);
CREATE INDEX IF NOT EXISTS purchase_orders_ws_status_idx ON purchase_orders (workspace_id, status);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity_ordered integer NOT NULL DEFAULT 1,
  quantity_received integer NOT NULL DEFAULT 0,
  unit_cost_minor bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS purchase_order_items_po_idx ON purchase_order_items (purchase_order_id);

-- Apply strict RLS across all new Phase 1 workspace-scoped tables
DO $$
DECLARE
  tbl text;
  new_tables text[] := ARRAY[
    'workspace_invitations',
    'saved_views',
    'stock_transfers',
    'stock_transfer_items',
    'purchase_orders',
    'purchase_order_items'
  ];
BEGIN
  FOREACH tbl IN ARRAY new_tables LOOP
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

-- Attach updated_at triggers where applicable
DO $$
DECLARE
  tbl text;
  ts_tables text[] := ARRAY['saved_views', 'stock_transfers', 'purchase_orders'];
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
