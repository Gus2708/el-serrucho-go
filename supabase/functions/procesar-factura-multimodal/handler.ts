import {
  executeOpenRouterExtraction,
  type SafeExtractionMetadata,
} from './openrouter.ts';
import {
  parseFacturaExtraction,
  type FacturaExtraccionPayload,
} from '../../../src/lib/facturaExtractionContract.ts';
import {
  validateDocumentBytes,
  bytesToHex,
  MAX_DOCUMENT_BYTES,
  type DocumentValidation,
} from '../../../src/lib/facturaDocumento.ts';
import { extraerPaginasJpeg, unirExtracciones } from '../../../src/lib/facturaPaginasExtraccion.ts';

export interface HandlerConfig {
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly supabaseServiceRoleKey: string;
  readonly openRouterApiKey: string;
}

export interface HandlerDependencies {
  readonly config?: Partial<HandlerConfig>;
  readonly fetchFn?: typeof fetch;
  readonly validateDocument?: (bytes: Uint8Array) => DocumentValidation;
  readonly parseContract?: (raw: unknown) => {
    readonly ok: true;
    readonly data: FacturaExtraccionPayload;
  } | {
    readonly ok: false;
    readonly error: { readonly code: string; readonly message: string };
  };
  readonly signal?: AbortSignal;
}

const SHEET_CONCURRENCY = 4;

type SheetOutcome = Awaited<ReturnType<typeof executeOpenRouterExtraction<FacturaExtraccionPayload>>>;

function sumUsage(values: readonly (number | null)[]): number | null {
  return values.some((value) => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

/** Reads the sheets in small parallel batches; the first failure fails the whole invoice. */
async function extractSheets(
  sheets: readonly Uint8Array[],
  extract: (sheet: Uint8Array) => Promise<SheetOutcome>,
  parseMerged: typeof parseFacturaExtraction,
): Promise<SheetOutcome> {
  const parts: Extract<SheetOutcome, { ok: true }>[] = [];
  for (let start = 0; start < sheets.length; start += SHEET_CONCURRENCY) {
    const outcomes = await Promise.all(sheets.slice(start, start + SHEET_CONCURRENCY).map(extract));
    for (const outcome of outcomes) {
      if (!outcome.ok) return outcome;
      parts.push(outcome);
    }
  }

  const merged = parseMerged(unirExtracciones(parts.map((part) => part.data)));
  if (!merged.ok) {
    return { ok: false, error: { code: 'contract_violation', message: merged.error.message } };
  }
  const cost = sumUsage(parts.map((part) => part.metadata.costUsd));
  return {
    ok: true,
    data: merged.data,
    metadata: {
      ...parts[0].metadata,
      costUsd: cost === null ? null : Number(cost.toFixed(10)),
      tokens: {
        prompt: sumUsage(parts.map((part) => part.metadata.tokens.prompt)),
        completion: sumUsage(parts.map((part) => part.metadata.tokens.completion)),
        total: sumUsage(parts.map((part) => part.metadata.tokens.total)),
      },
    },
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REQUEST_BODY_BYTES = 16 * 1024; // 16 KB

function formatDecimal(value: number): string {
  const decimal = String(value);
  const exponentIndex = decimal.indexOf('e');
  let plainDecimal = decimal;
  if (exponentIndex !== -1) {
    const coefficient = decimal.slice(0, exponentIndex);
    const exponent = Number(decimal.slice(exponentIndex + 1));
    const pointIndex = coefficient.indexOf('.');
    const digits = coefficient.replace('.', '');
    const pointPosition = (pointIndex === -1 ? coefficient.length : pointIndex) + exponent;

    if (pointPosition <= 0) plainDecimal = `0.${'0'.repeat(-pointPosition)}${digits}`;
    else if (pointPosition >= digits.length) plainDecimal = `${digits}${'0'.repeat(pointPosition - digits.length)}`;
    else plainDecimal = `${digits.slice(0, pointPosition)}.${digits.slice(pointPosition)}`;
  }

  const plainPointIndex = plainDecimal.indexOf('.');
  if (plainPointIndex === -1) return `${plainDecimal}.000000`;
  return `${plainDecimal.slice(0, plainPointIndex + 1)}${plainDecimal.slice(plainPointIndex + 1).padEnd(6, '0')}`;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

function createErrorResponse(
  code: string,
  message: string,
  status = 400,
  extra: Record<string, unknown> = {}
): Response {
  return createJsonResponse(
    {
      error: { code, message },
      ...extra,
    },
    status
  );
}

function resolveEnv(key: string): string {
  try {
    const denoEnv = (globalThis as any).Deno?.env?.get;
    if (typeof denoEnv === 'function') {
      return (globalThis as any).Deno.env.get(key) || '';
    }
    if (typeof process !== 'undefined' && process?.env) {
      return process.env[key] || '';
    }
  } catch {
    // Ignore environment lookup failures
  }
  return '';
}

export async function handleFacturaExtractionRequest(
  request: Request,
  deps: HandlerDependencies = {}
): Promise<Response> {
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 200,
      headers: CORS_HEADERS,
    });
  }

  if (method !== 'POST') {
    return new Response(JSON.stringify({ error: { code: 'method_not_allowed', message: 'Método no permitido' } }), {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'application/json',
        Allow: 'POST, OPTIONS',
      },
    });
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const len = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(len) && len > MAX_REQUEST_BODY_BYTES) {
      return createErrorResponse('bad_request', 'Cuerpo de la solicitud excede el tamaño permitido', 400);
    }
  }

  let bodyText = '';
  try {
    bodyText = await request.text();
  } catch {
    return createErrorResponse('bad_request', 'No se pudo leer el cuerpo de la solicitud', 400);
  }

  if (!bodyText || new TextEncoder().encode(bodyText).byteLength > MAX_REQUEST_BODY_BYTES) {
    return createErrorResponse('bad_request', 'Cuerpo de solicitud inválido o excede el límite de tamaño', 400);
  }

  let body: any;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return createErrorResponse('bad_request', 'El cuerpo debe ser un JSON válido', 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return createErrorResponse('bad_request', 'El cuerpo debe ser un objeto JSON', 400);
  }

  const keys = Object.keys(body);
  if (
    keys.length !== 3 ||
    !keys.includes('facturaId') ||
    !keys.includes('solicitudId') ||
    !keys.includes('versionEsperada')
  ) {
    return createErrorResponse('bad_request', 'El cuerpo contiene claves no permitidas o incompletas', 400);
  }

  const { facturaId, solicitudId, versionEsperada } = body;
  if (typeof facturaId !== 'string' || !UUID_REGEX.test(facturaId)) {
    return createErrorResponse('bad_request', 'facturaId debe ser un UUID válido', 400);
  }
  if (typeof solicitudId !== 'string' || !UUID_REGEX.test(solicitudId)) {
    return createErrorResponse('bad_request', 'solicitudId debe ser un UUID válido', 400);
  }
  if (
    typeof versionEsperada !== 'number' ||
    !Number.isSafeInteger(versionEsperada) ||
    versionEsperada < 1
  ) {
    return createErrorResponse('bad_request', 'versionEsperada debe ser un entero positivo', 400);
  }

  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return createErrorResponse('unauthorized', 'Cabecera Authorization Bearer requerida', 401);
  }
  const userJwt = authHeader.slice(7).trim();
  if (!userJwt) {
    return createErrorResponse('unauthorized', 'Token de autorización vacío', 401);
  }

  const supabaseUrl = (deps.config?.supabaseUrl || resolveEnv('SUPABASE_URL')).trim();
  const supabaseAnonKey = (deps.config?.supabaseAnonKey || resolveEnv('SUPABASE_ANON_KEY')).trim();
  const supabaseServiceRoleKey = (
    deps.config?.supabaseServiceRoleKey || resolveEnv('SUPABASE_SERVICE_ROLE_KEY')
  ).trim();
  const openRouterApiKey = (deps.config?.openRouterApiKey || resolveEnv('OPENROUTER_API_KEY')).trim();

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey || !openRouterApiKey) {
    return createErrorResponse('server_configuration_error', 'Configuración del servidor incompleta', 500);
  }

  const fetchFn = deps.fetchFn || fetch;

  let authUser: { id: string; role?: string };
  try {
    const authRes = await fetchFn(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${userJwt}`,
        apikey: supabaseAnonKey,
      },
    });
    if (!authRes.ok) {
      return createErrorResponse('unauthorized', 'Sesión no válida o expirada', 401);
    }
    const authJson = await authRes.json();
    if (!authJson || typeof authJson !== 'object' || !authJson.id || !UUID_REGEX.test(authJson.id)) {
      return createErrorResponse('unauthorized', 'Identidad de usuario no válida', 401);
    }
    if (authJson.role === 'service_role') {
      return createErrorResponse('unauthorized', 'Acceso denegado para credenciales de servicio', 403);
    }
    authUser = authJson;
  } catch {
    return createErrorResponse('unauthorized', 'Error al verificar la identidad del usuario', 401);
  }

  let reservationRes: Response;
  try {
    reservationRes = await fetchFn(`${supabaseUrl}/rest/v1/rpc/reservar_extraccion_factura`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${userJwt}`,
        apikey: supabaseAnonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_factura_id: facturaId,
        p_solicitud_id: solicitudId,
        p_version_esperada: versionEsperada,
      }),
    });
  } catch {
    return createErrorResponse('error_servidor', 'Error de comunicación al reservar la extracción', 500);
  }

  if (!reservationRes.ok) {
    let errBody: any = null;
    try {
      errBody = await reservationRes.json();
    } catch {
      // ignore
    }
    const errCode = errBody?.code || '';
    const errMessage = typeof errBody?.message === 'string' ? errBody.message : '';

    if (errCode === 'PX409' || errMessage.includes('extraccion_en_curso')) {
      return createErrorResponse('extraccion_en_curso', 'Ya existe una extracción en curso para esta factura', 409);
    }
    if (errCode === 'PV409' || errMessage.includes('version_obsoleta')) {
      return createErrorResponse('version_obsoleta', 'La versión de la factura es obsoleta', 409);
    }
    if (errCode === '42501' || errMessage.includes('no_autorizado')) {
      return createErrorResponse('no_autorizado', 'No tienes permiso para extraer esta factura', 403);
    }
    if (errCode === 'P0002' || errMessage.includes('factura_no_encontrada')) {
      return createErrorResponse('factura_no_encontrada', 'Factura no encontrada', 404);
    }
    if (errCode === '22023' || errMessage.includes('sin_documento_fuente')) {
      return createErrorResponse('sin_documento_fuente', 'La factura no tiene documento adjunto', 400);
    }
    return createErrorResponse('error_servidor', 'Error interno al reservar la extracción', 500);
  }

  let reservation: any;
  try {
    reservation = await reservationRes.json();
  } catch {
    return createErrorResponse('error_servidor', 'Respuesta de reserva inválida', 500);
  }

  if (reservation.replay === true) {
    return createJsonResponse(reservation, 200);
  }

  if (!reservation.ejecutar) {
    return createErrorResponse('error_servidor', 'La reserva no autorizó la ejecución', 500);
  }

  async function callCompletarRpc(params: {
    estado: 'completado' | 'fallido';
    resultado: unknown;
    errorCodigo: string | null;
    metadatos: Record<string, unknown> | null;
  }): Promise<{ ok: true; data: any } | { ok: false; status: number }> {
    try {
      const res = await fetchFn(`${supabaseUrl}/rest/v1/rpc/completar_extraccion_factura`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${supabaseServiceRoleKey}`,
          apikey: supabaseServiceRoleKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          p_factura_id: facturaId,
          p_solicitud_id: solicitudId,
          p_estado: params.estado,
          p_resultado: params.resultado,
          p_error_codigo: params.errorCodigo,
          p_metadatos: params.metadatos,
        }),
      });
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch {
      return { ok: false, status: 500 };
    }
  }

  const doc = reservation.documento;
  if (!doc || typeof doc !== 'object' || typeof doc.path !== 'string') {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'Metadatos de documento ausentes en la reserva', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  const pathRegex = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(pdf|jpg|png|webp)$/i;
  const pathMatch = pathRegex.exec(doc.path);

  if (
    !pathMatch ||
    pathMatch[1].toLowerCase() !== authUser.id.toLowerCase() ||
    pathMatch[2].toLowerCase() !== facturaId.toLowerCase()
  ) {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'Ruta de almacenamiento no autorizada o no conforme', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  let docRes: Response;
  try {
    const encodedPath = doc.path.split('/').map(encodeURIComponent).join('/');
    docRes = await fetchFn(`${supabaseUrl}/storage/v1/object/authenticated/facturas_proveedores/${encodedPath}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${userJwt}`,
        apikey: supabaseAnonKey,
      },
    });
  } catch {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'Error al descargar documento de almacenamiento', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  if (!docRes.ok) {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'No se pudo descargar el archivo de almacenamiento', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  let docArrayBuffer: ArrayBuffer;
  let docBytes: Uint8Array;
  try {
    docArrayBuffer = await docRes.arrayBuffer();
    docBytes = new Uint8Array(docArrayBuffer);
  } catch {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'Error al leer bytes del documento', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  if (docBytes.length === 0 || docBytes.length > MAX_DOCUMENT_BYTES || docBytes.length !== doc.bytes) {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'El tamaño de bytes no coincide con el registro', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  const validation = (deps.validateDocument || validateDocumentBytes)(docBytes);
  if (!validation.ok || validation.mime !== doc.mime) {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'Contenido o tipo MIME no coincide con el registro', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  const computedSha256 = bytesToHex(await crypto.subtle.digest('SHA-256', docArrayBuffer));
  if (computedSha256.toLowerCase() !== String(doc.sha256).toLowerCase()) {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'invalid_document', metadatos: null });
    return createErrorResponse('invalid_document', 'Integridad SHA-256 no coincide con el registro', 422, {
      extraccionId: reservation.extraccion_id,
    });
  }

  const activeSignal = deps.signal || request.signal;
  if (activeSignal?.aborted) {
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: 'aborted', metadatos: null });
    return createErrorResponse('aborted', 'La solicitud fue cancelada por el cliente', 499, {
      extraccionId: reservation.extraccion_id,
    });
  }

function sanitizeDecimalString(val: unknown, maxScale: number): unknown {
  if (val === null || val === undefined || typeof val !== 'string') return val;
  // Preserve already-valid canonical decimal strings verbatim (e.g. "100.0000").
  const alreadyValid = /^(\d+)(?:\.(\d+))?$/.exec(val);
  if (alreadyValid && (alreadyValid[2]?.replace(/0+$/, '').length ?? 0) <= maxScale) {
    return val;
  }
  let text = val.trim();
  if (text === '' || /^[-–—]+$/.test(text) || /^(n\/a|na|null|none|s\/n)$/i.test(text)) {
    return null;
  }
  text = text
    .replace(/^(?:usd|us\$|ves|bs\.?|eur|\$|€)\s*/i, '')
    .replace(/\s*(?:usd|us\$|ves|bs\.?|eur|\$|€|%)$/i, '')
    .replace(/^[+-]\s*/, '')
    .replace(/\s+/g, '');

  const hasComma = text.includes(',');
  const hasDot = text.includes('.');
  if (hasComma && hasDot) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) {
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      text = text.replace(/,/g, '');
    }
  } else if (hasComma) {
    const commas = text.match(/,/g)?.length ?? 0;
    text = commas > 1 ? text.replace(/,/g, '') : text.replace(',', '.');
  } else if (hasDot) {
    const dots = text.match(/\./g)?.length ?? 0;
    if (dots > 1) text = text.replace(/\./g, '');
  }

  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return val;
  const intPart = m[1];
  let fracPart = (m[2] ?? '').replace(/0+$/, '');
  if (fracPart.length > maxScale) {
    const rounded = Number(`${intPart}.${fracPart}`);
    if (Number.isFinite(rounded)) {
      const fixed = rounded.toFixed(maxScale);
      const [ri, rf = ''] = fixed.split('.');
      fracPart = rf.replace(/0+$/, '');
      return fracPart === '' ? ri : `${ri}.${fracPart}`;
    }
    fracPart = fracPart.slice(0, maxScale).replace(/0+$/, '');
  }
  return fracPart === '' ? intPart : `${intPart}.${fracPart}`;
}

function clampString(val: unknown, max: number): unknown {
  if (typeof val !== 'string') return val;
  return val.length > max ? val.slice(0, max) : val;
}

function normalizeConfidence(val: unknown): unknown {
  if (typeof val === 'number' && Number.isFinite(val) && val > 1 && val <= 100) {
    return val / 100;
  }
  return val;
}

function normalizeSafeExtractionQuirks(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const copy: Record<string, unknown> = { ...(raw as Record<string, unknown>) };

  const normalizeDiscounts = (list: unknown): unknown => {
    if (!Array.isArray(list)) return list;
    const hasZeroOrden = list.some(
      (item) => item && typeof item === 'object' && (item as Record<string, unknown>).orden === 0,
    );
    return list.slice(0, 20).map((item) => {
      if (!item || typeof item !== 'object') return item;
      const d = item as Record<string, unknown>;
      return {
        ...d,
        orden: hasZeroOrden && typeof d.orden === 'number' ? d.orden + 1 : d.orden,
        porcentaje: sanitizeDecimalString(d.porcentaje, 4),
        monto: sanitizeDecimalString(d.monto, 4),
      };
    });
  };

  if (copy.cabecera && typeof copy.cabecera === 'object' && !Array.isArray(copy.cabecera)) {
    const cab = copy.cabecera as Record<string, unknown>;
    const impuestos = Array.isArray(cab.impuestos)
      ? cab.impuestos.slice(0, 20).map((imp) => {
          if (!imp || typeof imp !== 'object') return imp;
          const t = imp as Record<string, unknown>;
          return {
            ...t,
            tasa: sanitizeDecimalString(t.tasa, 4),
            base: sanitizeDecimalString(t.base, 4),
            monto: sanitizeDecimalString(t.monto, 4),
          };
        })
      : cab.impuestos;
    copy.cabecera = {
      ...cab,
      proveedorNombre: clampString(cab.proveedorNombre, 200),
      proveedorRif: clampString(cab.proveedorRif, 50),
      numeroDocumento: clampString(cab.numeroDocumento, 60),
      numeroControl: clampString(cab.numeroControl, 60),
      fechaEmision: clampString(cab.fechaEmision, 50),
      moneda: clampString(cab.moneda, 20),
      tasaCambio: sanitizeDecimalString(cab.tasaCambio, 6),
      subtotal: sanitizeDecimalString(cab.subtotal, 4),
      total: sanitizeDecimalString(cab.total, 4),
      descuentos: normalizeDiscounts(cab.descuentos),
      impuestos,
    };
  }

  if (Array.isArray(copy.lineas)) {
    const hasZeroLine = copy.lineas.some(
      (line) => line && typeof line === 'object' && (line as Record<string, unknown>).numeroLinea === 0,
    );
    copy.lineas = copy.lineas.map((line) => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return line;
      const l = line as Record<string, unknown>;
      let incertidumbre = l.incertidumbre;
      if (incertidumbre && typeof incertidumbre === 'object' && !Array.isArray(incertidumbre)) {
        const inc = incertidumbre as Record<string, unknown>;
        incertidumbre = {
          ...inc,
          confianzaLectura: normalizeConfidence(inc.confianzaLectura),
          advertencias: Array.isArray(inc.advertencias)
            ? inc.advertencias.slice(0, 50).map((s) => clampString(s, 500))
            : inc.advertencias,
          campoDudoso: Array.isArray(inc.campoDudoso)
            ? inc.campoDudoso.slice(0, 50).map((s) => clampString(s, 100))
            : inc.campoDudoso,
        };
      }
      const cantidad = sanitizeDecimalString(l.cantidad, 4);
      const total = sanitizeDecimalString(l.total, 4);
      let precioUnitario = sanitizeDecimalString(l.precioUnitario, 6);
      if (precioUnitario === null && typeof total === 'string' && typeof cantidad === 'string' && Number(cantidad) === 1) {
        precioUnitario = total;
      }
      return {
        ...l,
        numeroLinea: hasZeroLine && typeof l.numeroLinea === 'number' ? l.numeroLinea + 1 : l.numeroLinea,
        pagina: typeof l.pagina === 'number' && l.pagina <= 0 ? null : l.pagina,
        codigoProveedor: clampString(l.codigoProveedor, 80),
        descripcion: clampString(l.descripcion, 500),
        unidad: clampString(l.unidad, 40),
        cantidad,
        precioUnitario,
        tasaIva: sanitizeDecimalString(l.tasaIva, 4),
        total,
        descuentos: normalizeDiscounts(l.descuentos),
        incertidumbre,
      };
    });
  }

  if (copy.metadatos && typeof copy.metadatos === 'object' && !Array.isArray(copy.metadatos)) {
    const meta = { ...(copy.metadatos as Record<string, unknown>) };
    if (typeof meta.totalPaginas === 'number' && meta.totalPaginas <= 0) {
      meta.totalPaginas = null;
    }
    if (Array.isArray(meta.paginasProcesadas)) {
      meta.paginasProcesadas = Array.from(
        new Set(meta.paginasProcesadas.filter((p) => typeof p === 'number' && Number.isSafeInteger(p) && p >= 1)),
      );
    }
    meta.confianzaGlobal = normalizeConfidence(meta.confianzaGlobal);
    if (Array.isArray(meta.advertencias)) {
      meta.advertencias = meta.advertencias.slice(0, 50).map((s) => clampString(s, 500));
    }
    if (meta.documentoCompleto === true) {
      const paginas = Array.isArray(meta.paginasProcesadas) ? meta.paginasProcesadas : [];
      if (meta.totalPaginas === 1 && paginas.length === 0) {
        meta.paginasProcesadas = [1];
      } else if ((meta.totalPaginas === null || meta.totalPaginas === undefined) && paginas.length === 1 && paginas[0] === 1) {
        meta.totalPaginas = 1;
      } else if (
        typeof meta.totalPaginas !== 'number' ||
        !Number.isSafeInteger(meta.totalPaginas) ||
        meta.totalPaginas < 1 ||
        Array.from({ length: meta.totalPaginas }, (_, idx) => idx + 1).some((p) => !paginas.includes(p))
      ) {
        meta.documentoCompleto = null;
      }
    }
    copy.metadatos = meta;
  }

  return copy;
}

  const parseWithQuirkTolerance = (raw: unknown) => parseFacturaExtraction(normalizeSafeExtractionQuirks(raw));

  const extract = (documentBytes: Uint8Array, timeoutMs: number) =>
    executeOpenRouterExtraction({
      apiKey: openRouterApiKey,
      documentBytes,
      validateDocument: deps.validateDocument || validateDocumentBytes,
      parseContract: deps.parseContract || parseWithQuirkTolerance,
      fetchFn,
      signal: activeSignal,
      timeoutMs,
    });

  // A multi-photo PDF built by the app is read photo by photo: one call for all of them
  // runs out of time and output tokens, and mixes the totals of different documents.
  const sheets = validation.mime === 'application/pdf' ? extraerPaginasJpeg(docBytes) : null;
  const extractionOutcome = sheets !== null && sheets.length > 1
    ? await extractSheets(sheets, (sheet) => extract(sheet, 100000), parseFacturaExtraction)
    : await extract(docBytes, validation.mime === 'application/pdf' ? 140000 : 100000);

  if (!extractionOutcome.ok) {
    const errCode = extractionOutcome.error.code;
    await callCompletarRpc({ estado: 'fallido', resultado: null, errorCodigo: errCode, metadatos: null });

    let httpStatus = 422;
    if (errCode === 'aborted') {
      httpStatus = 499;
    } else if (errCode === 'timeout') {
      httpStatus = 504;
    } else if (errCode === 'rate_limited') {
      httpStatus = 429;
    } else if (errCode === 'insufficient_credits') {
      httpStatus = 402;
    } else if (errCode === 'unauthorized' || errCode === 'invalid_api_key') {
      httpStatus = 500;
    } else if (errCode === 'upstream_error') {
      httpStatus = 502;
    }

    return createErrorResponse(errCode, extractionOutcome.error.message, httpStatus, {
      extraccionId: reservation.extraccion_id,
    });
  }

  const meta = extractionOutcome.metadata;
  const canonicalMetadata: Record<string, unknown> = {
    model: meta.model,
    provider: meta.provider,
    tokens_prompt: meta.tokens.prompt,
    tokens_completion: meta.tokens.completion,
    tokens_total: meta.tokens.total,
    cost_usd: meta.costUsd !== null ? formatDecimal(meta.costUsd) : null,
  };

  const completionResult = await callCompletarRpc({
    estado: 'completado',
    resultado: extractionOutcome.data,
    errorCodigo: null,
    metadatos: canonicalMetadata,
  });

  if (!completionResult.ok) {
    return createJsonResponse(
      {
        error: {
          code: 'persistence_error',
          message: 'No se pudo persistir el resultado de la extracción',
        },
        recuperable: true,
        facturaId,
        solicitudId,
      },
      500
    );
  }

  const completionData = completionResult.data;
  if (completionData?.estado === 'cuarentena') {
    return createJsonResponse(
      {
        extraccionId: completionData.extraccion_id,
        facturaId,
        solicitudId,
        estado: 'cuarentena',
        replay: completionData.replay ?? false,
        aviso: 'La factura fue modificada durante el procesamiento; resultado retenido en cuarentena',
      },
      200
    );
  }

  return createJsonResponse(
    {
      extraccionId: completionData.extraccion_id,
      facturaId,
      solicitudId,
      estado: 'completado',
      replay: completionData.replay ?? false,
      resultado: extractionOutcome.data,
      metadatos: canonicalMetadata,
    },
    200
  );
}
