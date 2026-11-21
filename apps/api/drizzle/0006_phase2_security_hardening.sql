-- =============================================================================
-- CommerceOS Phase 2 — Security & Authentication Hardening
-- - TOTP replay protection & recovery codes on users
-- - Short-lived hashed auth_challenges table (2FA login challenge + password reset)
-- - Complete FORCE RLS on workspaces + defensive platform-only RLS on users/sessions/auth_challenges
-- - Fix audit_logs immutability trigger vs FK ON DELETE CASCADE/SET NULL deadlock
-- =============================================================================

-- 1. User 2FA replay protection + hashed recovery codes
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS two_factor_recovery_codes_hash jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS totp_last_used_step bigint;

-- 2. Auth challenges (2FA login challenges & password reset tokens)
CREATE TABLE IF NOT EXISTS public.auth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  purpose text NOT NULL, -- 'mfa_login' | 'password_reset'
  token_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  ip_address text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS auth_challenges_token_hash_uniq
  ON public.auth_challenges (token_hash);
CREATE INDEX IF NOT EXISTS auth_challenges_user_purpose_idx
  ON public.auth_challenges (user_id, purpose, expires_at);

-- 3. RLS on workspaces (tenant root) & defensive platform-scope RLS on global auth tables
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON public.workspaces;
CREATE POLICY tenant_isolation_policy ON public.workspaces
  USING (app_is_platform_bypass() OR id = app_current_workspace_id())
  WITH CHECK (app_is_platform_bypass() OR id = app_current_workspace_id());

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_scope_policy ON public.users;
DROP POLICY IF EXISTS tenant_member_read_policy ON public.users;
DROP POLICY IF EXISTS platform_write_policy ON public.users;
CREATE POLICY tenant_member_read_policy ON public.users
  FOR SELECT
  USING (
    app_is_platform_bypass()
    OR EXISTS (
      SELECT 1
      FROM public.workspace_members wm
      WHERE wm.user_id = public.users.id
        AND wm.workspace_id = app_current_workspace_id()
    )
  );
CREATE POLICY platform_write_policy ON public.users
  FOR ALL
  USING (app_is_platform_bypass())
  WITH CHECK (app_is_platform_bypass());

ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_scope_policy ON public.sessions;
CREATE POLICY platform_scope_policy ON public.sessions
  USING (app_is_platform_bypass())
  WITH CHECK (app_is_platform_bypass());

ALTER TABLE public.auth_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_challenges FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_scope_policy ON public.auth_challenges;
CREATE POLICY platform_scope_policy ON public.auth_challenges
  USING (app_is_platform_bypass())
  WITH CHECK (app_is_platform_bypass());

-- 4. Fix audit_logs immutability trigger vs cascading FK deadlock (DB-01)
-- audit_logs is a strictly append-only compliance ledger; deleting a user or workspace
-- must not cascade UPDATE/DELETE onto audit_logs (which audit_logs_immutable_trigger rejects).
ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_workspace_id_workspaces_id_fk,
  DROP CONSTRAINT IF EXISTS audit_logs_actor_id_users_id_fk;
