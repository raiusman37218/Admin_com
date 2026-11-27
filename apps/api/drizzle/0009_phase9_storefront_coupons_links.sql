-- =============================================================================
-- CommerceOS Phase 9 — Hosted Brand Storefront, Discount Coupons,
--                      Shareable Checkout Links & Public Order Tracking
-- Migration: 0009_phase9_storefront_coupons_links.sql
-- =============================================================================

-- 1. Store-scoped discount coupons
CREATE TABLE IF NOT EXISTS discount_coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  title text NOT NULL DEFAULT '',
  discount_type text NOT NULL DEFAULT 'percentage',
  discount_value bigint NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_order_minor bigint NOT NULL DEFAULT 0 CHECK (min_order_minor >= 0),
  max_discount_minor bigint CHECK (max_discount_minor IS NULL OR max_discount_minor >= 0),
  usage_limit integer CHECK (usage_limit IS NULL OR usage_limit >= 1),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  is_active boolean NOT NULL DEFAULT true,
  starts_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS discount_coupons_store_code_uniq
  ON discount_coupons (store_id, code);

CREATE INDEX IF NOT EXISTS discount_coupons_ws_store_idx
  ON discount_coupons (workspace_id, store_id, is_active);

-- 2. Shareable 1-click checkout / payment links
CREATE TABLE IF NOT EXISTS checkout_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  token text NOT NULL,
  title text NOT NULL DEFAULT 'Express Order Link',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  coupon_code text,
  shipping_minor bigint NOT NULL DEFAULT 0 CHECK (shipping_minor >= 0),
  currency_code text NOT NULL DEFAULT 'USD',
  payment_methods jsonb NOT NULL DEFAULT '["cod","bank_transfer","card"]'::jsonb,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  customer_email text NOT NULL DEFAULT '',
  customer_city text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  expires_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS checkout_links_token_uniq
  ON checkout_links (token);

CREATE INDEX IF NOT EXISTS checkout_links_ws_store_idx
  ON checkout_links (workspace_id, store_id, created_at DESC);

-- 3. Strict Multi-Tenant Row-Level Security (FORCE RLS)
ALTER TABLE discount_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE discount_coupons FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_discount_coupons ON discount_coupons;
CREATE POLICY tenant_isolation_discount_coupons
  ON discount_coupons
  USING (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())
  WITH CHECK (app_is_platform_bypass() OR workspace_id = app_current_workspace_id());

ALTER TABLE checkout_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_links FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_checkout_links ON checkout_links;
CREATE POLICY tenant_isolation_checkout_links
  ON checkout_links
  USING (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())
  WITH CHECK (app_is_platform_bypass() OR workspace_id = app_current_workspace_id());
