-- ============================================================
-- Per-user API tokens for the Rouxlo MCP server (Claude connector).
-- The plaintext token is shown once at creation; only its SHA-256
-- hash is stored. Run once in the Supabase SQL Editor.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.api_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  name         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON public.api_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON public.api_tokens(token_hash);

ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;

-- A user can see and manage only their own tokens. The MCP server reads
-- tokens with the service role, which bypasses RLS.
DROP POLICY IF EXISTS "api_tokens_select_own" ON public.api_tokens;
CREATE POLICY "api_tokens_select_own" ON public.api_tokens
  FOR SELECT USING (user_id = auth.uid());

DROP POLICY IF EXISTS "api_tokens_insert_own" ON public.api_tokens;
CREATE POLICY "api_tokens_insert_own" ON public.api_tokens
  FOR INSERT WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "api_tokens_update_own" ON public.api_tokens;
CREATE POLICY "api_tokens_update_own" ON public.api_tokens
  FOR UPDATE USING (user_id = auth.uid());

DROP POLICY IF EXISTS "api_tokens_delete_own" ON public.api_tokens;
CREATE POLICY "api_tokens_delete_own" ON public.api_tokens
  FOR DELETE USING (user_id = auth.uid());
