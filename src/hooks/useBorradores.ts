import { useQuery, UseQueryResult } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { usePedido } from './usePedido';
import { buildItemRows, useCompra, type CompraDraftItem } from './useCompra';
import { fetchPedidoItemsForEdit } from './usePedidosHistory';
import { fetchCompraItemsForEdit } from './useComprasHistory';
import { isMissingDiscountColumnError, normalizarDescuentos } from '../lib/compraDescuentos';

/**
 * Borradores = "listas sin terminar". Son filas normales de pedidos_app /
 * compras_app con status='borrador': los listeners del backend filtran
 * status=eq.emitido, así que nunca llegan a HybridLite hasta que el usuario
 * retoma la lista y la emite (ver migración 039).
 */
export type BorradorTipo = 'pedido' | 'compra';

export interface BorradorResumen {
  id:             number;
  titulo:         string;
  contraparte:    string | null;   // cliente (pedido) o proveedor (compra)
  nota:           string | null;
  itemCount:      number;
  actualizadoEn:  string;
}

interface TipoConfig {
  tabla:       string;
  itemsTabla:  string;
  itemsFk:     string;
  nombreCol:   string;
}

const CONFIG: Record<BorradorTipo, TipoConfig> = {
  pedido: { tabla: 'pedidos_app', itemsTabla: 'pedidos_app_items', itemsFk: 'pedido_id', nombreCol: 'cliente_nombre' },
  compra: { tabla: 'compras_app', itemsTabla: 'compras_app_items', itemsFk: 'compra_id', nombreCol: 'proveedor_nombre' },
};

export function borradoresQueryKey(tipo: BorradorTipo): [string, BorradorTipo] {
  return ['borradores', tipo];
}

export function useBorradores(tipo: BorradorTipo): UseQueryResult<BorradorResumen[], Error> {
  return useQuery({
    queryKey:  borradoresQueryKey(tipo),
    queryFn:   () => fetchBorradores(tipo),
    staleTime: 30_000,
  });
}

async function fetchBorradores(tipo: BorradorTipo): Promise<BorradorResumen[]> {
  const { tabla, itemsTabla, itemsFk, nombreCol } = CONFIG[tipo];

  // Solo los propios: RLS deja LEER los de todos pero solo ESCRIBIR los tuyos,
  // así que listar ajenos sería ofrecer un botón que siempre falla.
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) return [];

  const { data, error } = await supabase
    .from(tabla)
    .select(`id, titulo, nota, actualizado_en, creado_en, ${nombreCol}`)
    .eq('status', 'borrador')
    .eq('creado_por', userId)
    .order('actualizado_en', { ascending: false, nullsFirst: false })
    .limit(50);

  if (error) throw error;

  const rows = data ?? [];
  const ids  = rows.map((r: any) => r.id);
  let countMap: Record<number, number> = {};

  if (ids.length > 0) {
    const { data: items, error: itemsError } = await supabase
      .from(itemsTabla)
      .select(itemsFk)
      .in(itemsFk, ids);

    if (itemsError) {
      console.warn('[useBorradores] no se pudo cargar item_count:', itemsError.message);
    } else if (items) {
      countMap = items.reduce((acc: Record<number, number>, item: any) => {
        const parentId = Number(item[itemsFk]);
        acc[parentId] = (acc[parentId] ?? 0) + 1;
        return acc;
      }, {});
    }
  }

  return rows.map((r: any) => ({
    id:            r.id,
    titulo:        r.titulo || 'Lista sin nombre',
    contraparte:   r[nombreCol] ?? null,
    nota:          r.nota,
    itemCount:     countMap[Number(r.id)] ?? 0,
    actualizadoEn: r.actualizado_en ?? r.creado_en,
  }));
}

/** Carga el borrador en el armador de pedidos y lo deja listo para continuar. */
export async function reanudarBorradorPedido(id: number): Promise<void> {
  const { data, error } = await supabase
    .from('pedidos_app')
    .select('id, titulo, cliente_codigo, cliente_nombre, nota')
    .eq('id', id)
    .single();

  if (error) throw error;

  const items = await fetchPedidoItemsForEdit(id);

  usePedido.getState().loadBorrador({
    borradorId:    data.id,
    titulo:        data.titulo ?? '',
    clienteCodigo: data.cliente_codigo,
    clienteNombre: data.cliente_nombre,
    nota:          data.nota ?? '',
    items,
  });
}

export interface ProductoApartado {
  readonly userId: string;
  readonly facturaId?: string;
  readonly titulo: string;
  readonly proveedorNombre: string | null;
  readonly numeroDocumento: string | null;
  readonly item: CompraDraftItem;
}

/**
 * Hybrid aborts a purchase when the supplier name differs from its directory. Returns the directory code and name of the
 * invoice's supplier, or nothing when it cannot be resolved (the draft then keeps the printed name).
 */
async function proveedorDeDirectorio(facturaId: string | undefined): Promise<{ proveedor_codigo?: string; proveedor_nombre?: string }> {
  if (!facturaId) return {};
  const factura = await supabase.from('facturas_proveedores').select('proveedor_codigo').eq('id', facturaId).maybeSingle();
  const codigo = factura.data?.proveedor_codigo as string | null | undefined;
  if (!codigo) return {};
  const directorio = await supabase.from('proveedores').select('nombre').eq('codigo', codigo).maybeSingle();
  const nombre = directorio.data?.nombre as string | null | undefined;
  return nombre ? { proveedor_codigo: codigo, proveedor_nombre: nombre } : {};
}

/**
 * Adds a product set aside from an invoice review to the user's separate purchase draft with this title,
 * creating the draft the first time. The draft is an ordinary unlinked purchase, emitted later on its own.
 * A code already in the draft gets a numeric suffix so both rows survive until the user scans the real one.
 */
export async function apartarEnBorrador({ userId, facturaId, titulo, proveedorNombre, numeroDocumento, item }: ProductoApartado): Promise<number> {
  const existente = await supabase
    .from('compras_app')
    .select('id')
    .eq('creado_por', userId)
    .eq('status', 'borrador')
    .eq('titulo', titulo)
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (existente.error) throw existente.error;

  let compraId = existente.data?.id as number | undefined;
  if (compraId === undefined) {
    const proveedor = await proveedorDeDirectorio(facturaId);
    const creada = await supabase
      .from('compras_app')
      .insert({ creado_por: userId, status: 'borrador', titulo, proveedor_nombre: proveedorNombre, ...proveedor, numero_documento: numeroDocumento })
      .select('id')
      .single();
    if (creada.error) throw creada.error;
    compraId = creada.data.id as number;
  }

  const usados = await supabase.from('compras_app_items').select('codigo_producto').eq('compra_id', compraId);
  if (usados.error) throw usados.error;
  const codigos = new Set((usados.data ?? []).map(row => row.codigo_producto as string));
  let codigo = item.codigo_producto;
  for (let n = 2; codigos.has(codigo); n++) codigo = `${item.codigo_producto}-${n}`;

  const insertado = await supabase.from('compras_app_items').insert(buildItemRows(compraId, [{ ...item, codigo_producto: codigo }], [], true));
  if (insertado.error) throw insertado.error;
  return compraId;
}

/**
 * Existing products show and send their saved catalog description, never the text read from an invoice photo.
 * Only new products keep the draft's description. If the catalog cannot be read the draft still opens as stored:
 * Hybrid looks existing products up by code and never rewrites their description.
 */
export async function conDescripcionDeCatalogo(items: CompraDraftItem[]): Promise<CompraDraftItem[]> {
  const codigos = [...new Set(items.filter(item => !item.es_nuevo).map(item => item.codigo_producto))];
  if (codigos.length === 0) return items;
  const { data, error } = await supabase.from('productos').select('codigo_interno, descripcion').in('codigo_interno', codigos);
  if (error || !data) {
    console.warn('[useBorradores] catalog descriptions unavailable:', error?.message);
    return items;
  }
  const catalogo = new Map(data.map(row => [row.codigo_interno as string, row.descripcion as string | null]));
  return items.map(item => {
    const guardada = item.es_nuevo ? null : catalogo.get(item.codigo_producto);
    return guardada ? { ...item, descripcion: guardada } : item;
  });
}

/** Carga el borrador en el armador de compras y lo deja listo para continuar. */
export async function reanudarBorradorCompra(id: number): Promise<void> {
  const baseCols = 'id, titulo, proveedor_codigo, proveedor_nombre, nota, numero_documento, status';
  const primary = await supabase
    .from('compras_app')
    .select(`${baseCols}, descuentos_generales`)
    .eq('id', id)
    .single();

  let data: {
    id: number;
    titulo: string | null;
    proveedor_codigo: string | null;
    proveedor_nombre: string | null;
    nota: string | null;
    numero_documento: string | null;
    status?: string;
    descuentos_generales?: unknown;
  } | null = primary.data;
  let error = primary.error;

  if (error && isMissingDiscountColumnError(error)) {
    const fallback = await supabase
      .from('compras_app')
      .select(baseCols)
      .eq('id', id)
      .single();
    data = fallback.data;
    error = fallback.error;
  }

  if (error || !data) throw error ?? new Error('Borrador no encontrado.');
  // Reloading an emitted purchase into the builder would let it be registered twice.
  if (data.status === 'emitido') throw new Error('Esta compra ya fue emitida. Revísala en Historial.');

  const items = await conDescripcionDeCatalogo(await fetchCompraItemsForEdit(id));
  const { data: binding, error: bindingError } = await supabase
    .from('facturas_proveedores_compras')
    .select('factura_id')
    .eq('compra_id', id)
    .maybeSingle();

  if (bindingError) throw bindingError;

  useCompra.getState().loadBorrador({
    borradorId:          data.id,
    titulo:              data.titulo ?? '',
    proveedorCodigo:     data.proveedor_codigo,
    proveedorNombre:     data.proveedor_nombre,
    nota:                data.nota ?? '',
    numeroDocumento:     data.numero_documento ?? '',
    descuentosGenerales: normalizarDescuentos(data.descuentos_generales),
    items,
    facturaVinculada:    binding !== null,
  });
}

/**
 * Descarta un borrador. Los items caen solos por ON DELETE CASCADE. El guard
 * status='borrador' evita que un id equivocado borre un pedido/compra ya
 * emitido, que es historial del write-back.
 */
export async function eliminarBorrador(tipo: BorradorTipo, id: number): Promise<void> {
  const { error } = await supabase
    .from(CONFIG[tipo].tabla)
    .delete()
    .eq('id', id)
    .eq('status', 'borrador');

  if (error) throw error;
}
