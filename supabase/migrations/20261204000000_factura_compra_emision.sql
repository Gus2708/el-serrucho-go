-- Invoice-linked purchases can now be emitted like manual ones (owner decision, 2026-12-04).
-- Draft edits, emission and every backend (service_role) write follow the same rules as any
-- purchase. The one guard left: an app user cannot touch a linked purchase that is already
-- emitted unless the backend marked it as failed, so it cannot be registered in Hybrid twice.
-- DELETE stays blocked by the binding's RESTRICT foreign key; TRUNCATE triggers are unchanged.

CREATE OR REPLACE FUNCTION facturas_privado.proteger_compra_vinculada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(nullif(current_setting('role'), 'none'), nullif(current_setting('request.jwt.claim.role', true), '')) = 'authenticated'
     AND OLD.status = 'emitido'
     AND OLD.backend_status IS DISTINCT FROM 'error'
     AND EXISTS (SELECT 1 FROM public.facturas_proveedores_compras WHERE compra_id = OLD.id) THEN
    RAISE EXCEPTION 'compra_factura_bloqueada' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION facturas_privado.proteger_items_compra_vinculada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_antes   bigint;
  v_despues bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_antes := OLD.compra_id; END IF;
  IF TG_OP <> 'DELETE' THEN v_despues := NEW.compra_id; END IF;

  IF coalesce(nullif(current_setting('role'), 'none'), nullif(current_setting('request.jwt.claim.role', true), '')) = 'authenticated'
     AND EXISTS (
       SELECT 1 FROM public.facturas_proveedores_compras b
         JOIN public.compras_app c ON c.id = b.compra_id
        WHERE c.id IN (v_antes, v_despues)
          AND c.status = 'emitido' AND c.backend_status IS DISTINCT FROM 'error'
     ) THEN
    RAISE EXCEPTION 'compra_factura_bloqueada' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
