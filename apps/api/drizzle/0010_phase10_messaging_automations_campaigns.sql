-- =============================================================================
-- CommerceOS Phase 10 — WhatsApp Business API, SMS Gateway,
--                       Automated COD Bot & CRM Campaigns
-- Migration: 0010_phase10_messaging_automations_campaigns.sql
-- =============================================================================

CREATE TABLE IF NOT EXISTS crm_automation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid REFERENCES stores(id) ON DELETE CASCADE,
  name text NOT NULL,
  trigger_event text NOT NULL,
  channel text NOT NULL DEFAULT 'whatsapp',
  messaging_account_id uuid REFERENCES messaging_accounts(id) ON DELETE SET NULL,
  template_body text NOT NULL,
  delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0),
  is_active boolean NOT NULL DEFAULT true,
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  last_triggered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_automation_rules_ws_trigger_idx
  ON crm_automation_rules (workspace_id, trigger_event, is_active);

CREATE TABLE IF NOT EXISTS crm_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid REFERENCES stores(id) ON DELETE CASCADE,
  name text NOT NULL,
  channel text NOT NULL DEFAULT 'whatsapp',
  messaging_account_id uuid REFERENCES messaging_accounts(id) ON DELETE SET NULL,
  segment_slug text NOT NULL DEFAULT 'all',
  subject text NOT NULL DEFAULT '',
  message_body text NOT NULL,
  coupon_code text,
  status text NOT NULL DEFAULT 'draft',
  recipients_count integer NOT NULL DEFAULT 0 CHECK (recipients_count >= 0),
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  sent_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_campaigns_ws_created_idx
  ON crm_campaigns (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS message_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  store_id uuid REFERENCES stores(id) ON DELETE CASCADE,
  customer_id uuid,
  order_id uuid,
  campaign_id uuid REFERENCES crm_campaigns(id) ON DELETE SET NULL,
  automation_rule_id uuid REFERENCES crm_automation_rules(id) ON DELETE SET NULL,
  messaging_account_id uuid REFERENCES messaging_accounts(id) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'whatsapp',
  provider text NOT NULL DEFAULT 'simulated',
  direction text NOT NULL DEFAULT 'outbound',
  recipient text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'sent',
  external_message_id text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS message_dispatches_ws_created_idx
  ON message_dispatches (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS message_dispatches_order_idx
  ON message_dispatches (order_id);

-- Enforce strict multi-tenant RLS on all 3 tables
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['crm_automation_rules', 'crm_campaigns', 'message_dispatches']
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
