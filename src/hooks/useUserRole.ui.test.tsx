import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import { useUserRole, publishRoleSessionUserId, clearRoleCache } from './useUserRole';

const mockProfileCalls: string[] = [];

jest.mock('../demo/useDemoStore', () => ({
  isDemoActive: () => false,
  DEMO_USER_ID: 'demo-user-id',
  DEMO_PROFILE: { id: 'demo-user-id', role: 'admin', is_active: true },
}));

jest.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({
        data: { session: { user: { id: 'user-1' } } },
      }),
    },
    from: (table: string) => ({
      select: () => ({
        eq: (_col: string, id: string) => ({
          single: () => {
            mockProfileCalls.push(`${table}:${id}`);
            return Promise.resolve({
              data: {
                id,
                role: 'admin',
                is_active: true,
                email: 'admin@admin.com',
                display_name: 'Gustavo',
              },
              error: null,
            });
          },
        }),
      }),
    }),
  },
}));

const clients: QueryClient[] = [];

function createWrapper(): React.FC<{ children: React.ReactNode }> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000, gcTime: 60_000 } },
  });
  clients.push(client);
  return function Wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  mockProfileCalls.length = 0;
  clearRoleCache();
});

afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  clearRoleCache();
});

it('shares one cached profiles query across explicit and implicit useUserRole callers', async () => {
  publishRoleSessionUserId('user-1');

  const { result } = renderHook(
    () => ({
      explicit: useUserRole('user-1'),
      implicit: useUserRole(),
    }),
    { wrapper: createWrapper() },
  );

  await waitFor(() => {
    expect(result.current.explicit.isSuccess).toBe(true);
    expect(result.current.implicit.isSuccess).toBe(true);
  });

  expect(mockProfileCalls).toEqual(['profiles:user-1']);
  expect(result.current.explicit.data?.role).toBe('admin');
  expect(result.current.implicit.data?.role).toBe('admin');
});
