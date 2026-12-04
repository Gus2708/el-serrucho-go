import { handleFacturaMaterializationRequest } from '../../supabase/functions/materializar-compra-factura/handler';
import { aplicarEdicion, crearRevisionDesdeExtraccion, type RevisionContenido } from './facturaRevision';
import { edicionesElegirProducto } from './facturaRevisionPasos';
import type { FacturaExtraccionPayload } from './facturaExtractionContract';

const invoiceId = '22222222-2222-4222-8222-222222222222';
const userId = '11111111-1111-4111-8111-111111111111';
const extractionId = '33333333-3333-4333-8333-333333333333';
const token = '44444444-4444-4444-8444-444444444444';
const fingerprint = 'a'.repeat(64);
const sha = 'b'.repeat(64);
const config = { supabaseUrl: 'https://project.test', supabaseAnonKey: 'anon', supabaseServiceRoleKey: 'server-secret' };

function fixture(): { extraction: FacturaExtraccionPayload; content: RevisionContenido } {
  const extraction: FacturaExtraccionPayload = {
    version: 1,
    cabecera: { proveedorNombre: 'Supplier', proveedorRif: null, numeroDocumento: '001', numeroControl: null,
      fechaEmision: '2026-11-20', moneda: 'USD', tasaCambio: null, subtotal: null, descuentos: [], impuestos: [], total: null },
    lineas: [{ numeroLinea: 1, pagina: 1, codigoProveedor: '00-INV-A', descripcion: 'New pliers', cantidad: '2',
      unidad: 'UND', precioUnitario: '6.06', descuentos: [], tasaIva: '0', total: null, incertidumbre: null }],
    metadatos: { totalPaginas: 1, paginasProcesadas: [1], documentoCompleto: true, advertencias: [], confianzaGlobal: null },
  };
  const created = crearRevisionDesdeExtraccion(extraction, extractionId, () => token);
  if (!created.ok) throw new Error('Invalid fixture');
  const content: RevisionContenido = {
    ...created.contenido,
    cabecera: { ...created.contenido.cabecera, precioIncluyeIva: false, recepcionCompleta: true,
      documentoCompletoConfirmado: true, tipoDocumento: 'nota_entrega' },
    lineas: created.contenido.lineas.map(line => ({ ...line, factorConversion: '1',
      correcciones: { tasaIva: { valor: '0', motivo: 'Manual tax choice' } },
      asociacion: { tipo: 'producto_nuevo', codigoInterno: null, evidencia: 'manual', motivo: 'Reviewed new product' },
      codigoBarras: { usarCodigoFactura: false, codigoEscaneado: '0001234567890' }, precioVenta: '12' })),
  };
  return { extraction, content };
}

async function run(options: {
  mutate?: (data: ReturnType<typeof fixture>) => void;
  catalog?: unknown;
  catalogStatus?: number;
  range?: string;
  throwCatalog?: boolean;
  directory?: unknown;
  directoryStatus?: number;
  descriptions?: unknown;
  stageStatuses?: number[];
} = {}) {
  const data = fixture();
  options.mutate?.(data);
  const before = JSON.stringify(data);
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn: typeof fetch = jest.fn(async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init });
    let body: unknown;
    let status = 200;
    let headers: Record<string, string> = {};
    if (url.endsWith('/auth/v1/user')) body = { id: userId, role: 'authenticated' };
    else if (url.includes('/facturas_proveedores?')) body = [{ id: invoiceId, version: 1, documento_sha256: sha,
      proveedor_codigo: 'SUPPLIER', facturas_proveedores_revisiones: [{ revision: 1, factura_version: 1,
        extraccion_id: extractionId, documento_sha256: sha, contenido: data.content, fingerprint,
        aprobado_por: userId, aprobado_en: '2026-11-20T12:00:00Z', facturas_proveedores_extracciones: {
          id: extractionId, factura_id: invoiceId, estado: 'completado', factura_version: 1,
          documento_sha256: sha, resultado: data.extraction } }] }];
    else if (url.includes('/proveedores?')) {
      body = options.directory ?? []; status = options.directoryStatus ?? 200;
    } else if (url.includes('/productos_view?') && url.includes('descripcion')) body = options.descriptions ?? [];
    else if (url.includes('/productos_view?')) {
      if (options.throwCatalog) throw new Error('Private transport detail');
      body = options.catalog ?? []; status = options.catalogStatus ?? 200;
      headers = { 'Content-Range': options.range ?? '*/0' };
    } else if (url.endsWith('/registrar_stage_compra_factura')) { body = token; status = options.stageStatuses?.shift() ?? 200; }
    else if (url.endsWith('/materializar_compra_factura')) body = { factura_id: invoiceId, compra_id: 7, replay: false };
    else throw new Error(`Unexpected call ${url}`);
    return new Response(JSON.stringify(body), { status, headers });
  });
  const response = await handleFacturaMaterializationRequest(new Request('https://edge.test/materializar', {
    method: 'POST', headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ facturaId: invoiceId, revision: 1, fingerprint, versionEsperada: 1 }),
  }), { config, fetchFn });
  expect(JSON.stringify(data)).toBe(before);
  const stage = calls.find(call => call.url.endsWith('/registrar_stage_compra_factura'));
  return { response, calls, payload: stage ? JSON.parse(String(stage.init.body)).p_payload : null };
}

it('uses the captured barcode as code and the invoice code as reference, without changing quantity or cost', async () => {
  const result = await run();
  expect(result.response.status).toBe(200);
  expect(result.payload.items).toEqual([{ codigo_producto: '0001234567890', descripcion: 'New pliers',
    cantidad: '2', costo: '6.06', precio: '12', referencia: '00-INV-A', es_nuevo: true }]);
  const reads = result.calls.filter(call => call.url.includes('/productos_view?'));
  expect(reads).toHaveLength(3);
  for (const read of reads) {
    expect(new Headers(read.init.headers).get('authorization')).toBe('Bearer user-jwt');
    expect(new Headers(read.init.headers).get('apikey')).toBe('anon');
  }
});

it('preserves the existing approved-product payload and network path', async () => {
  const result = await run({ mutate: data => {
    data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line,
      asociacion: { tipo: 'confirmado', codigoInterno: 'SKU-1', evidencia: 'manual', motivo: 'Catalog selection' } })) };
  } });
  expect(result.response.status).toBe(200);
  expect(result.payload.items[0]).toEqual({ codigo_producto: 'SKU-1', descripcion: 'New pliers', cantidad: '2',
    costo: '6.06', precio: '12', referencia: null, es_nuevo: false });
  expect(result.calls).toHaveLength(6);
});

it.each([
  [undefined, 409],
  ['x'.repeat(81), 409],
  ['x'.repeat(100), 409],
  ['x'.repeat(101), 409],
  ['A,or.BAD', 409],
  [' A', 422],
  ['A ', 422],
] as const)('rejects missing or unsupported new codes without staging: %s', async (code, expectedStatus) => {
  const result = await run({ mutate: data => {
    data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line,
      codigoBarras: code === undefined ? { usarCodigoFactura: false } : { usarCodigoFactura: false, codigoEscaneado: code } })) };
  } });
  expect(result.response.status).toBe(expectedStatus);
  expect(result.payload).toBeNull();
  expect(result.calls.some(call => call.url.includes('/productos_view?'))).toBe(false);
});

it('accepts an 80-character new captured code and preserves a distinct printed supplier reference', async () => {
  const code80 = '0'.repeat(80);
  const printedRef = '00-REF SUPPLIER 100';
  const result = await run({ mutate: data => {
    data.extraction = { ...data.extraction, lineas: data.extraction.lineas.map(line => ({ ...line, codigoProveedor: printedRef })) };
    data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line,
      codigoBarras: { usarCodigoFactura: false, codigoEscaneado: code80 } })) };
  } });
  expect(result.response.status).toBe(200);
  expect(result.payload.items[0]).toMatchObject({ codigo_producto: code80, referencia: printedRef, es_nuevo: true });
});

it('does not apply the new-product captured-code rule to confirmed existing products', async () => {
  const existingCode = 'SKU#1 80';
  const result = await run({ mutate: data => {
    data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line,
      asociacion: { tipo: 'confirmado', codigoInterno: existingCode, evidencia: 'manual', motivo: 'Existing catalog SKU' },
      codigoBarras: { usarCodigoFactura: false, codigoEscaneado: 'x'.repeat(100) } })) };
  } });
  expect(result.response.status).toBe(200);
  expect(result.payload.items[0]).toMatchObject({ codigo_producto: existingCode, referencia: null, es_nuevo: false });
  expect(result.calls).toHaveLength(6);
});

it('preserves alphanumeric captured codes and corrected invoice references', async () => {
  const result = await run({ mutate: data => {
    data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line,
      codigoBarras: { usarCodigoFactura: false, codigoEscaneado: '00-ABC/12' },
      correcciones: { ...line.correcciones, codigoProveedor: { valor: '000-REF', motivo: 'Printed correction' } } })) };
  } });
  expect(result.response.status).toBe(200);
  expect(result.payload.items[0]).toMatchObject({ codigo_producto: '00-ABC/12', referencia: '000-REF' });
});

it.each([
  { catalog: [{ codigo_interno: 'EXISTING' }] },
  { catalogStatus: 403 }, { catalogStatus: 206 }, { catalog: {} },
  { range: '*/1' }, { range: '' }, { throwCatalog: true },
])('fails closed on catalog collision or incomplete/unavailable reads: %j', async options => {
  const result = await run(options);
  expect(result.calls.some(call => call.url.includes('/productos_view?'))).toBe(true);
  expect(result.response.status).toBeGreaterThanOrEqual(400);
  expect(result.payload).toBeNull();
  expect(await result.response.text()).not.toContain('Private transport detail');
});

it('does not merge new codes with different invoice references', async () => {
  const result = await run({ mutate: data => {
    data.extraction = { ...data.extraction, lineas: [...data.extraction.lineas, { ...data.extraction.lineas[0], numeroLinea: 2, codigoProveedor: 'OTHER' }] };
    data.content = { ...data.content, lineas: [...data.content.lineas,
      { ...data.content.lineas[0], lineaId: '55555555-5555-4555-8555-555555555555', origen: { numeroLinea: 2 } }] };
  } });
  expect(result.response.status).toBe(409);
  expect(result.payload).toBeNull();
});

it('stages the net cost of an invoice-wide 20 % + 5 % once, without any separate discount field to apply again', async () => {
  const result = await run({ mutate: data => {
    data.extraction = { ...data.extraction, cabecera: { ...data.extraction.cabecera, descuentos: [
      { orden: 1, porcentaje: '20', monto: null, alcance: 'global', incluidoEnPrecio: false },
      { orden: 2, porcentaje: '5', monto: null, alcance: 'global', incluidoEnPrecio: false },
    ] } };
  } });
  expect(result.response.status).toBe(200);
  // 2 x 6.06 = 12.12; x 0.80 x 0.95 = 9.2112; / 2 stock units = 4.6056 per unit, ex-VAT.
  expect(result.payload.items).toEqual([{ codigo_producto: '0001234567890', descripcion: 'New pliers',
    cantidad: '2', costo: '4.6056', precio: '12', referencia: '00-INV-A', es_nuevo: true }]);
});

it('still refuses to stage an invoice-wide fixed USD discount without an approved allocation', async () => {
  const result = await run({ mutate: data => {
    data.extraction = { ...data.extraction, cabecera: { ...data.extraction.cabecera, descuentos: [
      { orden: 1, porcentaje: null, monto: '1.00', alcance: 'global', incluidoEnPrecio: false },
    ] } };
  } });
  expect(result.response.status).toBeGreaterThanOrEqual(400);
  expect(result.payload).toBeNull();
});

it('stages exactly the catalog selling price adopted on product choice, never a markup and never with IVA added again', async () => {
  const result = await run({ mutate: data => {
    const base: RevisionContenido = { ...data.content, cabecera: { ...data.content.cabecera, tipoDocumento: 'factura' },
      lineas: data.content.lineas.map(({ precioVenta: _omit, ...line }) => ({ ...line, asociacion: { tipo: 'pendiente', codigoInterno: null, evidencia: null, motivo: null } })) };
    const elegido = { tipo: 'confirmado' as const, codigoInterno: 'SKU-1', evidencia: 'manual' as const, motivo: 'Catalog selection' };
    data.content = edicionesElegirProducto(base.lineas[0], elegido, { precio_venta: 15.5 }).reduce<RevisionContenido>((content, edit) => {
      const applied = aplicarEdicion(content, data.extraction, edit);
      if (!applied.ok) throw new Error('fixture edit');
      return applied.contenido;
    }, base);
  } });
  expect(result.response.status).toBe(200);
  // Invoice cost and quantity stay documentary; the shelf price is the catalog value as is (6.06 x 1.30 x 1.16 would be 9.138...).
  expect(result.payload.items).toEqual([{ codigo_producto: 'SKU-1', descripcion: 'New pliers', cantidad: '2', costo: '6.06', precio: '15.5', referencia: null, es_nuevo: false }]);
});

const existingProduct = (data: ReturnType<typeof fixture>) => {
  data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line,
    asociacion: { tipo: 'confirmado', codigoInterno: 'SKU-1', evidencia: 'manual', motivo: 'Catalog selection' } })) };
};

it('stages the directory supplier name and the catalog description of an existing product', async () => {
  const result = await run({ mutate: existingProduct, directory: [{ nombre: 'SUPPLIER C.A' }],
    descriptions: [{ codigo_interno: 'SKU-1', descripcion: 'ALICATE 8"' }] });
  expect(result.response.status).toBe(200);
  expect(result.payload.header.proveedor_nombre).toBe('SUPPLIER C.A');
  expect(result.payload.items[0].descripcion).toBe('ALICATE 8"');
});

it('keeps the invoice texts when the directory and the catalog have no row', async () => {
  const result = await run({ mutate: existingProduct });
  expect(result.payload.header.proveedor_nombre).toBe('Supplier');
  expect(result.payload.items[0].descripcion).toBe('New pliers');
});

it('does not stage when the supplier directory cannot be read', async () => {
  const result = await run({ directoryStatus: 500 });
  expect(result.response.status).toBe(500);
  expect(result.payload).toBeNull();
});

it('falls back to the invoice texts so an older stage of the same revision can be replayed', async () => {
  const result = await run({ directory: [{ nombre: 'SUPPLIER C.A' }], stageStatuses: [400, 200] });
  expect(result.response.status).toBe(200);
  const stages = result.calls.filter(call => call.url.endsWith('/registrar_stage_compra_factura'));
  expect(stages.map(call => JSON.parse(String(call.init.body)).p_payload.header.proveedor_nombre)).toEqual(['SUPPLIER C.A', 'Supplier']);
});

describe('blocked reviews say what to fix', () => {
  async function message(options: Parameters<typeof run>[0]) {
    const result = await run(options);
    expect(result.response.status).toBe(409);
    return (await result.response.json()).error.message as string;
  }

  function twoLinesOneProduct(data: ReturnType<typeof fixture>, costs: readonly [string, string]) {
    const [line] = data.extraction.lineas;
    data.extraction = {
      ...data.extraction,
      lineas: [
        { ...line, numeroLinea: 1, pagina: 1, codigoProveedor: '11-257', descripcion: 'PANEL CUAD 9W', precioUnitario: costs[0] },
        { ...line, numeroLinea: 2, pagina: 2, codigoProveedor: '11-285', descripcion: 'PANEL RED 9W', precioUnitario: costs[1] },
      ],
      metadatos: { ...data.extraction.metadatos, totalPaginas: 2, paginasProcesadas: [1, 2] },
    };
    const [reviewed] = data.content.lineas;
    data.content = {
      ...data.content,
      lineas: [1, 2].map(n => ({
        ...reviewed,
        lineaId: `a3000000-0000-4000-8000-00000000000${n}`,
        origen: { numeroLinea: n },
        asociacion: { tipo: 'confirmado', codigoInterno: 'SKU-9W', evidencia: 'manual', motivo: 'Catalog selection' },
      })),
    };
  }

  it('lists every line that shares a product with a different cost', async () => {
    const text = await message({ mutate: data => twoLinesOneProduct(data, ['2.80', '2.673']) });

    expect(text).toMatch(/mismo producto/);
    expect(text).toContain('SKU-9W');
    expect(text).toContain('Hoja 1 · Cód. 11-257 PANEL CUAD 9W (costo $2.8, venta $12)');
    expect(text).toContain('Hoja 2 · Cód. 11-285 PANEL RED 9W (costo $2.673, venta $12)');
  });

  it('names the new code that already exists in the inventory', async () => {
    const text = await message({ catalog: [{ codigo_interno: 'EXISTING' }] });

    expect(text).toContain('0001234567890');
    expect(text).toMatch(/ya existe/);
  });

  it('names the new product that still has no barcode', async () => {
    const text = await message({ mutate: data => {
      data.content = { ...data.content, lineas: data.content.lineas.map(line => ({ ...line, codigoBarras: { usarCodigoFactura: false } })) };
    } });

    expect(text).toContain('Cód. 00-INV-A New pliers');
    expect(text).toMatch(/código de barras/);
  });
});
