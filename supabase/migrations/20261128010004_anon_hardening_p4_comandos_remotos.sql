-- Anon read hardening, P4: comandos_remotos for active employees only. NOT applied by agents.
--
-- PRECONDITIONS (deployed and checked live):
--   1. P3 applied and verified.
--   2. Nothing reads, inserts or updates comandos_remotos with the anon key. In el-serrucho-go
--      the only writers are the signed-in app (useSyncStatus, producto/[id]); whatsapp-agent
--      and the widget are covered by W3/W2.
--   3. PC PRINCIPAL has SUPABASE_SERVICE_KEY set (remote_listener.py falls back to the anon key).
--
-- APPLY (SQL editor, one run): SET anon_hardening.confirm = 'P4';  followed by this file.
--
-- VERIFY (read-only):
--   SELECT policyname, cmd, roles, qual, with_check FROM pg_policies
--   WHERE schemaname = 'public' AND tablename = 'comandos_remotos' ORDER BY cmd, policyname;
--   -- expected: "Employees - ..." for authenticated, plus employee-read and service_role policies only
--   SELECT has_table_privilege('anon', 'public.comandos_remotos', 'INSERT'),
--          has_column_privilege('anon', 'public.comandos_remotos', 'status', 'UPDATE');   -- false, false
--
-- ROLLBACK (exact definitions and grants captured at apply time):
--   SELECT anon_hardening.restore('P4');
-- Fallback if the snapshot is lost (from Hybrid-on-cloud sql/harden_rls.sql):
--   DROP POLICY IF EXISTS "Employees - select comandos_remotos" ON public.comandos_remotos;
--   DROP POLICY IF EXISTS "Employees - insert comandos_remotos" ON public.comandos_remotos;
--   DROP POLICY IF EXISTS "Employees - mark error_local comandos_remotos" ON public.comandos_remotos;
--   CREATE POLICY "Lectura publica comandos_remotos" ON public.comandos_remotos FOR SELECT USING (true);
--   CREATE POLICY "Insercion anon comandos_remotos" ON public.comandos_remotos FOR INSERT WITH CHECK (true);
--   CREATE POLICY "App marca error_local comandos_remotos" ON public.comandos_remotos
--     FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (status = 'error_local');
--   GRANT INSERT ON public.comandos_remotos TO anon;
--   GRANT UPDATE (status) ON public.comandos_remotos TO anon, authenticated;
--   ("Listener - read pending" and "Sync Engine - select comandos_remotos" have no definition in any repo.)

DO $phase$
DECLARE
  v_policy text;
BEGIN
  PERFORM anon_hardening.require_confirmation('P4');

  FOREACH v_policy IN ARRAY ARRAY['Employees - select comandos_remotos', 'Employees - insert comandos_remotos',
                                  'Employees - mark error_local comandos_remotos'] LOOP
    PERFORM anon_hardening.record('P4',
      format('DROP POLICY IF EXISTS %I ON public.comandos_remotos', v_policy));
  END LOOP;
  PERFORM anon_hardening.snapshot_policies('P4', 'comandos_remotos', ARRAY[
    'Lectura publica comandos_remotos', 'Sync Engine - select comandos_remotos', 'Listener - read pending',
    'Insercion anon comandos_remotos', 'App marca error_local comandos_remotos']);
  PERFORM anon_hardening.snapshot_relation_grants('P4', 'public.comandos_remotos');

  DROP POLICY IF EXISTS "Employees - select comandos_remotos" ON public.comandos_remotos;
  CREATE POLICY "Employees - select comandos_remotos" ON public.comandos_remotos
    FOR SELECT TO authenticated USING (public.is_active_employee());
  DROP POLICY IF EXISTS "Employees - insert comandos_remotos" ON public.comandos_remotos;
  CREATE POLICY "Employees - insert comandos_remotos" ON public.comandos_remotos
    FOR INSERT TO authenticated WITH CHECK (public.is_active_employee());
  DROP POLICY IF EXISTS "Employees - mark error_local comandos_remotos" ON public.comandos_remotos;
  CREATE POLICY "Employees - mark error_local comandos_remotos" ON public.comandos_remotos
    FOR UPDATE TO authenticated
    USING (public.is_active_employee())
    WITH CHECK (public.is_active_employee() AND status = 'error_local');

  DROP POLICY IF EXISTS "Lectura publica comandos_remotos" ON public.comandos_remotos;
  DROP POLICY IF EXISTS "Sync Engine - select comandos_remotos" ON public.comandos_remotos;
  DROP POLICY IF EXISTS "Listener - read pending" ON public.comandos_remotos;
  DROP POLICY IF EXISTS "Insercion anon comandos_remotos" ON public.comandos_remotos;
  DROP POLICY IF EXISTS "App marca error_local comandos_remotos" ON public.comandos_remotos;

  REVOKE INSERT, UPDATE ON public.comandos_remotos FROM anon;
END
$phase$;
