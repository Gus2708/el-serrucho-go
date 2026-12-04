import { buildPdfFromJpegs } from './facturaPdfBuilder';
import type { FacturaExtraccionPayload } from './facturaExtractionContract';
import { extraerPaginasJpeg, unirExtracciones } from './facturaPaginasExtraccion';
import { crearRevisionDesdeExtraccion, resolverFactura } from './facturaRevision';

/** Smallest byte sequence the PDF builder accepts as a JPEG: SOI, SOF0 with size, EOI. */
function jpeg(marca: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x08, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03, marca, 0xff, 0xd9]);
}

interface Parte {
  readonly numero: string | null;
  readonly total: string | null;
  readonly lineas: readonly string[];
  readonly completo?: boolean | null;
}

function parte({ numero, total, lineas, completo = true }: Parte): FacturaExtraccionPayload {
  return {
    version: 1,
    cabecera: {
      proveedorNombre: 'MAXCAM',
      proveedorRif: 'J402502796',
      numeroDocumento: numero,
      numeroControl: null,
      fechaEmision: '2026-11-29',
      moneda: 'USD',
      tasaCambio: null,
      subtotal: null,
      descuentos: [],
      impuestos: [],
      total,
    },
    lineas: lineas.map((descripcion, index) => ({
      numeroLinea: index + 1,
      pagina: 1,
      codigoProveedor: null,
      descripcion,
      cantidad: '1',
      unidad: null,
      precioUnitario: '1',
      descuentos: [],
      tasaIva: '0',
      total: '1',
      incertidumbre: null,
    })),
    metadatos: { totalPaginas: 1, paginasProcesadas: [1], documentoCompleto: completo, advertencias: [], confianzaGlobal: 0.9 },
  };
}

describe('extraerPaginasJpeg', () => {
  it('returns the original photos of a PDF built by the app', () => {
    const built = buildPdfFromJpegs([jpeg(1), jpeg(2), jpeg(3)]);
    if (!built.ok) throw new Error(built.error);

    expect(extraerPaginasJpeg(built.bytes)).toEqual([jpeg(1), jpeg(2), jpeg(3)]);
  });

  it('returns null for a PDF the app did not build', () => {
    const foreign = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF');

    expect(extraerPaginasJpeg(foreign)).toBeNull();
  });

  it('returns null for a truncated app PDF', () => {
    const built = buildPdfFromJpegs([jpeg(1), jpeg(2)]);
    if (!built.ok) throw new Error(built.error);

    expect(extraerPaginasJpeg(built.bytes.slice(0, built.bytes.length / 2))).toBeNull();
  });
});

describe('sheet number in the review', () => {
  function hojas(extraccion: FacturaExtraccionPayload): (number | null | undefined)[] {
    let ids = 0;
    const revision = crearRevisionDesdeExtraccion(extraccion, 'e1', () => `a3000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`);
    if (!revision.ok) throw new Error('fixture');
    return resolverFactura(extraccion, revision.contenido).lineas.map(linea => linea.hoja);
  }

  it('says which sheet each line came from', () => {
    const unida = unirExtracciones([
      parte({ numero: 'N-1', total: '1', lineas: ['A'] }),
      parte({ numero: 'N-2', total: '1', lineas: ['B'] }),
    ]);

    expect(hojas(unida)).toEqual([1, 2]);
  });

  it('says nothing for a single sheet', () => {
    expect(hojas(parte({ numero: 'N-1', total: '1', lineas: ['A'] }))).toEqual([null]);
  });
});

describe('unirExtracciones', () => {
  it('numbers lines continuously and keeps the sheet of each line', () => {
    const unida = unirExtracciones([
      parte({ numero: 'N-1', total: '2', lineas: ['A', 'B'] }),
      parte({ numero: 'N-2', total: '1', lineas: ['C'] }),
    ]);

    expect(unida.lineas.map(l => [l.numeroLinea, l.pagina, l.descripcion])).toEqual([
      [1, 1, 'A'],
      [2, 1, 'B'],
      [3, 2, 'C'],
    ]);
    expect(unida.metadatos).toMatchObject({ totalPaginas: 2, paginasProcesadas: [1, 2], documentoCompleto: true });
  });

  it('adds the totals of different documents without floating point noise', () => {
    const unida = unirExtracciones([
      parte({ numero: 'N-1', total: '170.41', lineas: ['A'] }),
      parte({ numero: 'N-2', total: '350.26', lineas: ['B'] }),
      parte({ numero: 'N-3', total: '83.9', lineas: ['C'] }),
    ]);

    expect(unida.cabecera.total).toBe('604.57');
    expect(unida.cabecera.numeroDocumento).toBe('N-1 +2');
    expect(unida.metadatos.advertencias).toContain('Varios documentos: N-1, N-2, N-3');
  });

  it('keeps the final total of one invoice split across sheets', () => {
    const unida = unirExtracciones([
      parte({ numero: 'F-9', total: null, lineas: ['A'] }),
      parte({ numero: null, total: '50', lineas: ['B'] }),
    ]);

    expect(unida.cabecera.total).toBe('50');
    expect(unida.cabecera.numeroDocumento).toBe('F-9');
    expect(unida.metadatos.advertencias).toEqual([]);
  });

  it('leaves the total empty when one document has none', () => {
    const unida = unirExtracciones([
      parte({ numero: 'N-1', total: '10', lineas: ['A'] }),
      parte({ numero: 'N-2', total: null, lineas: ['B'] }),
    ]);

    expect(unida.cabecera.total).toBeNull();
  });

  it('does not claim completeness when a sheet was not complete', () => {
    const unida = unirExtracciones([
      parte({ numero: 'N-1', total: '1', lineas: ['A'] }),
      parte({ numero: 'N-2', total: '1', lineas: ['B'], completo: null }),
    ]);

    expect(unida.metadatos.documentoCompleto).toBeNull();
  });
});
