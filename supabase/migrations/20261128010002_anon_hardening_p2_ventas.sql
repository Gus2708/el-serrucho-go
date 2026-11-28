-- Anon read hardening, P2: ventas, ventas_detalle, sales views and RPCs. NOT applied by agents.
--
-- PRECONDITIONS (deployed and checked live):
--   1. P1 applied and verified.
--   2. Hybrid-on-cloud app.py /api/v1/sync/status reads ventas and ventas_detalle with the service key (W2).
--   3. whatsapp-agent readers of ventas_detalle (rag.js, nightly embeddings) use the service key (W3).
--   4. App build with demo-mode guards and session-only realtime deployed (web and APK).
--   5. Run the PRE-CHECK below and review every row.
--
-- PRE-CHECK (read-only, run FIRST):
--   SELECT c.relname AS view_name, c.relkind, c.reloptions,
--          has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_select,
--          anon_hardening.views_without_invoker() AS value_for_anon_hardening_views
--   FROM pg_class c
--   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
--   ORDER BY c.relname;
-- Every view listed in value_for_anon_hardening_views gets security_invoker = true here, so it
-- then reads its tables with the caller's RLS. A materialized view (relkind m) cannot.
--
-- APPLY (SQL editor, one run), pasting the pre-check value ('' if empty):
--   SET anon_hardening.confirm = 'P2';
--   SET anon_hardening.views = '<value_for_anon_hardening_views>';
--   followed by this file. It stops if the live list differs from the reviewed one.
--
-- VERIFY (read-only):
--   SELECT anon_hardening.views_without_invoker();   -- expected: empty
--   SELECT c.relname FROM pg_class c
--   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
--     AND c.relname LIKE 'vw\_%' AND has_table_privilege('anon', c.oid, 'SELECT');   -- expected: no rows
--   SELECT has_function_privilege('anon', 'public.get_top_productos(integer)', 'EXECUTE');   -- expected: false
--   SELECT tablename, policyname, cmd, roles, qual FROM pg_policies
--   WHERE schemaname = 'public' AND tablename IN ('ventas', 'ventas_detalle') ORDER BY 1, 2;
--   -- expected: no SELECT policy for public or anon
--
-- ROLLBACK (exact definitions, grants and view options captured at apply time):
--   SELECT anon_hardening.restore('P2');
-- Fallback if the snapshot is lost (repo-known statements only):
--   CREATE POLICY "Lectura publica ventas" ON public.ventas FOR SELECT USING (true);
--   CREATE POLICY "Lectura publica ventas_detalle" ON public.ventas_detalle FOR SELECT USING (true);
--   GRANT EXECUTE ON FUNCTION public.get_top_productos(integer) TO anon;
--   GRANT SELECT ON public.vw_top_productos TO anon;

DO $phase$
DECLARE
  v record;
BEGIN
  PERFORM anon_hardening.require_confirmation('P2');
  PERFORM anon_hardening.require_employee_read(ARRAY['ventas', 'ventas_detalle']);
  IF current_setting('anon_hardening.views', true) IS DISTINCT FROM anon_hardening.views_without_invoker() THEN
    RAISE EXCEPTION 'Run the P2 PRE-CHECK, review it and SET anon_hardening.views = ''%'';',
      anon_hardening.views_without_invoker();
  END IF;

  FOR v IN
    SELECT c.relname, c.reloptions FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relname = ANY (string_to_array(anon_hardening.views_without_invoker(), ','))
    ORDER BY c.relname
  LOOP
    PERFORM anon_hardening.record('P2', format('ALTER VIEW public.%I %s', v.relname,
      CASE WHEN EXISTS (SELECT 1 FROM unnest(v.reloptions) AS o WHERE o LIKE 'security_invoker=%')
           THEN 'SET (security_invoker = false)'
           ELSE 'RESET (security_invoker)' END));
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', v.relname);
  END LOOP;

  -- Every vw_* view, including vw_top_productos.
  FOR v IN
    SELECT c.oid::regclass AS rel FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm') AND c.relname LIKE 'vw\_%'
  LOOP
    PERFORM anon_hardening.revoke_anon_relation('P2', v.rel);
  END LOOP;

  IF to_regprocedure('public.get_top_productos(integer)') IS NOT NULL THEN
    PERFORM anon_hardening.snapshot_function_grants('P2', 'public.get_top_productos(integer)');
    REVOKE EXECUTE ON FUNCTION public.get_top_productos(integer) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.get_top_productos(integer) TO authenticated, service_role;
  END IF;

  PERFORM anon_hardening.snapshot_policies('P2', 'ventas',
    ARRAY['Lectura publica ventas', 'Sync Engine - select ventas']);
  DROP POLICY IF EXISTS "Lectura publica ventas" ON public.ventas;
  DROP POLICY IF EXISTS "Sync Engine - select ventas" ON public.ventas;

  PERFORM anon_hardening.snapshot_policies('P2', 'ventas_detalle',
    ARRAY['Lectura publica ventas_detalle', 'Sync Engine - select ventas_detalle']);
  DROP POLICY IF EXISTS "Lectura publica ventas_detalle" ON public.ventas_detalle;
  DROP POLICY IF EXISTS "Sync Engine - select ventas_detalle" ON public.ventas_detalle;
END
$phase$;
