-- =============================================================================
-- CommerceOS Phase 11 — Multi-Courier Smart Routing Rules & Dispatch Manifests
-- Migration: 0011_phase11_smart_routing_dispatch.sql
-- =============================================================================

CREATE TABLE IF NOT EXISTS courier_routing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  priority integer NOT NULL DEFAULT 10,
  is_active boolean NOT NULL DEFAULT true,
  target_courier_account_id uuid NOT NULL REFERENCES courier_accounts(id) ON DELETE CASCADE,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  matched_count integer NOT NULL DEFAULT 0 CHECK (matched_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS courier_routing_rules_ws_prio_idx
  ON courier_routing_rules (workspace_id, is_active, priority);

CREATE TABLE IF NOT EXISTS dispatch_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid REFERENCES stores(id) ON DELETE SET NULL,
  manifest_number text NOT NULL,
  courier_account_id uuid REFERENCES courier_accounts(id) ON DELETE SET NULL,
  courier_name text NOT NULL DEFAULT 'Courier',
  provider text NOT NULL DEFAULT 'manual',
  order_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  tracking_numbers jsonb NOT NULL DEFAULT '[]'::jsonb,
  parcels_count integer NOT NULL DEFAULT 0 CHECK (parcels_count >= 0),
  total_cod_minor bigint NOT NULL DEFAULT 0 CHECK (total_cod_minor >= 0),
  currency_code text NOT NULL DEFAULT 'USD',
  rider_name text NOT NULL DEFAULT '',
  rider_phone text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  handed_over_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS dispatch_manifests_number_uniq
  ON dispatch_manifests (manifest_number);

CREATE INDEX IF NOT EXISTS dispatch_manifests_ws_created_idx
  ON dispatch_manifests (workspace_id, created_at DESC);

-- Enforce strict multi-tenant RLS
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['courier_routing_rules', 'dispatch_manifests']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I USING (app_is_platform_bypass() OR workspace_id = app_current_workspace_id()) WITH CHECK (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())',
      tbl, tbl
    );
  END LOOP;
END $$;
