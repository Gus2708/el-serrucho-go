import { addDecimal, parseDecimal, toDecimalString, type Decimal } from './facturaDecimal.ts';
import type { ExtraidaCabecera, FacturaExtraccionPayload } from './facturaExtractionContract.ts';

/**
 * Sheet-by-sheet reading of a multi-photo invoice. Shared with the extraction Edge Function,
 * so it stays pure and imports with explicit extensions.
 */

const APP_PDF_CATALOG = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>';
const IMAGE_DICTIONARY = /\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/;
const PAGE_COUNT = /\/Type \/Pages \/Count (\d+) /;
/** Longer than any dictionary written between two images. */
const DICTIONARY_WINDOW = 600;
const MAX_ADVERTENCIAS = 50;
const MAX_NUMERO_DOCUMENTO = 60;
const MAX_DESCUENTOS_E_IMPUESTOS = 20;

function latin1(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index < bytes.length; index += 1) text += String.fromCharCode(bytes[index]);
  return text;
}

/**
 * Returns the photos of a PDF produced by `buildPdfFromJpegs`, in page order.
 * Any other PDF, or a damaged one, returns null so the caller reads it whole.
 */
export function extraerPaginasJpeg(pdf: Uint8Array): Uint8Array[] | null {
  const head = latin1(pdf.subarray(0, DICTIONARY_WINDOW));
  const count = Number(PAGE_COUNT.exec(head)?.[1] ?? 0);
  if (!head.includes(APP_PDF_CATALOG) || count < 1) return null;

  const paginas: Uint8Array[] = [];
  let position = 0;
  while (paginas.length < count) {
    const window = latin1(pdf.subarray(position, position + DICTIONARY_WINDOW));
    const found = IMAGE_DICTIONARY.exec(window);
    if (!found) return null;
    const start = position + found.index + found[0].length;
    const end = start + Number(found[1]);
    if (end > pdf.length || pdf[start] !== 0xff || pdf[start + 1] !== 0xd8) return null;
    paginas.push(pdf.slice(start, end));
    position = end;
  }
  return paginas;
}

function primero<T>(values: readonly (T | null)[]): T | null {
  return values.find((value): value is T => value !== null) ?? null;
}

function ultimo<T>(values: readonly (T | null)[]): T | null {
  return primero([...values].reverse());
}

/** Exact sum of decimal strings; null when any of them is missing or unreadable. */
function sumar(values: readonly (string | null)[]): string | null {
  let total: Decimal | null = null;
  for (const value of values) {
    const decimal = value === null ? null : parseDecimal(value);
    if (decimal === null) return null;
    total = total === null ? decimal : addDecimal(total, decimal);
  }
  return total === null ? null : toDecimalString(total);
}

/** Sheets of one document: a sheet without a number continues the previous document. */
function agruparPorDocumento(cabeceras: readonly ExtraidaCabecera[]): ExtraidaCabecera[][] {
  const grupos = new Map<string, ExtraidaCabecera[]>();
  let actual = '';
  for (const cabecera of cabeceras) {
    actual = cabecera.numeroDocumento?.trim() || actual;
    grupos.set(actual, [...(grupos.get(actual) ?? []), cabecera]);
  }
  // Leading sheets without a number belong to the first numbered document.
  const sinNumero = grupos.get('');
  if (sinNumero && grupos.size > 1) {
    grupos.delete('');
    const [clave, grupo] = [...grupos.entries()][0];
    grupos.set(clave, [...sinNumero, ...grupo]);
  }
  return [...grupos.values()];
}

function unirCabeceras(cabeceras: readonly ExtraidaCabecera[]): { cabecera: ExtraidaCabecera; numeros: string[] } {
  const grupos = agruparPorDocumento(cabeceras);
  const numeros = grupos
    .map(grupo => primero(grupo.map(c => c.numeroDocumento)))
    .filter((numero): numero is string => numero !== null);
  const sufijo = numeros.length > 1 ? ` +${numeros.length - 1}` : '';

  return {
    numeros,
    cabecera: {
      proveedorNombre: primero(cabeceras.map(c => c.proveedorNombre)),
      proveedorRif: primero(cabeceras.map(c => c.proveedorRif)),
      numeroDocumento: numeros.length > 0 ? `${numeros[0].slice(0, MAX_NUMERO_DOCUMENTO - sufijo.length)}${sufijo}` : null,
      numeroControl: primero(cabeceras.map(c => c.numeroControl)),
      fechaEmision: primero(cabeceras.map(c => c.fechaEmision)),
      moneda: primero(cabeceras.map(c => c.moneda)),
      tasaCambio: primero(cabeceras.map(c => c.tasaCambio)),
      subtotal: sumar(grupos.map(grupo => ultimo(grupo.map(c => c.subtotal)))),
      total: sumar(grupos.map(grupo => ultimo(grupo.map(c => c.total)))),
      descuentos: cabeceras
        .flatMap(c => c.descuentos)
        .slice(0, MAX_DESCUENTOS_E_IMPUESTOS)
        .map((descuento, index) => ({ ...descuento, orden: index + 1 })),
      impuestos: cabeceras.flatMap(c => c.impuestos).slice(0, MAX_DESCUENTOS_E_IMPUESTOS),
    },
  };
}

/** Merges one reading per sheet, in sheet order, into a single invoice reading. */
export function unirExtracciones(partes: readonly FacturaExtraccionPayload[]): FacturaExtraccionPayload {
  const { cabecera, numeros } = unirCabeceras(partes.map(parte => parte.cabecera));
  const lineas = partes
    .flatMap((parte, pagina) => parte.lineas.map(linea => ({ ...linea, pagina: pagina + 1 })))
    .map((linea, index) => ({ ...linea, numeroLinea: index + 1 }));
  const confianzas = partes
    .map(parte => parte.metadatos.confianzaGlobal)
    .filter((value): value is number => value !== null);
  const advertencias = [
    ...(numeros.length > 1 ? [`Varios documentos: ${numeros.join(', ')}`.slice(0, 500)] : []),
    ...partes.flatMap(parte => parte.metadatos.advertencias),
  ];

  return {
    version: partes[0].version,
    cabecera,
    lineas,
    metadatos: {
      totalPaginas: partes.length,
      paginasProcesadas: partes.map((_, index) => index + 1),
      documentoCompleto: partes.every(parte => parte.metadatos.documentoCompleto === true) ? true : null,
      advertencias: advertencias.slice(0, MAX_ADVERTENCIAS),
      confianzaGlobal: confianzas.length > 0 ? Math.min(...confianzas) : null,
    },
  };
}
