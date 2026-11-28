-- Anon read hardening, P5: SECURITY DEFINER functions the API roles could still execute. NOT applied by agents.
--
-- SECURITY DEFINER functions run with their owner's rights and skip RLS, so after P1-P4 they were the
-- remaining way for the anon key (or any signed-in account) to read products and popularity data.
-- The list comes from the live query run on 2026-11-28. Callers, checked in every repository:
--   popularidad_productos, refrescar_popularidad, refrescar_popularidad_reciente
--     -> whatsapp-agent (n8n workflows, rag.js, scratch_live), already on the service key.
--   maxcam_equivalentes, corpnorte_equivalentes
--     -> Hybrid-on-cloud microservicios listeners, already on the service key.
--   marcar_manual_desde, reactivar_sesiones_manuales_vencidas
--     -> no API caller in any repository (trigger or scheduled job; neither needs the anon grant).
-- Left untouched on purpose: is_active_employee, validate_session, sync_session, is_admin,
-- can_user_make_pedidos (the signed-in app calls them) and trigger functions (not callable through the API).
--
-- PRECONDITIONS: P1-P4 applied and verified; bot and widget verified on the service key.
--
-- APPLY (SQL editor, one run): SET anon_hardening.confirm = 'P5';  followed by this file.
--
-- VERIFY (read-only, expected: no rows):
--   SELECT p.oid::regprocedure FROM pg_proc p
--   WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
--     AND p.proname IN ('popularidad_productos', 'refrescar_popularidad', 'refrescar_popularidad_reciente',
--                       'marcar_manual_desde', 'reactivar_sesiones_manuales_vencidas',
--                       'maxcam_equivalentes', 'corpnorte_equivalentes')
--     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
--          OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
--
-- ROLLBACK (exact grants captured at apply time):
--   SELECT anon_hardening.restore('P5');

DO $phase$
DECLARE
  v_fn regprocedure;
BEGIN
  PERFORM anon_hardening.require_confirmation('P5');

  FOR v_fn IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('popularidad_productos', 'refrescar_popularidad', 'refrescar_popularidad_reciente',
                        'marcar_manual_desde', 'reactivar_sesiones_manuales_vencidas',
                        'maxcam_equivalentes', 'corpnorte_equivalentes')
    ORDER BY 1
  LOOP
    PERFORM anon_hardening.snapshot_function_grants('P5', v_fn);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
  END LOOP;
END
$phase$;
