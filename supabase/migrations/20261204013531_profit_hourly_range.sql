BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';

-- Do not overwrite any pre-existing overload or its grants.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_profit_hourly') THEN
    RAISE EXCEPTION 'get_profit_hourly already exists; capture its definition before proceeding';
  END IF;
END $$;

CREATE FUNCTION public.get_profit_hourly(p_day date)
RETURNS TABLE (hora timestamptz, num_ventas bigint, ingreso_bruto numeric, num_items numeric, ganancia numeric)
LANGUAGE sql STABLE SECURITY INVOKER
AS $hourly$
SELECT
  date_trunc('hour', v.created_at) AS hora,
  count(DISTINCT v.id) AS num_ventas,
  (sum(CASE WHEN vd.cantidad > 1000000 THEN 1.0 WHEN vd.cantidad <= 0 THEN 0.0 ELSE vd.cantidad END * COALESCE(vd.precio_venta, 0)))::numeric(20,4) AS ingreso_bruto,
  (sum(CASE WHEN vd.cantidad > 1000000 THEN 1.0 WHEN vd.cantidad <= 0 THEN 0.0 ELSE vd.cantidad END))::numeric(20,4) AS num_items,
  (sum(CASE WHEN vd.cantidad > 1000000 THEN 1.0 WHEN vd.cantidad <= 0 THEN 0.0 ELSE vd.cantidad END * (COALESCE(vd.precio_venta, 0) - COALESCE(p.costo, 0))))::numeric(20,4) AS ganancia
FROM public.ventas v
JOIN public.ventas_detalle vd ON vd.venta_id = v.id
LEFT JOIN public.productos p ON p.codigo_interno = vd.codigo_producto
WHERE v.status = 1
  -- Use the request's SQL timezone, just like the legacy offset-free hora bounds.
  AND v.created_at >= p_day::timestamptz
  AND v.created_at < (p_day + 1)::timestamptz
  AND EXISTS (
    SELECT 1 FROM public.ventas_detalle vd3
    WHERE vd3.venta_id = v.id
      AND NOT (vd3.codigo_producto = '01404' AND vd3.cantidad = 1)
  )
GROUP BY 1
ORDER BY 1;
$hourly$;

REVOKE ALL ON FUNCTION public.get_profit_hourly(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_profit_hourly(date) TO authenticated, service_role;
COMMENT ON FUNCTION public.get_profit_hourly(date) IS 'el-serrucho-go:profit_hourly_range:v1';
COMMIT;
