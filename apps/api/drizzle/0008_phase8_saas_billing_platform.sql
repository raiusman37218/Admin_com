-- =============================================================================
-- CommerceOS Phase 8 — SaaS Subscriptions, Dual Billing (Card + Bank Transfer)
--                      & Platform Super-Admin Console
-- Migration: 0008_phase8_saas_billing_platform.sql
-- =============================================================================

-- 1. Extend subscriptions with billing cycle, payment method, trial & grace tracking
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'card',
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS grace_period_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_payment_at timestamptz;

-- 2. Workspace-scoped billing invoices (supports Card Checkout & Bank Transfer approvals)
CREATE TABLE IF NOT EXISTS billing_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES subscriptions(id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  plan_code text NOT NULL,
  billing_cycle text NOT NULL DEFAULT 'monthly',
  payment_method text NOT NULL DEFAULT 'card',
  provider text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'pending',
  currency_code text NOT NULL DEFAULT 'USD',
  amount_minor bigint NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  period_start timestamptz,
  period_end timestamptz,
  external_payment_id text,
  card_brand text,
  card_last4 text,
  bank_name text,
  bank_reference text,
  bank_sender_name text,
  receipt_url text,
  notes text,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  rejection_reason text,
  paid_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS billing_invoices_number_uniq
  ON billing_invoices (invoice_number);

CREATE INDEX IF NOT EXISTS billing_invoices_ws_created_idx
  ON billing_invoices (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS billing_invoices_status_idx
  ON billing_invoices (status, created_at DESC);

-- 3. Enforce strict multi-tenant RLS on billing_invoices
ALTER TABLE billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_invoices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_billing_invoices ON billing_invoices;
CREATE POLICY tenant_isolation_billing_invoices
  ON billing_invoices
  USING (app_is_platform_bypass() OR workspace_id = app_current_workspace_id())
  WITH CHECK (app_is_platform_bypass() OR workspace_id = app_current_workspace_id());

-- 4. Platform-level billing configuration (Bank Transfer coordinates & payment toggles)
CREATE TABLE IF NOT EXISTS platform_billing_settings (
  id text PRIMARY KEY DEFAULT 'default',
  bank_account_title text NOT NULL DEFAULT 'CommerceOS Technologies',
  bank_name text NOT NULL DEFAULT 'Meezan Bank / Commercial Bank',
  account_number text NOT NULL DEFAULT '',
  iban text NOT NULL DEFAULT '',
  swift_bic text NOT NULL DEFAULT '',
  instructions text NOT NULL DEFAULT 'Transfer the exact invoice amount, include your Workspace Name in the payment reference, and submit the transfer reference below for quick verification.',
  card_gateway_enabled boolean NOT NULL DEFAULT true,
  bank_transfer_enabled boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_billing_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;
