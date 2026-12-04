import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import { useProfitDaily, useProfitHourly, useProfitMonthly, useProfitSummary } from './useProfitSummary';

const mockWire = { calls: [] as string[], error: null as null | { message: string } };
let mockDemo = false;
jest.mock('../demo/useDemoStore', () => ({ isDemoActive: () => mockDemo }));
jest.mock('../lib/supabase', () => ({
  ...jest.requireActual('../lib/dates'),
  supabase: {
    rpc: (name: string, params: { p_day: string }) => {
      mockWire.calls.push(`${name}:${params.p_day}`);
      return Promise.resolve({ data: [{ hora: `${params.p_day}T10:00:00`, num_ventas: '2', ingreso_bruto: '10.25', num_items: '3', ganancia: '4.5' }], error: mockWire.error });
    },
    from: (table: string) => {
      mockWire.calls.push(table);
      const data = table === 'vw_profit_daily'
        ? [{ dia: '2026-03-08', num_ventas: '2', ingreso_bruto: '10', num_items: '3', ganancia: '4' }]
        : [{ mes: '2026-03', num_ventas: '2', ingreso_bruto: '10', costo_total: '6', ganancia: '4' }];
      const query = {
        select: () => query, gte: () => query, lte: () => query,
        order: () => Promise.resolve({ data: table === 'vw_profit_hourly' ? [] : data, error: null }),
        single: () => Promise.resolve({ data: { ganancia_hoy: '4', ingreso_hoy: '10', ventas_hoy: '2', items_hoy: '3', ticket_promedio: '5' }, error: null }),
      };
      return query;
    },
  },
}));

const clients: QueryClient[] = [];
function Wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [client] = React.useState(() => {
    const value = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    clients.push(value);
    return value;
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => { mockWire.calls = []; mockWire.error = null; mockDemo = false; });
afterEach(() => { clients.splice(0).forEach(client => client.clear()); });

it('loads hourly data through the date RPC while retaining numeric conversion and padded buckets', async () => {
  const { result } = renderHook(() => useProfitHourly('2026-03-08'), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.map(row => [new Date(row.hora).getHours(), row.num_ventas, row.ingreso_bruto, row.num_items, row.ganancia])).toEqual([
    [9, 0, 0, 0, 0], [10, 2, 10.25, 3, 4.5], [11, 0, 0, 0, 0],
  ]);
  expect(mockWire.calls).toEqual(['get_profit_hourly:2026-03-08']);
});

it('does not fetch disabled periods and surfaces RPC errors without masking them', async () => {
  const disabled = renderHook(() => useProfitHourly('2026-03-08', false), { wrapper: Wrapper });
  expect(disabled.result.current.fetchStatus).toBe('idle');
  expect(mockWire.calls).toEqual([]);
  mockWire.error = { message: 'Permission denied' };
  const { result } = renderHook(() => useProfitHourly('2026-03-08'), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error).toEqual({ message: 'Permission denied' });
});

it('retains daily, monthly and summary results used by other screens', async () => {
  const { result } = renderHook(() => ({ daily: useProfitDaily(30), monthly: useProfitMonthly(), summary: useProfitSummary() }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.summary.isSuccess && result.current.daily.isSuccess && result.current.monthly.isSuccess).toBe(true));
  expect(result.current.daily.data).toEqual([{ dia: '2026-03-08', num_ventas: 2, ingreso_bruto: 10, num_items: 3, ganancia: 4 }]);
  expect(result.current.monthly.data).toEqual([{ mes: '2026-03', num_ventas: 2, ingreso_bruto: 10, costo_total: 6, ganancia: 4 }]);
  expect(result.current.summary.data).toMatchObject({ ganancia_hoy: 4, ingreso_hoy: 10, ventas_hoy: 2, items_hoy: 3, ticket_promedio: 5 });
});

it('keeps demo hourly data local instead of calling the RPC', async () => {
  mockDemo = true;
  const { result } = renderHook(() => useProfitHourly('2026-03-08'), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockWire.calls).toEqual([]);
  expect(Array.isArray(result.current.data)).toBe(true);
});
