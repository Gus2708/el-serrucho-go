-- Lets the owner delete a scanned supplier invoice. Lines, extractions, revisions and staging rows
-- cascade. An invoice that already produced a purchase draft keeps its ON DELETE RESTRICT link.
-- Returns the storage paths the client may now remove.
CREATE FUNCTION facturas_privado.eliminar_factura_proveedor(p_factura_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_factura public.facturas_proveedores%ROWTYPE;
  v_paths   jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.is_privileged() OR NOT public.validate_session() THEN
    RAISE EXCEPTION 'no_autorizado' USING ERRCODE = '42501';
  END IF;

  -- Same per-invoice lock as the save, extraction and revision functions.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_factura_id::text, 0));

  SELECT * INTO v_factura FROM public.facturas_proveedores WHERE id = p_factura_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'factura_no_encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF v_factura.creado_por <> v_uid THEN
    RAISE EXCEPTION 'no_autorizado' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.facturas_proveedores_compras WHERE factura_id = p_factura_id) THEN
    RAISE EXCEPTION 'factura_con_compra' USING ERRCODE = 'PL409';
  END IF;
  -- A reading older than 10 minutes is abandoned and does not block the delete.
  IF EXISTS (
    SELECT 1 FROM public.facturas_proveedores_extracciones
     WHERE factura_id = p_factura_id AND estado = 'procesando' AND iniciado_en > now() - interval '10 minutes'
  ) THEN
    RAISE EXCEPTION 'extraccion_en_curso' USING ERRCODE = 'PX409';
  END IF;

  SELECT COALESCE(jsonb_agg(DISTINCT d.path), '[]'::jsonb) INTO v_paths
    FROM (
      SELECT v_factura.documento_path AS path
      UNION ALL
      SELECT documento_path FROM public.facturas_proveedores_extracciones WHERE factura_id = p_factura_id
    ) AS d
   WHERE d.path IS NOT NULL;

  DELETE FROM public.facturas_proveedores WHERE id = p_factura_id;

  RETURN v_paths;
END;
$$;

REVOKE ALL ON FUNCTION facturas_privado.eliminar_factura_proveedor(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION facturas_privado.eliminar_factura_proveedor(uuid) TO authenticated;

CREATE FUNCTION public.eliminar_factura_proveedor(p_factura_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT facturas_privado.eliminar_factura_proveedor(p_factura_id)
$$;

REVOKE ALL ON FUNCTION public.eliminar_factura_proveedor(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.eliminar_factura_proveedor(uuid) TO authenticated;
