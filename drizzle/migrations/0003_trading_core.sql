CREATE TABLE IF NOT EXISTS public.strategies (
  user_id uuid NOT NULL DEFAULT auth.uid(),
  id text NOT NULL,
  data jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  position_size integer NOT NULL DEFAULT 0,
  position_entry numeric,
  last_candle bigint,
  last_run_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.strategies TO authenticated;
GRANT ALL ON public.strategies TO service_role;
ALTER TABLE public.strategies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own strategies" ON public.strategies;
CREATE POLICY "own strategies" ON public.strategies FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE INDEX IF NOT EXISTS strategies_live_idx ON public.strategies (status) WHERE status = 'live';

CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id uuid PRIMARY KEY DEFAULT auth.uid(),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_settings TO authenticated;
GRANT ALL ON public.user_settings TO service_role;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own settings" ON public.user_settings;
CREATE POLICY "own settings" ON public.user_settings FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.trade_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  strategy_id text,
  strategy_name text,
  symbol text,
  side text NOT NULL,
  price numeric,
  size integer,
  mode text NOT NULL,
  env text,
  status text NOT NULL,
  message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, DELETE ON public.trade_logs TO authenticated;
GRANT ALL ON public.trade_logs TO service_role;
ALTER TABLE public.trade_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "read own logs" ON public.trade_logs;
DROP POLICY IF EXISTS "delete own logs" ON public.trade_logs;
CREATE POLICY "read own logs" ON public.trade_logs FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "delete own logs" ON public.trade_logs FOR DELETE TO authenticated USING (auth.uid() = user_id);
CREATE INDEX IF NOT EXISTS trade_logs_user_idx ON public.trade_logs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.delta_credentials (
  user_id uuid NOT NULL DEFAULT auth.uid(),
  env text NOT NULL CHECK (env IN ('prod','testnet')),
  api_key_enc text NOT NULL,
  api_secret_enc text NOT NULL,
  key_hint text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, env)
);
GRANT SELECT (user_id, env, key_hint, updated_at) ON public.delta_credentials TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.delta_credentials TO authenticated;
GRANT ALL ON public.delta_credentials TO service_role;
ALTER TABLE public.delta_credentials ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own creds" ON public.delta_credentials;
CREATE POLICY "own creds" ON public.delta_credentials FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.app_config (key text PRIMARY KEY, value text NOT NULL);
GRANT ALL ON public.app_config TO service_role;
ALTER TABLE public.app_config ENABLE ROW LEVEL SECURITY;
INSERT INTO public.app_config (key, value) VALUES ('worker_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) ON CONFLICT (key) DO NOTHING;

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;