import * as React from 'react';
import { render, screen } from '@testing-library/react-native';
import FacturaRevisionLinea, { type FacturaRevisionLineaProps } from './FacturaRevisionLinea';
import { matchInvoiceLines } from '../lib/facturaMatching';
import type { ExtraidaLinea } from '../lib/facturaExtractionContract';
import type { LineaEfectiva } from '../lib/facturaRevision';
import type { Producto } from '../lib/producto';
import { ThemeProvider } from '../theme/ThemeContext';

jest.mock('./BarcodeScannerModal', () => ({ BarcodeScannerModal: () => null }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: require('../test-utils/facturaUiHarness').asyncStorage,
}));

const LINEA: ExtraidaLinea = {
  numeroLinea: 7, pagina: 1, codigoProveedor: 'A367-SD-10DR', descripcion: 'Desague de piso 4 antiolor redondo',
  cantidad: '1', unidad: 'UND', precioUnitario: '22.00', descuentos: [], tasaIva: null, total: '22.00', incertidumbre: null,
};
const PRODUCTO: Producto = {
  codigo_interno: 'D1', descripcion: 'DESAGUE DE PISO 4 ANTIOLOR REDONDO GRIVEN A367-SD-10DR', unidad: 'UND',
  codigo_barras: '', costo: 1, precio_venta: 2, existencia: 0, actualizado_en: '2026-01-01T00:00:00Z',
};

const valor = (v: string | null) => ({ valor: v, original: v, corregido: false, motivo: null });

const EFECTIVA = {
  lineaId: 'linea-7',
  numeroLinea: LINEA.numeroLinea,
  campos: {
    codigoProveedor: valor(LINEA.codigoProveedor), descripcion: valor(LINEA.descripcion), cantidad: valor(LINEA.cantidad),
    unidad: valor(LINEA.unidad), precioUnitario: valor(LINEA.precioUnitario), total: valor(LINEA.total), tasaIva: valor(null),
  },
  descuentos: { valor: [], original: [], corregido: false, motivo: null },
  factorConversion: null,
  asociacion: { tipo: 'pendiente', codigoInterno: null, evidencia: null, motivo: null },
  usarCodigoFactura: true,
  lecturaOcr: null,
} as unknown as LineaEfectiva;

it('shows the code chip for a code found inside the product description', () => {
  const result = matchInvoiceLines({ supplierKey: 'J-123456789', lines: [LINEA], catalog: [PRODUCTO] });
  if (!result.ok) throw new Error('fixture');
  const props = {
    llave: '7', numero: '7', pagina: 1, efectiva: EFECTIVA, calculo: undefined, match: result.lines[0],
    catalogoParcial: false, moneda: null, esUsd: true, estadoBarras: undefined, tipoDocumento: null,
    precioVenta: null, borradorPrecio: undefined, onBorradorPrecio: jest.fn(), onEditar: jest.fn(), estado: 'revisar',
    bloqueos: [], abierta: true, modo: 'detalle', onAlternar: jest.fn(), onSiguiente: jest.fn(),
    inventario: { producto: null, aviso: null, onBuscar: jest.fn() }, onAsociarManual: jest.fn(), onMarcarNuevo: jest.fn(),
    onElegirCandidato: jest.fn(), precioCatalogo: null, productoElegido: null, onUsarPrecioActual: jest.fn(),
  } as unknown as FacturaRevisionLineaProps;
  render(<ThemeProvider><FacturaRevisionLinea {...props} /></ThemeProvider>);
  expect(screen.getByText('Código impreso coincide')).toBeTruthy();
});
