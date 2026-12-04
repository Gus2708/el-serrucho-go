import * as React from 'react';
import { fireEvent, screen } from '@testing-library/react-native';
import FacturaLoteSubida from './FacturaLoteSubida';
import { pickFacturaImages } from '../lib/facturaDocumentoPicker';
import { publishFacturaSession } from '../hooks/useFacturasProveedor';
import {
  OWNER_A,
  backend,
  committed,
  renderWithProviders,
  resetBackend,
  scriptRpc,
  settle,
} from '../test-utils/facturaUiHarness';

jest.mock('../lib/supabase', () => ({ supabase: require('../test-utils/facturaUiHarness').backend.client }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: require('../test-utils/facturaUiHarness').asyncStorage,
}));
jest.mock('../lib/facturaDocumentoPicker', () => {
  let ids = 0;
  return {
    pickFacturaImages: jest.fn(),
    newUuid: () => `f3000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
    sha256Hex: async () => 'a'.repeat(64),
  };
});

const jpeg = (marca: number): Uint8Array =>
  new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x08, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03, marca, 0xff, 0xd9]);

const onClose = jest.fn();

function renderLote() {
  return renderWithProviders(<FacturaLoteSubida ownerId={OWNER_A} onClose={onClose} />);
}

async function elegirFotos(): Promise<void> {
  (pickFacturaImages as jest.Mock).mockResolvedValue({
    ok: true,
    paginas: [1, 2, 3].map(n => ({ bytes: jpeg(n), nombre: `0${n}.jpg` })),
  });
  fireEvent.press(screen.getByText('Elegir fotos'));
  await screen.findByText('01.jpg');
}

beforeEach(() => {
  resetBackend();
  onClose.mockReset();
  publishFacturaSession({ user: { id: OWNER_A } });
});

describe('carga de varias fotos', () => {
  it('trata cada foto como nota hasta que se marca como factura y anuncia cuántas se crearán', async () => {
    renderLote();
    await elegirFotos();

    expect(screen.getByText('Crear 1 factura')).toBeTruthy();
    fireEvent.press(screen.getByTestId('lote-tipo-0'));
    expect(screen.getByText('Crear 2 facturas')).toBeTruthy();
  });

  it('quita una foto de la lista', async () => {
    renderLote();
    await elegirFotos();

    fireEvent.press(screen.getByTestId('lote-quitar-0'));

    expect(screen.queryByText('01.jpg')).toBeNull();
    expect(screen.getByText('02.jpg')).toBeTruthy();
  });

  it('crea las facturas y vuelve a la lista', async () => {
    renderLote();
    await elegirFotos();
    fireEvent.press(screen.getByTestId('lote-tipo-0'));
    scriptRpc(
      committed('f3000000-0000-4000-8000-000000000001', 1),
      committed('f3000000-0000-4000-8000-000000000003', 1),
    );

    fireEvent.press(screen.getByText('Crear 2 facturas'));
    await settle();
    await settle();

    expect(backend.rpc).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('si falla, se queda en la pantalla y dice qué fotos no se guardaron', async () => {
    renderLote();
    (pickFacturaImages as jest.Mock).mockResolvedValue({ ok: true, paginas: [{ bytes: new Uint8Array([0]), nombre: 'rota.jpg' }] });
    fireEvent.press(screen.getByText('Elegir fotos'));
    await screen.findByText('rota.jpg');

    fireEvent.press(screen.getByText('Crear 1 factura'));

    await screen.findByText(/No se guardó: rota\.jpg/);
    expect(onClose).not.toHaveBeenCalled();
  });
});
