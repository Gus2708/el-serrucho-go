import { parseFacturaExtraction, type FacturaExtraccionPayload } from '../../../src/lib/facturaExtractionContract.ts';
import {
  calcularRevision,
  resolverFactura,
  resolverPrecioVenta,
  validarContenidoRevision,
  type RevisionContenido,
} from '../../../src/lib/facturaRevision.ts';
import { addDecimal, isZeroDecimal, parseDecimal, toDecimalString } from '../../../src/lib/facturaDecimal.ts';

interface HandlerConfig {
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly supabaseServiceRoleKey: string;
}

interface HandlerDependencies {
  readonly config?: Partial<HandlerConfig>;
  readonly fetchFn?: typeof fetch;
}

interface StoredExtraction {
  readonly id: string;
  readonly factura_id: string;
  readonly estado: string;
  readonly factura_version: number;
  readonly documento_sha256: string | null;
  readonly resultado: unknown;
}

interface StoredRevision {
  readonly revision: number;
  readonly factura_version: number;
  readonly extraccion_id: string | null;
  readonly documento_sha256: string | null;
  readonly contenido: unknown;
  readonly fingerprint: string;
  readonly aprobado_por: string | null;
  readonly aprobado_en: string | null;
  readonly facturas_proveedores_extracciones: StoredExtraction | null;
}

interface StoredInvoice {
  readonly id: string;
  readonly version: number;
  readonly documento_sha256: string | null;
  readonly proveedor_codigo: string | null;
  readonly facturas_proveedores_revisiones: readonly StoredRevision[] | null;
}

interface DraftItem {
  readonly codigo_producto: string;
  readonly descripcion: string;
  readonly cantidad: string;
  readonly costo: string;
  readonly precio: string;
  readonly referencia: string | null;
  readonly es_nuevo: boolean;
}

interface DraftPayload {
  readonly header: {
    readonly proveedor_codigo: string | null;
    readonly proveedor_nombre: string | null;
    readonly numero_documento: string | null;
    readonly nota: string | null;
    readonly titulo: string;
  };
  readonly items: readonly DraftItem[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_REGEX = /^[0-9a-f]{64}$/;
const MAX_REQUEST_BODY_BYTES = 4 * 1024;
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const UNAVAILABLE_BODY = JSON.stringify({ error: { code: 'fuente_no_disponible', message: 'Fuente aprobada no disponible' } });

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, ...NO_STORE_HEADERS, 'Content-Type': 'application/json' },
  });
}

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function resolveEnv(key: string): string {
  try {
    const denoEnv = (globalThis as any).Deno?.env?.get;
    if (typeof denoEnv === 'function') return denoEnv(key) || '';
    if (typeof process !== 'undefined' && process?.env) return process.env[key] || '';
  } catch {
    // Ignore environment lookup failures.
  }
  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function boundedBody(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

type DraftResult = { readonly payload: DraftPayload } | { readonly problem: string };
type ReviewedLine = ReturnType<typeof resolverFactura>['lineas'][number];

const MAX_LISTED = 6;

/** How the user can find the line on screen: sheet, printed code and description. */
function lineLabel(line: ReviewedLine | undefined): string {
  if (!line) return 'Un renglón';
  const sheet = line.hoja ? `Hoja ${line.hoja} · ` : '';
  const code = line.campos.codigoProveedor.valor ? `Cód. ${line.campos.codigoProveedor.valor} ` : '';
  return `${sheet}${code}${line.campos.descripcion.valor ?? 'Sin descripción'}`;
}

function bulletList(entries: readonly string[]): string {
  const rest = entries.length - MAX_LISTED;
  const shown = entries.slice(0, MAX_LISTED).map(entry => `• ${entry}`);
  return (rest > 0 ? [...shown, `• y ${rest} más`] : shown).join('\n');
}

function buildDraft(invoice: StoredInvoice, revision: StoredRevision, extraction: FacturaExtraccionPayload, contenido: RevisionContenido): DraftResult {
  const calculation = calcularRevision({ extraccion: extraction, contenido });
  if (!calculation.sinBloqueos) {
    return { problem: 'La revisión todavía tiene datos pendientes. Vuelve a Productos, completa los renglones marcados y confirma otra vez.' };
  }

  const effective = resolverFactura(extraction, contenido);
  const bySku = new Map<string, DraftItem>();
  const variants = new Map<string, Map<string, string[]>>();
  const problems: string[] = [];
  for (const line of calculation.lineas) {
    const reviewedLine = contenido.lineas.find(row => row.lineaId === line.lineaId);
    const effectiveLine = effective.lineas.find(row => row.lineaId === line.lineaId);
    const label = lineLabel(effectiveLine);
    const isNew = line.decisionAsociacion.tipo === 'producto_nuevo';
    const capturedCode = reviewedLine?.codigoBarras.codigoEscaneado;
    if (isNew && (!capturedCode || !/^[A-Za-z0-9._/-]{1,80}$/.test(capturedCode))) {
      problems.push(`${label}: es nuevo y le falta un código de barras válido. Escanéalo o apártalo.`);
      continue;
    }
    const sku = isNew ? capturedCode : line.decisionAsociacion.codigoInterno;
    const reference = isNew ? effectiveLine?.campos.codigoProveedor.valor ?? null : null;
    if (reference !== null && (reference.length > 100 || reference !== reference.trim())) {
      problems.push(`${label}: corrige el código impreso (sin espacios al inicio o al final, máximo 100 caracteres).`);
      continue;
    }
    if (!sku || line.cantidadStock === null || line.costoNetoUnitarioStock === null || line.descripcion === null || line.descripcion.trim() === '') {
      problems.push(`${label}: falta el producto, la cantidad, el costo o la descripción.`);
      continue;
    }
    const resolvedPrice = resolverPrecioVenta({
      tipoDocumento: contenido.cabecera.tipoDocumento ?? null,
      costoNetoUnitario: line.costoNetoUnitarioStock,
      tasaIva: line.tasaIva,
      precioVenta: revision.contenido && isRecord(revision.contenido)
        ? (Array.isArray(revision.contenido.lineas)
          ? (revision.contenido.lineas.find(row => isRecord(row) && row.lineaId === line.lineaId) as Record<string, unknown> | undefined)?.precioVenta as string | undefined ?? null
          : null)
        : null,
    });
    if (!resolvedPrice) {
      problems.push(`${label}: falta el precio de venta.`);
      continue;
    }
    const parsedQuantity = parseDecimal(line.cantidadStock);
    const parsedCost = parseDecimal(line.costoNetoUnitarioStock);
    const parsedPrice = parseDecimal(resolvedPrice.valor);
    if (!parsedQuantity || parsedQuantity.neg || isZeroDecimal(parsedQuantity) || !parsedCost || parsedCost.neg || isZeroDecimal(parsedCost) || !parsedPrice || parsedPrice.neg || isZeroDecimal(parsedPrice)) {
      problems.push(`${label}: la cantidad, el costo y el precio de venta deben ser mayores que cero.`);
      continue;
    }

    const item: DraftItem = {
      codigo_producto: sku,
      descripcion: line.descripcion,
      cantidad: toDecimalString(parsedQuantity),
      costo: toDecimalString(parsedCost),
      precio: toDecimalString(parsedPrice),
      referencia: reference,
      es_nuevo: isNew,
    };
    // Lines of one product can only be added together when everything but the quantity matches.
    const variant = JSON.stringify([item.es_nuevo, item.referencia, item.descripcion, item.costo, item.precio]);
    const known = variants.get(sku) ?? new Map<string, string[]>();
    variants.set(sku, known);
    known.set(variant, [...(known.get(variant) ?? []), `${label} (costo $${item.costo}, venta $${item.precio})`]);

    const current = bySku.get(sku);
    if (!current) {
      bySku.set(sku, item);
      continue;
    }
    const priorQuantity = parseDecimal(current.cantidad);
    if (priorQuantity) bySku.set(sku, { ...current, cantidad: toDecimalString(addDecimal(priorQuantity, parsedQuantity)) });
  }

  const conflicts = [...variants]
    .filter(([, known]) => known.size > 1)
    .map(([sku, known]) => `Hay renglones distintos asignados al mismo producto (${sku}):\n${bulletList([...known.values()].flat())}\nDeja en ese producto solo los que correspondan y cambia los demás. Si de verdad es el mismo, iguala descripción, costo y precio de venta.`);
  const blocks = problems.length > 0 ? [...conflicts, bulletList(problems)] : conflicts;
  if (blocks.length > 0) return { problem: blocks.join('\n\n') };

  if (bySku.size === 0) return { problem: 'No queda ningún producto para crear la compra: todos los renglones están quitados o apartados.' };
  const header = effective.campos;
  const providerName = header.proveedorNombre.valor ?? null;
  const documentNumber = header.numeroDocumento.valor ?? null;
  return {
    payload: {
      header: {
        proveedor_codigo: invoice.proveedor_codigo,
        proveedor_nombre: providerName,
        numero_documento: documentNumber,
        nota: null,
        titulo: documentNumber ? `Factura ${documentNumber}` : `Factura ${invoice.id}`,
      },
      items: [...bySku.values()],
    },
  };
}

/** Draft-time collision check only; execution must recheck identity before creating products. Returns the problem, or null. */
async function newCodesProblem(payload: DraftPayload, supabaseUrl: string, userJwt: string, anonKey: string, fetchFn: typeof fetch): Promise<string | null> {
  const newItems = payload.items.filter(item => item.es_nuevo);
  if (newItems.length > 200) return 'Hay más de 200 productos nuevos. Divide la compra en dos.';
  const deadline = AbortSignal.timeout(15000);
  for (const item of newItems) {
    const unverified = `No se pudo comprobar en el inventario el código nuevo ${item.codigo_producto} (${item.descripcion}). Inténtalo otra vez.`;
    for (const field of ['codigo_interno', 'codigo_barras', 'referencia']) {
      const query = new URLSearchParams({ select: 'codigo_interno', [field]: `eq.${item.codigo_producto}`, limit: '1' });
      try {
        const response = await fetchFn(`${supabaseUrl}/rest/v1/productos_view?${query}`, {
          headers: { Authorization: `Bearer ${userJwt}`, apikey: anonKey, Prefer: 'count=exact' },
          signal: deadline,
        });
        if (response.status !== 200) return unverified;
        const rows: unknown = await response.json();
        if (!Array.isArray(rows)) return unverified;
        if (rows.length > 0) {
          return `El código ${item.codigo_producto} (${item.descripcion}) ya existe en el inventario. Elige ese producto en lugar de crearlo como nuevo.`;
        }
        if (response.headers.get('content-range') !== '*/0') return unverified;
      } catch {
        return unverified;
      }
    }
  }
  return null;
}

/**
 * Hybrid aborts a purchase when the supplier name differs from its directory, and existing products keep
 * their inventory description. Rows missing from either source keep the invoice text; a failed read returns null.
 */
async function withCatalogTexts(payload: DraftPayload, supabaseUrl: string, userJwt: string, anonKey: string, fetchFn: typeof fetch): Promise<DraftPayload | null> {
  const read = async (table: string, params: Record<string, string>): Promise<Record<string, unknown>[]> => {
    const response = await fetchFn(`${supabaseUrl}/rest/v1/${table}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${userJwt}`, apikey: anonKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`read ${table}`);
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error(`read ${table}`);
    return rows.filter(isRecord);
  };
  try {
    const { proveedor_codigo: supplier } = payload.header;
    const suppliers = supplier ? await read('proveedores', { select: 'nombre', codigo: `eq.${supplier}`, limit: '1' }) : [];
    const supplierName = typeof suppliers[0]?.nombre === 'string' && suppliers[0].nombre ? suppliers[0].nombre : payload.header.proveedor_nombre;
    const codes = payload.items.filter(item => !item.es_nuevo).map(item => `"${item.codigo_producto.replace(/["\\]/g, '\\$&')}"`);
    const products = codes.length ? await read('productos_view', { select: 'codigo_interno,descripcion', codigo_interno: `in.(${codes.join(',')})` }) : [];
    const descriptions = new Map(products.map(row => [row.codigo_interno, row.descripcion]));
    return {
      header: { ...payload.header, proveedor_nombre: supplierName },
      items: payload.items.map(item => {
        const description = descriptions.get(item.codigo_producto);
        return !item.es_nuevo && typeof description === 'string' && description ? { ...item, descripcion: description } : item;
      }),
    };
  } catch {
    return null;
  }
}

export async function handleFacturaMaterializationRequest(request: Request, deps: HandlerDependencies = {}): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 200, headers: { ...CORS_HEADERS, ...NO_STORE_HEADERS } });
  if (request.method !== 'POST') return errorResponse('method_not_allowed', 'Método no permitido', 405);
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number.parseInt(contentLength, 10) > MAX_REQUEST_BODY_BYTES) return errorResponse('bad_request', 'Cuerpo excede el tamaño permitido', 400);
  const bodyText = await boundedBody(request);
  if (!bodyText) return errorResponse('bad_request', 'Cuerpo inválido o excede el límite permitido', 400);

  let body: unknown;
  try { body = JSON.parse(bodyText); } catch { return errorResponse('bad_request', 'El cuerpo debe ser JSON válido', 400); }
  if (!isRecord(body) || Object.keys(body).length !== 4 || !['facturaId', 'revision', 'fingerprint', 'versionEsperada'].every(key => key in body)) {
    return errorResponse('bad_request', 'El cuerpo contiene claves no permitidas o incompletas', 400);
  }
  if (typeof body.facturaId !== 'string' || !UUID_REGEX.test(body.facturaId)
      || !validPositiveInteger(body.revision)
      || typeof body.fingerprint !== 'string' || !SHA256_REGEX.test(body.fingerprint)
      || !validPositiveInteger(body.versionEsperada)) {
    return errorResponse('bad_request', 'Identidad de revisión inválida', 400);
  }

  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ') || !authorization.slice(7).trim()) return errorResponse('unauthorized', 'Cabecera Authorization Bearer requerida', 401);
  const userJwt = authorization.slice(7).trim();
  const supabaseUrl = (deps.config?.supabaseUrl || resolveEnv('SUPABASE_URL')).trim().replace(/\/$/, '');
  const anonKey = (deps.config?.supabaseAnonKey || resolveEnv('SUPABASE_ANON_KEY')).trim();
  const serviceKey = (deps.config?.supabaseServiceRoleKey || resolveEnv('SUPABASE_SERVICE_ROLE_KEY')).trim();
  if (!supabaseUrl || !anonKey || !serviceKey) return errorResponse('server_configuration_error', 'Configuración del servidor incompleta', 500);

  const fetchFn = deps.fetchFn || fetch;
  let userId: string;
  try {
    const auth = await fetchFn(`${supabaseUrl}/auth/v1/user`, { headers: { Authorization: `Bearer ${userJwt}`, apikey: anonKey } });
    if (!auth.ok) return errorResponse('unauthorized', 'Sesión no válida o expirada', 401);
    const data: unknown = await auth.json();
    if (!isRecord(data) || typeof data.id !== 'string' || !UUID_REGEX.test(data.id) || data.role === 'service_role') return errorResponse('unauthorized', 'Identidad de usuario no válida', 401);
    userId = data.id.toLowerCase();
  } catch {
    return errorResponse('unauthorized', 'No se pudo verificar la identidad', 401);
  }

  const facturaId = body.facturaId.toLowerCase();
  const select = 'id,version,documento_sha256,proveedor_codigo,facturas_proveedores_revisiones(revision,factura_version,extraccion_id,documento_sha256,contenido,fingerprint,aprobado_por,aprobado_en,facturas_proveedores_extracciones(id,factura_id,estado,factura_version,documento_sha256,resultado))';
  const query = new URLSearchParams({ id: `eq.${facturaId}`, select, 'facturas_proveedores_revisiones.order': 'revision.desc', 'facturas_proveedores_revisiones.limit': '1' });
  let rows: unknown;
  try {
    const source = await fetchFn(`${supabaseUrl}/rest/v1/facturas_proveedores?${query}`, {
      headers: { Authorization: `Bearer ${userJwt}`, apikey: anonKey, Accept: 'application/json' },
    });
    if (!source.ok) return errorResponse('error_servidor', 'No se pudo leer la fuente aprobada', 500);
    rows = await source.json();
  } catch {
    return errorResponse('error_servidor', 'No se pudo leer la fuente aprobada', 500);
  }
  if (!Array.isArray(rows) || rows.length === 0) return new Response(UNAVAILABLE_BODY, { status: 404, headers: { ...CORS_HEADERS, ...NO_STORE_HEADERS, 'Content-Type': 'application/json' } });
  const invoice = rows[0] as StoredInvoice;
  const latest = invoice.facturas_proveedores_revisiones?.[0];
  if (!isRecord(invoice) || invoice.id !== facturaId || !latest) return new Response(UNAVAILABLE_BODY, { status: 404, headers: { ...CORS_HEADERS, ...NO_STORE_HEADERS, 'Content-Type': 'application/json' } });
  if (latest.revision !== body.revision) return errorResponse('revision_obsoleta', 'La revisión solicitada ya no es la última', 409);
  if (latest.aprobado_por !== userId || !latest.aprobado_en) return errorResponse('revision_no_aprobada', 'La última revisión no está aprobada por esta cuenta', 409);
  if (latest.fingerprint !== body.fingerprint) return errorResponse('fingerprint_no_coincide', 'La huella de revisión no coincide', 409);
  if (invoice.version !== body.versionEsperada || latest.factura_version !== invoice.version || latest.documento_sha256 !== invoice.documento_sha256) return errorResponse('version_obsoleta', 'La versión o el documento cambió', 409);

  const storedExtraction = latest.facturas_proveedores_extracciones;
  if (!storedExtraction || storedExtraction.id !== latest.extraccion_id || storedExtraction.factura_id !== facturaId
      || storedExtraction.estado !== 'completado' || storedExtraction.factura_version !== invoice.version
      || storedExtraction.documento_sha256 !== invoice.documento_sha256) return errorResponse('fuente_inconsistente', 'La extracción no coincide con la revisión', 422);
  const parsedExtraction = parseFacturaExtraction(storedExtraction.resultado);
  if (!parsedExtraction.ok) return errorResponse('fuente_inconsistente', 'La extracción almacenada no es válida', 422);
  const validated = validarContenidoRevision(latest.contenido, parsedExtraction.data);
  if (!validated.ok) return errorResponse('fuente_inconsistente', 'La revisión almacenada no es válida', 422);
  const draft = buildDraft(invoice, latest, parsedExtraction.data, validated.contenido);
  if ('problem' in draft) return errorResponse('revision_bloqueada', draft.problem, 409);
  const { payload } = draft;

  const codesProblem = await newCodesProblem(payload, supabaseUrl, userJwt, anonKey, fetchFn);
  if (codesProblem) return errorResponse('codigo_nuevo_no_verificado', codesProblem, 409);

  const catalogPayload = await withCatalogTexts(payload, supabaseUrl, userJwt, anonKey, fetchFn);
  if (!catalogPayload) return errorResponse('error_servidor', 'No se pudo leer el directorio de proveedores o el catálogo', 500);

  const token = crypto.randomUUID();
  const registerStage = (draft: DraftPayload): Promise<Response> => fetchFn(`${supabaseUrl}/rest/v1/rpc/registrar_stage_compra_factura`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_token: token,
      p_factura_id: facturaId,
      p_revision: latest.revision,
      p_fingerprint: latest.fingerprint,
      p_factura_version: invoice.version,
      p_documento_sha256: invoice.documento_sha256,
      p_owner_id: userId,
      p_payload: draft,
    }),
  });
  let stage: Response;
  try {
    stage = await registerStage(catalogPayload);
    // A revision staged earlier with invoice texts rejects different content; resend them so its replay still works.
    if (!stage.ok) stage = await registerStage(payload);
    if (!stage.ok) return errorResponse('error_servidor', 'No se pudo preparar el material para la compra', 500);
  } catch {
    return errorResponse('error_servidor', 'No se pudo preparar el material para la compra', 500);
  }
  const stagedToken: unknown = await stage.json().catch(() => null);
  if (typeof stagedToken !== 'string' || !UUID_REGEX.test(stagedToken)) return errorResponse('error_servidor', 'Preparación de compra inválida', 500);

  try {
    const result = await fetchFn(`${supabaseUrl}/rest/v1/rpc/materializar_compra_factura`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userJwt}`, apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_factura_id: facturaId,
        p_revision: latest.revision,
        p_fingerprint: latest.fingerprint,
        p_factura_version: invoice.version,
        p_token: stagedToken,
      }),
    });
    if (!result.ok) return errorResponse(result.status === 401 || result.status === 403 ? 'no_autorizado' : 'no_se_pudo_materializar', 'No se pudo crear la compra vinculada', result.status === 401 || result.status === 403 ? result.status : 409);
    const materialized: unknown = await result.json();
    if (!isRecord(materialized) || materialized.factura_id !== facturaId || !Number.isSafeInteger(materialized.compra_id)) return errorResponse('error_servidor', 'Respuesta de materialización inválida', 500);
    return jsonResponse({ facturaId, compraId: materialized.compra_id, revision: latest.revision, replay: materialized.replay === true });
  } catch {
    return errorResponse('error_servidor', 'No se pudo completar la compra vinculada', 500);
  }
}
