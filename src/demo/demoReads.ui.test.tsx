import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeContext';
import { useVentasSearchSummary } from '../hooks/useVentasHoy';
import { useProfitMonthly } from '../hooks/useProfitSummary';
import { useProveedorElegible } from '../hooks/useProveedorElegible';
import SeleccionarCliente from '../../app/seleccionar-cliente';
import PedidosView from '../components/PedidosView';
import ComprasView from '../components/ComprasView';
import { PresupuestoEditModal } from '../components/PresupuestoEditModal';
import { demoClientes, demoProductos } from './demoData';

// Demo mode has no JWT, so none of these screens may query Supabase with the anon key.
// Outside demo mode the exact query chains must stay as they were.

let mockDemo = false;
let mockQueries: string[] = [];
const mockUpdateItem = jest.fn();
const mockAddItem = jest.fn();
let mockPedidoItems: Array<Record<string, unknown>> = [];

jest.mock('../lib/supabase', () => {
  const chain = (start: string) => {
    const steps = [start];
    const index = mockQueries.push(start) - 1;
    const proxy: any = new Proxy({}, {
      get: (_target, prop: string) => {
        if (prop === 'then') {
          return (resolve: (v: unknown) => void) => resolve({ data: null, count: 0, error: null });
        }
        return (...args: unknown[]) => {
          steps.push(`${prop}(${args.map(a => JSON.stringify(a)).join(',')})`);
          mockQueries[index] = steps.join('.');
          return proxy;
        };
      },
    });
    return proxy;
  };
  return {
    supabase: {
      from: (table: string) => chain(`from(${table})`),
      rpc: (fn: string, args: unknown) => chain(`rpc(${fn},${JSON.stringify(args)})`),
      auth: { getUser: async () => ({ data: { user: null } }) },
    },
    getLocalDateStr: () => '2026-01-31',
    getDateDaysAgo: (n: number) => `D-${n}`,
  };
});
jest.mock('./useDemoStore', () => ({
  isDemoActive: () => mockDemo,
  useDemoStore: Object.assign(() => mockDemo, { getState: () => ({ isDemoMode: mockDemo }) }),
  DEMO_USER_ID: 'demo-user',
  DEMO_PROFILE: { id: 'demo-user' },
}));
jest.mock('expo-router', () => ({ router: { replace: jest.fn(), push: jest.fn() } }));
jest.mock('../components/RegistroClienteModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/RegistroProveedorModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/PedidoStatusModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/GuardarBorradorModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/FacturasProveedorModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/FacturaBorradoresBadge', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ProductoPickerModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ProveedorPickerModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/BarcodeScannerModal', () => ({ BarcodeScannerModal: () => null }));
jest.mock('../hooks/useDeviceSize', () => ({ useDeviceSize: () => ({ isDesktop: false }) }));
jest.mock('../hooks/useUserRole', () => ({
  useUserRole: () => ({ data: { role: 'admin' } }),
  isPrivilegedRole: () => true,
  canMakePedidos: () => true,
}));
jest.mock('../hooks/useTazas', () => ({ useTazas: () => ({ data: undefined }) }));
jest.mock('../hooks/usePresupuestoConfig', () => ({ usePresupuestoConfig: () => ({ data: undefined }) }));
jest.mock('../hooks/useProductos', () => ({
  useProductos: () => ({ productos: [], isLoading: false }),
  normalizeSearchTerm: (s: string) => s,
  isPlaceholder: () => false,
  buildBarcodeSearchVariants: (s: string) => [s],
}));
jest.mock('../hooks/useExistencias', () => ({ useExistencias: () => ({}), faltantePorNegativo: () => 0 }));
jest.mock('../hooks/useColisionesCodigo', () => ({ useColisionesCodigo: () => ({}), describirColision: () => '' }));
jest.mock('../hooks/useBorradores', () => ({ borradoresQueryKey: () => ['b'] }));
jest.mock('../hooks/usePresupuestoStore', () => ({
  usePresupuestoStore: () => ({ cliente: null, setCliente: jest.fn() }),
}));
jest.mock('../hooks/usePedido', () => {
  const state = () => ({
    items: mockPedidoItems, nota: '', titulo: '', clienteCodigo: null, clienteNombre: null,
    editingPedidoId: null, borradorId: null, updateItem: mockUpdateItem,
  });
  return { usePedido: Object.assign(() => state(), { getState: state }), precioManual: () => false };
});
jest.mock('../hooks/useCompra', () => ({
  useCompra: () => ({
    items: [], descuentosGenerales: [], nota: '', titulo: '', numeroDocumento: '',
    addItem: mockAddItem, autoSaveDraft: jest.fn(),
  }),
}));
const mockPresupuesto = {
  header: { id: 7, nota: '' },
  detail: [{ id: 1, codigo_producto: 'CEM-001', descripcion: 'Cemento', cantidad: 1, precio_unitario: 9 }],
};
jest.mock('../hooks/usePresupuestosHistory', () => ({
  usePresupuestoWithDetails: () => ({ data: mockPresupuesto, isLoading: false }),
}));
jest.mock('../hooks/useActualizarPresupuesto', () => ({
  useActualizarPresupuesto: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));

const clients: QueryClient[] = [];

function Providers({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(() => {
    const created = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    clients.push(created);
    return created;
  });
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>{children}</ThemeProvider>
    </QueryClientProvider>
  );
}

const settle = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

beforeEach(() => {
  mockDemo = false;
  mockQueries = [];
  mockPedidoItems = [];
  mockUpdateItem.mockClear();
  mockAddItem.mockClear();
});
afterEach(() => { clients.splice(0).forEach(client => client.clear()); });

describe('demo mode never queries Supabase', () => {
  beforeEach(() => { mockDemo = true; });

  it('client search screen lists demo clients', async () => {
    const view = render(<SeleccionarCliente />, { wrapper: Providers });
    await waitFor(() => expect(view.getByText(demoClientes[0].nombre)).toBeTruthy());
    expect(mockQueries).toEqual([]);
  });

  it('order client picker lists demo clients', async () => {
    const view = render(<PedidosView router={{}} />, { wrapper: Providers });
    fireEvent.press(view.getByText('Elegir cliente…'));
    await waitFor(() => expect(view.getByText(demoClientes[0].nombre)).toBeTruthy());
    expect(mockQueries).toEqual([]);
  });

  it('order price preload uses demo products', async () => {
    mockPedidoItems = [{ codigo_producto: 'CEM-001', descripcion: 'Cemento', cantidad: 1 }];
    render(<PedidosView router={{}} />, { wrapper: Providers });
    await waitFor(() => expect(mockUpdateItem).toHaveBeenCalledWith('CEM-001', {
      precio_base_usd: 9, costo_usd: 7, precio_unitario: 9,
    }));
    expect(mockQueries).toEqual([]);
  });

  it('new purchase product detects an existing code in the demo catalog', async () => {
    const view = render(<ComprasView router={{}} />, { wrapper: Providers });
    fireEvent.press(view.getByText('Producto nuevo'));
    fireEvent.changeText(view.getByPlaceholderText('Código del producto'), demoProductos[0].codigo_barras!);
    await settle(400);
    expect(view.getAllByText(new RegExp(demoProductos[0].codigo_interno)).length).toBeGreaterThan(0);
    expect(mockQueries).toEqual([]);
  });

  it('new purchase product final check stays local for an unknown code', async () => {
    const view = render(<ComprasView router={{}} />, { wrapper: Providers });
    fireEvent.press(view.getByText('Producto nuevo'));
    fireEvent.changeText(view.getByPlaceholderText('Código del producto'), 'NUEVO-1');
    await settle(400);
    fireEvent.press(view.getByText('Agregar a la compra'));
    await settle();
    expect(mockQueries).toEqual([]);
  });

  it('budget editor takes cost and price from demo products', async () => {
    const view = render(<PresupuestoEditModal presupuestoId={7} onClose={jest.fn()} />, { wrapper: Providers });
    await waitFor(() => expect(view.getByText('Cemento')).toBeTruthy());
    expect(mockQueries).toEqual([]);
  });

  it('sales search summary, monthly profit and supplier eligibility stay local', async () => {
    const view = renderHook(() => ({
      summary: useVentasSearchSummary('constructora', true),
      monthly: useProfitMonthly(),
      eligible: useProveedorElegible('CEM-001', true),
    }), { wrapper: Providers });
    await waitFor(() => {
      expect(view.result.current.summary.data?.todo).toBeGreaterThan(0);
      expect(view.result.current.monthly.data?.length).toBeGreaterThan(0);
      expect(view.result.current.eligible.data?.motivo).toBe('con_stock');
    });
    expect(mockQueries).toEqual([]);
  });
});

describe('logged-in queries are unchanged', () => {
  it('client search screen', async () => {
    render(<SeleccionarCliente />, { wrapper: Providers });
    await waitFor(() => expect(mockQueries).toEqual(['from(clientes).select("*").limit(30).order("nombre")']));
  });

  it('order price preload and client picker', async () => {
    mockPedidoItems = [{ codigo_producto: 'CEM-001', descripcion: 'Cemento', cantidad: 1 }];
    const view = render(<PedidosView router={{}} />, { wrapper: Providers });
    fireEvent.press(view.getByText('Elegir cliente…'));
    await waitFor(() => expect(mockQueries).toEqual([
      'from(productos).select("codigo_interno, precio_venta, costo").in("codigo_interno",["CEM-001"])',
      'from(clientes).select("codigo_cliente, nombre, rif").order("nombre",{"ascending":true}).limit(40)',
    ]));
  });

  it('new purchase product code checks', async () => {
    const view = render(<ComprasView router={{}} />, { wrapper: Providers });
    fireEvent.press(view.getByText('Producto nuevo'));
    fireEvent.changeText(view.getByPlaceholderText('Código del producto'), 'NUEVO-1');
    await settle(400);
    fireEvent.press(view.getByText('Agregar a la compra'));
    await settle();
    const check = 'from(productos).select("codigo_interno, descripcion")'
      + '.or("codigo_interno.ilike.NUEVO-1,codigo_barras.ilike.NUEVO-1").limit(1).maybeSingle()';
    expect(mockQueries).toEqual([check, check]);
  });

  it('budget editor product lookup', async () => {
    render(<PresupuestoEditModal presupuestoId={7} onClose={jest.fn()} />, { wrapper: Providers });
    await waitFor(() => expect(mockQueries).toEqual([
      'from(productos).select("codigo_interno, costo, precio_venta").in("codigo_interno",["CEM-001"])',
    ]));
  });

  it('sales search summary, monthly profit and supplier eligibility', async () => {
    renderHook(() => {
      useVentasSearchSummary('abc', true);
      useProfitMonthly();
      useProveedorElegible('CEM-001', true);
    }, { wrapper: Providers });
    const summary = (filter: string) => 'from(vw_ventas_usd).select("*",{"count":"exact","head":true}).eq("status",1)'
      + `${filter}.or("nombre_cliente.ilike.%abc%,documento.ilike.%abc%")`;
    await waitFor(() => expect([...mockQueries].sort()).toEqual([
      summary('.eq("fecha_emision","D-1")'),
      summary('.gte("fecha_emision","D-7")'),
      summary('.gte("fecha_emision","D-30")'),
      summary(''),
      'from(vw_profit_monthly).select("*").order("mes")',
      'rpc(proveedor_elegible,{"p_codigo":"CEM-001"})',
    ].sort()));
  });
});
