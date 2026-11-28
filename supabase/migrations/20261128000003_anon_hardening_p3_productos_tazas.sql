-- Anon read hardening, P3: productos, tazas and product views. NOT applied by agents.
--
-- PRECONDITIONS (deployed and checked live):
--   1. P2 applied and verified.
--   2. whatsapp-agent switched to the service key and verified live (W3): n8n workflows as
--      stored in the n8n database (not only the JSON files), docker-compose env, rag.js,
--      scripts, and Vercel dashboard /api/rag with authentication.
--   3. Widget switched and verified live (W2): app.py, network_util.py, widget.pyw,
--      widget_recargo.pyw, test_conexion.py, tunnel_heartbeat.py. Never put the service key
--      on a cashier PC.
--   4. App build with demo-mode guards and session-only realtime deployed (web and APK).
--
-- APPLY (SQL editor, one run): SET anon_hardening.confirm = 'P3';  followed by this file.
--
-- VERIFY (read-only):
--   SELECT has_table_privilege('anon', 'public.productos_view', 'SELECT'),
--          has_table_privilege('anon', 'public.productos_margen_negativo_view', 'SELECT');   -- false, false
--   SELECT tablename, policyname, cmd, roles, qual FROM pg_policies
--   WHERE schemaname = 'public' AND tablename IN ('productos', 'tazas') ORDER BY 1, 2;
--   -- expected: no SELECT policy for public or anon
--   -- Review only: SECURITY DEFINER functions anon can still run bypass these policies.
--   SELECT p.oid::regprocedure FROM pg_proc p
--   WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
--     AND has_function_privilege('anon', p.oid, 'EXECUTE');
--
-- ROLLBACK (exact definitions and grants captured at apply time):
--   SELECT anon_hardening.restore('P3');
-- Fallback if the snapshot is lost (repo-known statements only):
--   CREATE POLICY "Lectura publica productos" ON public.productos FOR SELECT USING (true);
--   CREATE POLICY "Lectura publica tazas" ON public.tazas FOR SELECT USING (true);
--   GRANT SELECT ON public.productos_view, public.productos_margen_negativo_view TO anon;
--
-- No *_equivalentes table, view or function is defined in this repository, so none is touched.

DO $phase$
DECLARE
  v_view text;
BEGIN
  PERFORM anon_hardening.require_confirmation('P3');
  PERFORM anon_hardening.require_employee_read(ARRAY['productos', 'tazas']);

  FOREACH v_view IN ARRAY ARRAY['public.productos_view', 'public.productos_margen_negativo_view'] LOOP
    IF to_regclass(v_view) IS NOT NULL THEN
      PERFORM anon_hardening.revoke_anon_relation('P3', to_regclass(v_view));
    END IF;
  END LOOP;

  PERFORM anon_hardening.snapshot_policies('P3', 'productos',
    ARRAY['Lectura publica productos', 'Sync Engine - select productos']);
  DROP POLICY IF EXISTS "Lectura publica productos" ON public.productos;
  DROP POLICY IF EXISTS "Sync Engine - select productos" ON public.productos;

  PERFORM anon_hardening.snapshot_policies('P3', 'tazas',
    ARRAY['Lectura publica tazas', 'Sync Engine - select tazas', 'Allow anon - select tazas']);
  DROP POLICY IF EXISTS "Lectura publica tazas" ON public.tazas;
  DROP POLICY IF EXISTS "Sync Engine - select tazas" ON public.tazas;
  DROP POLICY IF EXISTS "Allow anon - select tazas" ON public.tazas;
END
$phase$;
