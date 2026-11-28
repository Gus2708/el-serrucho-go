import * as React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import ProveedorPickerModal from './ProveedorPickerModal';
import type { Proveedor } from '../hooks/useProveedores';
import { deferred, renderWithProviders } from '../test-utils/facturaUiHarness';

type QueryResponse = { data: Proveedor[] | null; error: { message: string } | null };

let mockDemo = false;
let nextResponse: QueryResponse | Promise<QueryResponse> = { data: [], error: null };
const mockFrom = jest.fn();
const mockSelect = jest.fn();
const mockEq = jest.fn();
const mockOrder = jest.fn();

jest.mock('../demo/useDemoStore', () => ({
  isDemoActive: () => mockDemo,
}));

jest.mock('../lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

const PROV_NORTE: Proveedor = {
  codigo: 'P-001',
  nombre: 'FERRETERÍA NORTE C.A.',
  rif: 'J-30111222-3',
  telefono: '0212-5550101',
};

const PROV_SUR: Proveedor = {
  codigo: 'P-002',
  nombre: 'DISTRIBUIDORA SUR',
  rif: 'J-40999888-1',
  telefono: null,
};

const PROV_SIN_RIF: Proveedor = {
  codigo: 'P-003',
  nombre: 'TORNILLOS EXPRESS',
  rif: null,
  telefono: null,
};

function setupSupabaseChain(): void {
  mockFrom.mockImplementation(() => ({ select: mockSelect }));
  mockSelect.mockImplementation(() => ({ eq: mockEq }));
  mockEq.mockImplementation(() => ({ order: mockOrder }));
  mockOrder.mockImplementation(() => Promise.resolve(nextResponse));
}

beforeEach(() => {
  mockDemo = false;
  nextResponse = { data: [PROV_NORTE, PROV_SUR, PROV_SIN_RIF], error: null };
  jest.clearAllMocks();
  setupSupabaseChain();
});

describe('ProveedorPickerModal (shared existing-supplier picker)', () => {
  it('does not query proveedores while closed', () => {
    renderWithProviders(
      <ProveedorPickerModal visible={false} onClose={jest.fn()} onSelect={jest.fn()} />,
    );

    expect(mockFrom).not.toHaveBeenCalled();
    expect(screen.queryByTestId('proveedor-picker')).toBeNull();
  });

  it('shows a loading state while fetching, never collapsing it into empty', async () => {
    const pending = deferred<QueryResponse>();
    nextResponse = pending.promise;

    renderWithProviders(
      <ProveedorPickerModal visible onClose={jest.fn()} onSelect={jest.fn()} />,
    );

    expect(screen.getByTestId('proveedor-picker-cargando')).toBeTruthy();
    expect(screen.queryByTestId('proveedor-picker-vacio')).toBeNull();
    expect(screen.queryByTestId('proveedor-picker-sin-resultados')).toBeNull();
    expect(mockFrom).toHaveBeenCalledWith('proveedores');
    expect(mockSelect).toHaveBeenCalledWith('codigo, nombre, rif, telefono');
    expect(mockEq).toHaveBeenCalledWith('status', true);
    expect(mockOrder).toHaveBeenCalledWith('nombre');

    await act(async () => {
      pending.resolve({ data: [PROV_NORTE], error: null });
    });

    await waitFor(() => expect(screen.getByTestId('proveedor-picker-fila-P-001')).toBeTruthy());
  });

  it('filters active suppliers by name and RIF and returns the full row on selection', async () => {
    const onSelect = jest.fn();
    renderWithProviders(
      <ProveedorPickerModal visible onClose={jest.fn()} onSelect={onSelect} />,
    );

    await screen.findByTestId('proveedor-picker-fila-P-001');
    expect(screen.getByTestId('proveedor-picker-fila-P-002')).toBeTruthy();
    expect(screen.getByTestId('proveedor-picker-fila-P-003')).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('proveedor-picker-buscar'), '40999888');
    expect(screen.queryByTestId('proveedor-picker-fila-P-001')).toBeNull();
    expect(screen.getByTestId('proveedor-picker-fila-P-002')).toBeTruthy();

    fireEvent.changeText(screen.getByTestId('proveedor-picker-buscar'), 'norte');
    expect(screen.getByTestId('proveedor-picker-fila-P-001')).toBeTruthy();
    expect(screen.queryByTestId('proveedor-picker-fila-P-002')).toBeNull();

    fireEvent.press(screen.getByTestId('proveedor-picker-fila-P-001'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(PROV_NORTE);
  });

  it('keeps transport error retryable and distinct from empty, without leaking raw error text', async () => {
    nextResponse = { data: null, error: { message: 'INTERNAL_SECRET_RLS_DETAIL' } };
    renderWithProviders(
      <ProveedorPickerModal visible onClose={jest.fn()} onSelect={jest.fn()} />,
    );

    await screen.findByTestId('proveedor-picker-error');
    expect(screen.queryByTestId('proveedor-picker-vacio')).toBeNull();
    expect(JSON.stringify(screen.toJSON())).not.toContain('INTERNAL_SECRET_RLS_DETAIL');

    nextResponse = { data: [PROV_NORTE], error: null };
    await act(async () => {
      fireEvent.press(screen.getByTestId('proveedor-picker-reintentar'));
    });

    await screen.findByTestId('proveedor-picker-fila-P-001');
    expect(screen.queryByTestId('proveedor-picker-error')).toBeNull();
  });

  it('keeps genuine empty catalog distinct from search-empty results', async () => {
    nextResponse = { data: [], error: null };
    const view = renderWithProviders(
      <ProveedorPickerModal visible onClose={jest.fn()} onSelect={jest.fn()} />,
    );

    await screen.findByTestId('proveedor-picker-vacio');
    expect(screen.queryByTestId('proveedor-picker-sin-resultados')).toBeNull();
    view.unmount();

    nextResponse = { data: [PROV_NORTE], error: null };
    renderWithProviders(
      <ProveedorPickerModal visible onClose={jest.fn()} onSelect={jest.fn()} />,
    );
    await screen.findByTestId('proveedor-picker-fila-P-001');

    fireEvent.changeText(screen.getByTestId('proveedor-picker-buscar'), 'ZZZ-NO-EXISTE');
    expect(screen.getByTestId('proveedor-picker-sin-resultados')).toBeTruthy();
    expect(screen.queryByTestId('proveedor-picker-vacio')).toBeNull();
  });

  it('closes cleanly without selecting and resets search on reopen', async () => {
    const onClose = jest.fn();
    const onSelect = jest.fn();
    const view = renderWithProviders(
      <ProveedorPickerModal visible onClose={onClose} onSelect={onSelect} />,
    );

    await screen.findByTestId('proveedor-picker-fila-P-001');
    fireEvent.changeText(screen.getByTestId('proveedor-picker-buscar'), 'norte');
    fireEvent.press(screen.getByTestId('proveedor-picker-cerrar'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();

    view.rerenderUi(<ProveedorPickerModal visible={false} onClose={onClose} onSelect={onSelect} />);
    view.rerenderUi(<ProveedorPickerModal visible onClose={onClose} onSelect={onSelect} />);
    await screen.findByTestId('proveedor-picker-fila-P-002');
    expect(screen.getByTestId('proveedor-picker-buscar').props.value).toBe('');
  });

  it('omits supplier creation by default and renders it only when canCreate and onCreate are provided', async () => {
    const view = renderWithProviders(
      <ProveedorPickerModal visible onClose={jest.fn()} onSelect={jest.fn()} />,
    );
    await screen.findByTestId('proveedor-picker-fila-P-001');
    expect(screen.queryByTestId('proveedor-picker-nuevo')).toBeNull();
    expect(screen.queryByText('Nuevo proveedor')).toBeNull();

    const onCreate = jest.fn();
    view.rerenderUi(
      <ProveedorPickerModal visible canCreate={false} onClose={jest.fn()} onSelect={jest.fn()} onCreate={onCreate} />,
    );
    expect(screen.queryByTestId('proveedor-picker-nuevo')).toBeNull();

    view.rerenderUi(
      <ProveedorPickerModal visible canCreate onClose={jest.fn()} onSelect={jest.fn()} onCreate={onCreate} />,
    );
    fireEvent.press(screen.getByTestId('proveedor-picker-nuevo'));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
