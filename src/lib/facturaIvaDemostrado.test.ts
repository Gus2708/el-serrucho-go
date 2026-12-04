import { crearRevisionDesdeExtraccion } from './facturaRevision';
import type { FacturaExtraccionPayload } from './facturaExtractionContract';

type Impuesto = FacturaExtraccionPayload['cabecera']['impuestos'][number];

function precioIncluyeIva(subtotal: string | null, impuestos: Impuesto[]): boolean | null {
  const extraccion: FacturaExtraccionPayload = {
    version: 1,
    cabecera: { proveedorNombre: 'Supplier', proveedorRif: null, numeroDocumento: '1', numeroControl: null,
      fechaEmision: '2026-11-30', moneda: 'USD', tasaCambio: null, subtotal, descuentos: [], impuestos, total: null },
    lineas: [{ numeroLinea: 1, pagina: 1, codigoProveedor: 'A', descripcion: 'Item', cantidad: '4', unidad: 'UND',
      precioUnitario: '25', descuentos: [], tasaIva: null, total: null, incertidumbre: null }],
    metadatos: { totalPaginas: 1, paginasProcesadas: [1], documentoCompleto: true, advertencias: [], confianzaGlobal: null },
  };
  const creada = crearRevisionDesdeExtraccion(extraccion, '33333333-3333-4333-8333-333333333333', () => '44444444-4444-4444-8444-444444444444');
  if (!creada.ok) throw new Error('Invalid fixture');
  return creada.contenido.cabecera.precioIncluyeIva;
}

const iva = (base: string, monto: string, tasa = '16'): Impuesto => ({ base, monto, tasa, exento: false });

it('answers "prices exclude VAT" when the lines add up to the subtotal and VAT is added on top', () => {
  expect(precioIncluyeIva('100.00', [iva('96.00', '15.36')])).toBe(false);
});

it('counts the exempt base together with the taxed one', () => {
  expect(precioIncluyeIva('100.00', [{ base: '40.00', monto: '0.00', tasa: '0', exento: true }, iva('60.00', '9.60')])).toBe(false);
});

it.each([
  ['VAT already inside the printed prices', '100.00', [iva('86.21', '13.79')]],
  ['only the 3 % foreign currency tax on top', '100.00', [iva('86.21', '13.79'), iva('100.00', '3.00', '3')]],
  ['no printed subtotal', null, [iva('100.00', '16.00')]],
  ['lines that do not add up to the subtotal', '116.00', [iva('116.00', '18.56')]],
  ['no VAT rows', '100.00', []],
] as const)('leaves the question open: %s', (_case, subtotal, impuestos) => {
  expect(precioIncluyeIva(subtotal, [...impuestos])).toBeNull();
});
