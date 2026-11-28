-- Anon read hardening, P1: anomaly RPC and clientes. NOT applied by agents.
--
-- PRECONDITIONS (deployed and checked live):
--   1. P0 helpers applied.
--   2. Hybrid-on-cloud app.py /api/v1/sync/status reads clientes with SUPABASE_SERVICE_KEY (W2).
--   3. App build with demo-mode guards deployed (app/seleccionar-cliente.tsx, PedidosView).
--   4. detect-anomalies is the only caller of get_products_for_anomaly_check and uses
--      SUPABASE_SERVICE_ROLE_KEY (supabase/functions/detect-anomalies/index.ts).
--
-- APPLY (SQL editor, one run): SET anon_hardening.confirm = 'P1';  followed by this file.
--
-- VERIFY (read-only):
--   SELECT has_function_privilege('anon', 'public.get_products_for_anomaly_check()', 'EXECUTE') AS anon_rpc,
--          has_function_privilege('authenticated', 'public.get_products_for_anomaly_check()', 'EXECUTE') AS auth_rpc,
--          has_function_privilege('service_role', 'public.get_products_for_anomaly_check()', 'EXECUTE') AS service_rpc;
--   -- expected: false, false, true
--   SELECT policyname, cmd, roles, qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'clientes';
--   -- expected: no SELECT policy for public or anon; "Active employees - read clientes" still there
--
-- ROLLBACK (exact definitions and grants captured at apply time):
--   SELECT anon_hardening.restore('P1');
-- Fallback if the snapshot is lost (repo-known statements only):
--   CREATE POLICY "Lectura publica clientes" ON public.clientes FOR SELECT USING (true);
--   GRANT EXECUTE ON FUNCTION public.get_products_for_anomaly_check() TO PUBLIC, anon, authenticated;
--   ("Sync Engine - select clientes" and "clientes_anon_select" have no definition in any repo.)

DO $phase$
BEGIN
  PERFORM anon_hardening.require_confirmation('P1');
  PERFORM anon_hardening.require_employee_read(ARRAY['clientes']);

  PERFORM anon_hardening.snapshot_function_grants('P1', 'public.get_products_for_anomaly_check()');
  REVOKE EXECUTE ON FUNCTION public.get_products_for_anomaly_check() FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.get_products_for_anomaly_check() TO service_role;

  PERFORM anon_hardening.snapshot_policies('P1', 'clientes',
    ARRAY['Lectura publica clientes', 'Sync Engine - select clientes', 'clientes_anon_select']);
  DROP POLICY IF EXISTS "Lectura publica clientes" ON public.clientes;
  DROP POLICY IF EXISTS "Sync Engine - select clientes" ON public.clientes;
  DROP POLICY IF EXISTS "clientes_anon_select" ON public.clientes;
END
$phase$;
