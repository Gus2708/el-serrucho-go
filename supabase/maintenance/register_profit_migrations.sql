-- History-only reconciliation of frozen, already-applied SQL. Never executes stored statements.
-- Supabase CLI repair recording semantics; conflicts deliberately refuse instead of overwriting.
-- Frozen source manifest SHA256: 70f23e9ca22fb392db47ff6bd49af08bdb5d2f020715bf4462061215bd0705f8
BEGIN;
SET LOCAL statement_timeout = '4s';
SET LOCAL lock_timeout = '1s';
LOCK TABLE supabase_migrations.schema_migrations IN SHARE ROW EXCLUSIVE MODE;
DO $repair$
DECLARE
  target text;
  expected record;
  frozen_rows jsonb := jsonb_build_array(
    jsonb_build_object('version','20261204013529','name','profit_read_rls_initplan','statements',ARRAY[
'BEGIN',
'SET LOCAL lock_timeout = ''4s''',
'SET LOCAL statement_timeout = ''8s''',
'-- Refuse drift rather than changing a different access policy.
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[''ventas'', ''ventas_detalle'', ''productos''] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policy
      WHERE polrelid = (''public.'' || target)::regclass
        AND polname = ''Active employees - read '' || target
        AND polcmd = ''r'' AND polpermissive
        AND polroles = ARRAY[''authenticated''::regrole::oid]
        AND polwithcheck IS NULL
        AND pg_catalog.pg_get_expr(polqual, polrelid) = ''is_active_employee()''
    ) THEN
      RAISE EXCEPTION ''Unexpected read policy for %; capture current definitions before proceeding'', target;
    END IF;
  END LOOP;
END $$',
'ALTER POLICY "Active employees - read ventas" ON public.ventas
  USING ((SELECT public.is_active_employee()))',
'ALTER POLICY "Active employees - read ventas_detalle" ON public.ventas_detalle
  USING ((SELECT public.is_active_employee()))',
'ALTER POLICY "Active employees - read productos" ON public.productos
  USING ((SELECT public.is_active_employee()))',
'COMMIT']),
    jsonb_build_object('version','20261204013531','name','profit_hourly_range','statements',ARRAY[
'BEGIN',
'SET LOCAL lock_timeout = ''4s''',
'SET LOCAL statement_timeout = ''8s''',
'-- Do not overwrite any pre-existing overload or its grants.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ''public'' AND p.proname = ''get_profit_hourly'') THEN
    RAISE EXCEPTION ''get_profit_hourly already exists; capture its definition before proceeding'';
  END IF;
END $$',
'CREATE FUNCTION public.get_profit_hourly(p_day date)
RETURNS TABLE (hora timestamptz, num_ventas bigint, ingreso_bruto numeric, num_items numeric, ganancia numeric)
LANGUAGE sql STABLE SECURITY INVOKER
AS $hourly$
SELECT
  date_trunc(''hour'', v.created_at) AS hora,
  count(DISTINCT v.id) AS num_ventas,
  (sum(CASE WHEN vd.cantidad > 1000000 THEN 1.0 WHEN vd.cantidad <= 0 THEN 0.0 ELSE vd.cantidad END * COALESCE(vd.precio_venta, 0)))::numeric(20,4) AS ingreso_bruto,
  (sum(CASE WHEN vd.cantidad > 1000000 THEN 1.0 WHEN vd.cantidad <= 0 THEN 0.0 ELSE vd.cantidad END))::numeric(20,4) AS num_items,
  (sum(CASE WHEN vd.cantidad > 1000000 THEN 1.0 WHEN vd.cantidad <= 0 THEN 0.0 ELSE vd.cantidad END * (COALESCE(vd.precio_venta, 0) - COALESCE(p.costo, 0))))::numeric(20,4) AS ganancia
FROM public.ventas v
JOIN public.ventas_detalle vd ON vd.venta_id = v.id
LEFT JOIN public.productos p ON p.codigo_interno = vd.codigo_producto
WHERE v.status = 1
  -- Use the request''s SQL timezone, just like the legacy offset-free hora bounds.
  AND v.created_at >= p_day::timestamptz
  AND v.created_at < (p_day + 1)::timestamptz
  AND EXISTS (
    SELECT 1 FROM public.ventas_detalle vd3
    WHERE vd3.venta_id = v.id
      AND NOT (vd3.codigo_producto = ''01404'' AND vd3.cantidad = 1)
  )
GROUP BY 1
ORDER BY 1;
$hourly$',
'REVOKE ALL ON FUNCTION public.get_profit_hourly(date) FROM PUBLIC, anon',
'GRANT EXECUTE ON FUNCTION public.get_profit_hourly(date) TO authenticated, service_role',
'COMMENT ON FUNCTION public.get_profit_hourly(date) IS ''el-serrucho-go:profit_hourly_range:v1''',
'COMMIT'])
  );
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.is_active_employee()') AND l.lanname='plpgsql'
      AND p.prosecdef AND p.provolatile='s' AND p.proowner='postgres'::regrole
      AND md5(p.prosrc)='58d0dc002642c66a61f64d4c249804ac')
    OR NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.get_profit_hourly(date)') AND l.lanname='sql'
      AND NOT p.prosecdef AND p.provolatile='s' AND p.proowner='postgres'::regrole
      AND p.proconfig IS NULL AND pg_get_function_identity_arguments(p.oid)='p_day date'
      AND pg_get_function_result(p.oid)='TABLE(hora timestamp with time zone, num_ventas bigint, ingreso_bruto numeric, num_items numeric, ganancia numeric)'
      AND md5(p.prosrc)='3b16bb0dcc3839251d2a129b03e2d4b7'
      AND obj_description(p.oid,'pg_proc')='el-serrucho-go:profit_hourly_range:v1'
      AND (SELECT array_agg(a::text ORDER BY a::text) FROM unnest(p.proacl) a)
        = ARRAY['authenticated=X/postgres','postgres=X/postgres','service_role=X/postgres']) THEN
    RAISE EXCEPTION 'Applied profit state mismatch: helper or RPC';
  END IF;
  FOREACH target IN ARRAY ARRAY['ventas','ventas_detalle','productos'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid=('public.'||target)::regclass
      AND polname='Active employees - read '||target AND polcmd='r' AND polpermissive
      AND polroles=ARRAY['authenticated'::regrole::oid] AND polwithcheck IS NULL
      AND regexp_replace(pg_get_expr(polqual,polrelid),'[[:space:]]','','g')
        ='(SELECTis_active_employee()ASis_active_employee)') THEN
      RAISE EXCEPTION 'Applied profit state mismatch: policy %',target;
    END IF;
  END LOOP;
  -- Validate both rows before any insert. The lock serializes concurrent history writers.
  FOR expected IN SELECT * FROM jsonb_to_recordset(frozen_rows)
    AS frozen(version text,name text,statements text[]) LOOP
    IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations h WHERE h.version=expected.version
      AND (h.name IS DISTINCT FROM expected.name OR h.statements IS DISTINCT FROM expected.statements)) THEN
      RAISE EXCEPTION 'Conflicting migration history for %',expected.version;
    END IF;
  END LOOP;
  INSERT INTO supabase_migrations.schema_migrations(version,name,statements)
  SELECT * FROM jsonb_to_recordset(frozen_rows)
    AS frozen(version text,name text,statements text[])
  ON CONFLICT (version) DO NOTHING;
END $repair$;
SELECT version,name,cardinality(statements) AS statement_count
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261204013529','20261204013531') ORDER BY version;
COMMIT;
