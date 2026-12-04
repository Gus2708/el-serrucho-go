BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['ventas', 'ventas_detalle', 'productos'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policy
      WHERE polrelid = ('public.' || target)::regclass
        AND polname = 'Active employees - read ' || target
        AND polcmd = 'r' AND polpermissive
        AND polroles = ARRAY['authenticated'::regrole::oid]
        AND polwithcheck IS NULL
        AND regexp_replace(pg_catalog.pg_get_expr(polqual, polrelid), '\s', '', 'g') = '(SELECTis_active_employee()ASis_active_employee)'
    ) THEN
      RAISE EXCEPTION 'Unexpected optimized policy for %; refusing rollback', target;
    END IF;
  END LOOP;
END $$;
ALTER POLICY "Active employees - read ventas" ON public.ventas USING (public.is_active_employee());
ALTER POLICY "Active employees - read ventas_detalle" ON public.ventas_detalle USING (public.is_active_employee());
ALTER POLICY "Active employees - read productos" ON public.productos USING (public.is_active_employee());
COMMIT;
