-- ============================================================================
-- CommerceOS Phase 3 Migration: Financial Completeness (Payments, Tax, FX),
-- Real-Time Notifications Center & 11-Report Analytics Suite
-- ============================================================================

CREATE TABLE IF NOT EXISTS "payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "store_id" uuid REFERENCES "stores"("id") ON DELETE SET NULL,
  "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
  "customer_id" uuid,
  "amount_minor" bigint DEFAULT 0 NOT NULL,
  "currency_code" text DEFAULT 'USD' NOT NULL,
  "method" text DEFAULT 'bank_transfer' NOT NULL,
  "provider" text DEFAULT 'manual' NOT NULL,
  "reference" text DEFAULT '' NOT NULL,
  "account_id" uuid REFERENCES "finance_accounts"("id") ON DELETE SET NULL,
  "finance_transaction_id" uuid,
  "status" text DEFAULT 'captured' NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "paid_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "payments_ws_order_idx" ON "payments" ("workspace_id", "order_id");
CREATE INDEX IF NOT EXISTS "payments_ws_paid_idx" ON "payments" ("workspace_id", "paid_at");

CREATE TABLE IF NOT EXISTS "tax_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "store_id" uuid REFERENCES "stores"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "code" text DEFAULT 'GST' NOT NULL,
  "country_code" text DEFAULT 'PK' NOT NULL,
  "region" text DEFAULT '' NOT NULL,
  "rate_bps" integer DEFAULT 1600 NOT NULL,
  "is_inclusive" boolean DEFAULT true NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "tax_rates_ws_idx" ON "tax_rates" ("workspace_id", "is_active");

CREATE TABLE IF NOT EXISTS "fx_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "base_currency" text DEFAULT 'USD' NOT NULL,
  "quote_currency" text DEFAULT 'PKR' NOT NULL,
  "rate_micros" bigint DEFAULT 1000000 NOT NULL,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "fx_rates_ws_pair_uniq" ON "fx_rates" ("workspace_id", "base_currency", "quote_currency");

CREATE TABLE IF NOT EXISTS "notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "store_id" uuid REFERENCES "stores"("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "category" text DEFAULT 'order' NOT NULL,
  "severity" text DEFAULT 'info' NOT NULL,
  "title" text NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "action_url" text DEFAULT '/' NOT NULL,
  "is_read" boolean DEFAULT false NOT NULL,
  "read_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "notifications_ws_created_idx" ON "notifications" ("workspace_id", "is_read", "created_at");

-- Apply Row-Level Security (RLS) to all new Phase 3 tenant tables
DO $$
DECLARE
  tbl text;
  phase3_tables text[] := ARRAY[
    'payments',
    'tax_rates',
    'fx_rates',
    'notifications'
  ];
BEGIN
  FOREACH tbl IN ARRAY phase3_tables
  LOOP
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
END
$$;

-- updated_at triggers
DO $$
DECLARE
  tbl text;
  touch_tables text[] := ARRAY[
    'tax_rates',
    'fx_rates'
  ];
BEGIN
  FOREACH tbl IN ARRAY touch_tables
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I_touch_updated_at ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER %I_touch_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION touch_updated_at()',
      tbl,
      tbl
    );
  END LOOP;
END
$$;
