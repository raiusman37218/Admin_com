-- =============================================================================
-- CommerceOS Multi-Tenant Row-Level Security (RLS), Triggers, Indexes & Views
-- Standard PostgreSQL 17 — ZERO Supabase dependencies.
-- =============================================================================

-- Helper: returns current transaction workspace UUID or NULL if unset.
CREATE OR REPLACE FUNCTION app_current_workspace_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.workspace_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app_is_platform_bypass()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(current_setting('app.platform_bypass', true), 'false') = 'true';
$$;

-- Apply strict RLS across every workspace-scoped table
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'roles',
    'workspace_members',
    'stores',
    'store_members',
    'subscriptions',
    'api_keys',
    'categories',
    'products',
    'product_variants',
    'inventory_locations',
    'inventory_levels',
    'inventory_movements',
    'vendors',
    'raw_materials',
    'production_batches',
    'production_batch_items',
    'customers',
    'customer_addresses',
    'orders',
    'order_items',
    'order_fulfillments',
    'order_returns',
    'finance_accounts',
    'finance_transactions',
    'supplier_bills',
    'marketing_campaigns',
    'finance_settings',
    'courier_settlements',
    'settlement_batches',
    'settlement_batch_items',
    'store_integrations',
    'external_entity_mappings',
    'courier_accounts',
    'installed_plugins',
    'webhook_deliveries',
    'pixel_events',
    'newsletter_subscribers',
    'audit_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY tenant_isolation_policy ON public.%I
         USING (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())
         WITH CHECK (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- Idempotent partial unique indexes for finance integrity (per workspace!)
CREATE UNIQUE INDEX IF NOT EXISTS finance_txn_ws_order_advance_uniq
  ON public.finance_transactions (workspace_id, order_id)
  WHERE source = 'order_advance' AND voided = false AND order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS finance_txn_ws_bank_ref_uniq
  ON public.finance_transactions (workspace_id, lower(reference))
  WHERE entry_type = 'courier_bank_receipt' AND voided = false AND reference <> '';

-- Supplier bill balance summary view (security_invoker preserves caller RLS!)
CREATE OR REPLACE VIEW public.supplier_bill_balances
WITH (security_invoker = true) AS
SELECT
  b.id,
  b.workspace_id,
  b.supplier_name,
  b.reference,
  b.currency_code,
  b.total_minor,
  b.bill_date,
  b.due_date,
  b.note,
  b.status,
  COALESCE(p.paid_minor, 0)::bigint AS paid_minor,
  GREATEST(b.total_minor - COALESCE(p.paid_minor, 0), 0)::bigint AS remaining_minor,
  b.created_at,
  b.updated_at
FROM public.supplier_bills b
LEFT JOIN LATERAL (
  SELECT SUM(t.amount_minor) AS paid_minor
  FROM public.finance_transactions t
  WHERE t.supplier_bill_id = b.id
    AND t.workspace_id = b.workspace_id
    AND t.voided = false
) p ON true;

-- Append-only immutability trigger on audit_logs
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is strictly append-only; UPDATE and DELETE are forbidden.';
END;
$$;

DROP TRIGGER IF EXISTS audit_logs_immutable_trigger ON public.audit_logs;
CREATE TRIGGER audit_logs_immutable_trigger
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_log_mutation();

-- Automatic updated_at maintenance trigger
CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  tbl text;
  ts_tables text[] := ARRAY[
    'users', 'workspaces', 'roles', 'workspace_members', 'stores', 'subscriptions',
    'categories', 'products', 'product_variants', 'inventory_locations', 'inventory_levels',
    'vendors', 'raw_materials', 'production_batches', 'customers', 'orders',
    'order_fulfillments', 'order_returns', 'finance_accounts', 'finance_transactions',
    'supplier_bills', 'marketing_campaigns', 'finance_settings', 'courier_settlements',
    'settlement_batches', 'settlement_batch_items', 'store_integrations',
    'courier_accounts', 'installed_plugins', 'newsletter_subscribers'
  ];
BEGIN
  FOREACH tbl IN ARRAY ts_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I_touch_updated_at ON public.%I', tbl, tbl);
      EXECUTE format(
        'CREATE TRIGGER %I_touch_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION touch_updated_at()',
        tbl, tbl
      );
    END IF;
  END LOOP;
END $$;
