-- Expose Hybrid's referencia in productos_view.
-- public.productos.referencia already exists (text NOT NULL DEFAULT '') and the widget syncs it; only the view
-- lacked it. Empty string means "no reference". The SELECT is the live definition (captured 2026-11-28) with
-- referencia appended, because CREATE OR REPLACE VIEW can only add columns at the end. Grants are preserved.
-- productos_margen_negativo_view lists its columns explicitly and is intentionally left unchanged.

CREATE OR REPLACE VIEW public.productos_view
WITH (security_invoker = true) AS
 SELECT codigo_interno,
    descripcion,
    unidad,
    codigo_barras,
    costo,
    precio_venta,
    existencia,
    actualizado_en,
    descripcion ~ '^[.\s]+$'::text OR length(TRIM(BOTH FROM descripcion)) <= 2 OR descripcion IS NULL OR descripcion = ''::text AS es_placeholder,
    referencia
   FROM public.productos;
