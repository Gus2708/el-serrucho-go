import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import Dashboard from '../../app/(tabs)/index';
import { ThemeProvider } from '../theme/ThemeContext';

const mockRequests: string[] = [];
const mockDates = jest.requireActual('../lib/dates') as typeof import('../lib/dates');
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), useFocusEffect: () => {} }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
// Unrelated network widgets and native chart rendering are outside this screen scheduling test.
jest.mock('./SyncBadge', () => ({ SyncBadge: () => null }));
jest.mock('./TasaCard', () => ({ TasaCard: () => null }));
jest.mock('./PedidoFab', () => ({ PedidoFab: () => null }));
jest.mock('./SparklineChart', () => ({ SparklineChart: () => null }));
jest.mock('./GananciaChart', () => ({ GananciaChart: () => null }));
jest.mock('../lib/supabase', () => ({
  ...jest.requireActual('../lib/dates'),
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    rpc: (name: string, params: { p_day: string }) => {
      mockRequests.push(`${name}:${params.p_day}`);
      return Promise.resolve({ data: [{ hora: `${params.p_day}T10:00:00`, num_ventas: 1, ingreso_bruto: 10, num_items: 1, ganancia: 4 }], error: null });
    },
    from: (table: string) => {
      let lower = '';
      function response() {
        mockRequests.push(`${table}:${lower}`);
        let data: unknown = [{ dia: mockDates.getLocalDateStr(), num_ventas: 2, ingreso_bruto: 10, num_items: 3, ganancia: 4 }];
        if (table === 'profiles') data = { role: 'admin', is_active: true, display_name: 'Test Admin' };
        if (table === 'vw_dashboard_stats') data = { ganancia_hoy: 11, ganancia_ayer: 22, ganancia_semana: 33, ganancia_mes: 44 };
        return { data, count: 0, error: null };
      }
      const query = {
        select: () => query, eq: () => query, gte: (_column: string, value: string) => { lower = value; return query; },
        lte: () => query, order: async () => response(), single: async () => response(),
        then: (resolve: (value: ReturnType<typeof response>) => unknown) => Promise.resolve(response()).then(resolve),
      };
      return query;
    },
  },
}));

let client: QueryClient;
beforeEach(() => {
  mockRequests.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(['user-role', undefined], { role: 'admin', is_active: true, profile: { role: 'admin', is_active: true, display_name: 'Test Admin' } });
});
afterEach(() => { client.clear(); });

it('fetches only the selected period, retains daily activity and loads other periods on selection', async () => {
  const screen = render(<QueryClientProvider client={client}><ThemeProvider><Dashboard /></ThemeProvider></QueryClientProvider>);
  const initial = new Date().getHours() < 8 ? 'ayer' : 'dia';
  const initialDay = initial === 'ayer' ? mockDates.getDateDaysAgo(1) : mockDates.getLocalDateStr();
  await waitFor(() => expect(screen.getByText(initial === 'ayer' ? '$22.00' : '$11.00')).toBeTruthy());
  await waitFor(() => expect(mockRequests.filter(request => request.startsWith('get_profit_hourly:'))).toEqual([`get_profit_hourly:${initialDay}`]));
  expect(mockRequests.filter(request => request.startsWith('vw_profit_daily:'))).toEqual([`vw_profit_daily:${mockDates.getDateDaysAgo(7)}`]);
  expect(screen.getByText('2 facturas · ingreso $10.00')).toBeTruthy();
  fireEvent.press(screen.getByText('Mes'));
  await waitFor(() => expect(screen.getByText('$44.00')).toBeTruthy());
  await waitFor(() => expect(mockRequests.filter(request => request.startsWith('vw_profit_daily:'))).toHaveLength(2));
  fireEvent.press(screen.getByText('Semana'));
  await waitFor(() => expect(screen.getByText('$33.00')).toBeTruthy());
  fireEvent.press(screen.getAllByText(initial === 'ayer' ? 'Hoy' : 'Ayer')[0]);
  await waitFor(() => expect(screen.getByText(initial === 'ayer' ? '$11.00' : '$22.00')).toBeTruthy());
  await waitFor(() => expect(mockRequests.filter(request => request.startsWith('get_profit_hourly:'))).toHaveLength(2));
  expect(screen.getByText('2 facturas · ingreso $10.00')).toBeTruthy();
});
