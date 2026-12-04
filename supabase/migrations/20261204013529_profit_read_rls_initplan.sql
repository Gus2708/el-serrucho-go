BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';

-- Refuse drift rather than changing a different access policy.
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
        AND pg_catalog.pg_get_expr(polqual, polrelid) = 'is_active_employee()'
    ) THEN
      RAISE EXCEPTION 'Unexpected read policy for %; capture current definitions before proceeding', target;
    END IF;
  END LOOP;
END $$;

ALTER POLICY "Active employees - read ventas" ON public.ventas
  USING ((SELECT public.is_active_employee()));
ALTER POLICY "Active employees - read ventas_detalle" ON public.ventas_detalle
  USING ((SELECT public.is_active_employee()));
ALTER POLICY "Active employees - read productos" ON public.productos
  USING ((SELECT public.is_active_employee()));
COMMIT;
