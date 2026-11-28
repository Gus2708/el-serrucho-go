import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeContext';
import Ordenes from '../../app/(tabs)/ordenes';
import AprobacionesView from '../components/AprobacionesView';
import ComprasHistorialView from '../components/ComprasHistorialView';
import DirectorioView from '../components/DirectorioView';
import PedidosHistorialView from '../components/PedidosHistorialView';
import { notify } from '../lib/notify';
import { useFallas } from '../hooks/useFallas';
import { useOrdenCambioDetalle } from '../hooks/useOrdenCambioDetalle';

// Screens open their realtime channels only with an authenticated session, never in demo mode.

let mockDemo = false;
let mockAuthListeners: Array<(event: string, session: unknown) => void> = [];
let mockChannels: Array<{ name: string; on: unknown[]; subscribed: boolean }> = [];
let mockRemoved: string[] = [];
let mockHandlers: Array<(payload: unknown) => void> = [];
const mockSetAuth = jest.fn();

jest.mock('../lib/supabase', () => {
  const query: any = new Proxy({}, {
    get: (_target, prop) => (prop === 'then'
      ? (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
      : () => query),
  });
  return {
    supabase: {
      from: () => query,
      channel: (name: string) => {
        const record = { name, on: [] as unknown[], subscribed: false };
        mockChannels.push(record);
        const channel = {
          name,
          on: (type: string, filter: unknown, handler: (payload: unknown) => void) => {
            record.on.push([type, filter]);
            mockHandlers.push(handler);
            return channel;
          },
          subscribe: () => { record.subscribed = true; return channel; },
        };
        return channel;
      },
      removeChannel: (channel: { name: string }) => { mockRemoved.push(channel.name); },
      realtime: { setAuth: (token: string) => mockSetAuth(token) },
      auth: {
        onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
          mockAuthListeners.push(listener);
          return {
            data: {
              subscription: {
                unsubscribe: () => { mockAuthListeners = mockAuthListeners.filter(l => l !== listener); },
              },
            },
          };
        },
      },
    },
    getLocalDateStr: () => '2026-01-31',
    getDateDaysAgo: (n: number) => `D-${n}`,
  };
});
jest.mock('./useDemoStore', () => ({ isDemoActive: () => mockDemo }));
jest.mock('./demoData', () => ({ getDemoOrdenItems: () => [] }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useLocalSearchParams: () => ({ tab: 'historial' }),
  useFocusEffect: () => {},
}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-print', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-native-reanimated', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: () => ({}),
    useReducedMotion: () => true,
    cancelAnimation: () => {},
    withDelay: (_ms: number, value: unknown) => value,
    withTiming: (value: unknown) => value,
    Easing: { bezier: () => () => 0, out: () => () => 0, inOut: () => () => 0, in: () => () => 0 },
  };
});
jest.mock('../components/PressableScale', () => ({ PressableScale: () => null }));
jest.mock('../lib/notify', () => ({ notify: jest.fn(), confirm: jest.fn() }));
jest.mock('../lib/auditLog', () => ({ trackAuditEvent: jest.fn() }));
jest.mock('../utils/pdfGenerator', () => ({}));
jest.mock('../hooks/useDeviceSize', () => ({ useDeviceSize: () => ({ isDesktop: false }) }));
jest.mock('../hooks/useInventarioStore', () => ({ useInventarioStore: () => jest.fn() }));
jest.mock('../hooks/useOrdenCambio', () => ({ useOrdenCambio: () => ({ items: [] }) }));
jest.mock('../hooks/useUserRole', () => ({
  useUserRole: () => ({ data: { role: 'admin' } }),
  isPrivilegedRole: () => true,
  canMakePedidos: () => true,
}));
jest.mock('../hooks/usePedido', () => ({ usePedido: () => jest.fn() }));
jest.mock('../hooks/useCompra', () => ({ useCompra: () => jest.fn() }));
jest.mock('../hooks/useOrdenesHistory', () => ({ useOrdenesHistory: () => ({ data: [], refetch: jest.fn() }) }));
jest.mock('../hooks/usePresupuestosHistory', () => ({ usePresupuestosHistory: () => ({ refetch: jest.fn() }) }));
jest.mock('../hooks/useComprasHistory', () => ({ useComprasHistory: () => ({ data: [], refetch: jest.fn() }) }));
jest.mock('../hooks/usePedidosHistory', () => ({ usePedidosHistory: () => ({ data: [], refetch: jest.fn() }) }));
jest.mock('../hooks/useAprobaciones', () => ({
  useAprobaciones: () => ({ data: [], refetch: jest.fn() }),
  useAprobarOrden: () => ({}),
  useRechazarOrden: () => ({}),
}));
jest.mock('../hooks/useRegistrosDirectorio', () => ({
  useRegistrosDirectorio: () => ({ data: [], refetch: jest.fn() }),
}));
jest.mock('../components/PresupuestoView', () => () => null);
jest.mock('../components/FallasView', () => () => null);
jest.mock('../components/OrdenCambioDetailModal', () => ({ OrdenCambioDetailModal: () => null }));
jest.mock('../components/PresupuestoEditModal', () => ({ PresupuestoEditModal: () => null }));
jest.mock('../components/DraftRestoreBanner', () => ({ DraftRestoreBanner: () => null }));
jest.mock('../components/ComprasView', () => () => null);
jest.mock('../components/BorradoresView', () => () => null);
jest.mock('../components/PedidoStatusModal', () => () => null);
const PedidoStatusModal = jest.requireActual('../components/PedidoStatusModal').default;
const RegistroStatusModal = jest.requireActual('../components/RegistroStatusModal').default;
jest.mock('../components/RegistroClienteModal', () => () => null);
jest.mock('../components/RegistroProveedorModal', () => () => null);

const SESSION = { access_token: 'jwt-1' };

const changes = (table: string, filter?: string) =>
  ['postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }];

function hookScreen(useHook: () => unknown) {
  return function HookScreen() {
    useHook();
    return null;
  };
}

const FallasHook = hookScreen(() => useFallas());
const DetalleHook = hookScreen(() => useOrdenCambioDetalle(7));

const PedidoModal = () => <PedidoStatusModal visible pedidoId={7} onClose={() => {}} />;
const registroModal = (tipo: 'cliente' | 'proveedor') => function RegistroModal() {
  return (
    <RegistroStatusModal visible tipo={tipo} registroId={7} initialNombre="ACME" initialRif="J-1" onClose={() => {}} />
  );
};

const SCREENS: Array<[string, React.ComponentType, string, unknown[]]> = [
  ['ordenes history', Ordenes, 'historial-all-changes-sync',
    [changes('presupuestos'), changes('ordenes_cambio'), changes('compras_app'), changes('pedidos_app')]],
  ['AprobacionesView', AprobacionesView, 'aprobaciones-sync', [changes('ordenes_cambio')]],
  ['ComprasHistorialView', ComprasHistorialView, 'compras-history-changes', [changes('compras_app')]],
  ['DirectorioView', DirectorioView, 'directorio-realtime-all',
    [changes('registro_clientes_app'), changes('registro_proveedores_app'), changes('clientes'), changes('proveedores')]],
  ['PedidosHistorialView', PedidosHistorialView, 'pedidos-history-changes', [changes('pedidos_app')]],
  ['useFallas', FallasHook, 'fallas-sync', [changes('fallas_negocio')]],
  ['useOrdenCambioDetalle', DetalleHook, 'orden-items-7', [changes('ordenes_cambio_items', 'orden_id=eq.7')]],
  ['PedidoStatusModal', PedidoModal, 'status-pedidos_app-7', [changes('pedidos_app', 'id=eq.7')]],
  ['RegistroStatusModal cliente', registroModal('cliente'), 'status-registro_clientes_app-7',
    [changes('registro_clientes_app', 'id=eq.7')]],
  ['RegistroStatusModal proveedor', registroModal('proveedor'), 'status-registro_proveedores_app-7',
    [changes('registro_proveedores_app', 'id=eq.7')]],
];

const clients: QueryClient[] = [];

function mount(Screen: React.ComponentType) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider><Screen /></ThemeProvider>
    </QueryClientProvider>,
  );
}

const emit = (event: string, session: unknown) => mockAuthListeners.forEach(l => l(event, session));

beforeEach(() => {
  mockDemo = false;
  mockAuthListeners = [];
  mockChannels = [];
  mockRemoved = [];
  mockHandlers = [];
  mockSetAuth.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { clients.splice(0).forEach(client => client.clear()); });

describe.each(SCREENS)('%s realtime', (_label, Screen, name, subscriptions) => {
  it('opens no channel in demo mode', () => {
    mockDemo = true;
    mount(Screen);
    emit('INITIAL_SESSION', SESSION);
    expect(mockChannels).toEqual([]);
  });

  it('opens no channel without a session', () => {
    mount(Screen);
    emit('INITIAL_SESSION', null);
    expect(mockChannels).toEqual([]);
  });

  it('subscribes once with the employee token and cleans up', () => {
    const view = mount(Screen);
    emit('INITIAL_SESSION', SESSION);
    emit('TOKEN_REFRESHED', { access_token: 'jwt-2' });
    expect(mockChannels).toEqual([{ name, on: subscriptions, subscribed: true }]);
    expect(mockSetAuth.mock.calls).toEqual([['jwt-1'], ['jwt-2']]);

    view.unmount();
    expect(mockRemoved).toEqual([name]);
    expect(mockAuthListeners).toEqual([]);
  });

  it('removes the channel on sign-out', () => {
    mount(Screen);
    emit('SIGNED_IN', SESSION);
    emit('SIGNED_OUT', null);
    expect(mockRemoved).toEqual([name]);
  });
});

describe('status modals still apply realtime updates', () => {
  it('PedidoStatusModal announces the completed order', () => {
    mount(PedidoModal);
    emit('INITIAL_SESSION', SESSION);
    act(() => mockHandlers[0]({ new: { backend_status: 'completado', documento_hybrid: '55' } }));
    expect(notify).toHaveBeenCalledWith('¡Pedido en caja!', 'PED-0007 (Doc N° 55) listo para facturar.');
  });

  it('RegistroStatusModal shows the code assigned by the POS', () => {
    const view = mount(registroModal('cliente'));
    emit('INITIAL_SESSION', SESSION);
    act(() => mockHandlers[0]({ new: { backend_status: 'completado', codigo_cliente_hybrid: 'CLI-900' } }));
    expect(view.getByText(/CLI-900/)).toBeTruthy();
  });
});
