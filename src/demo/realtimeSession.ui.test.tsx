import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react-native';
import { useRealtimeSync } from '../hooks/useRealtimeSync';

let mockDemo = false;
let mockAuthListener: (event: string, session: unknown) => void;
const mockUnsubscribe = jest.fn();
const mockChannels: string[] = [];
const mockRemoved: string[] = [];
const mockSetAuth = jest.fn();

jest.mock('../demo/useDemoStore', () => ({ isDemoActive: () => mockDemo }));
jest.mock('../utils/notifications', () => ({}));
jest.mock('../lib/supabase', () => ({
  supabase: {
    channel: (name: string) => {
      mockChannels.push(name);
      const channel = { name, on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeChannel: (channel: { name: string }) => { mockRemoved.push(channel.name); },
    realtime: { setAuth: (token: string) => mockSetAuth(token) },
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
        mockAuthListener = listener;
        return { data: { subscription: { unsubscribe: mockUnsubscribe } } };
      },
    },
  },
}));

const ALL_CHANNELS = ['global-db-changes', 'notificaciones-empleado', 'seguridad-spoof'];
const SESSION = { access_token: 'jwt-1' };

async function mount() {
  const client = new QueryClient();
  const view = renderHook(() => useRealtimeSync(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await new Promise(resolve => setImmediate(resolve));
  return view;
}

beforeEach(() => {
  mockDemo = false;
  mockChannels.length = 0;
  mockRemoved.length = 0;
  mockSetAuth.mockClear();
  mockUnsubscribe.mockClear();
});

it('does not subscribe without a session', async () => {
  await mount();
  mockAuthListener('INITIAL_SESSION', null);
  expect(mockChannels).toEqual([]);
});

it('subscribes once with the employee token when a session exists', async () => {
  await mount();
  mockAuthListener('INITIAL_SESSION', SESSION);
  mockAuthListener('TOKEN_REFRESHED', { access_token: 'jwt-2' });
  expect(mockChannels).toEqual(ALL_CHANNELS);
  expect(mockSetAuth.mock.calls).toEqual([['jwt-1'], ['jwt-2']]);
});

it('removes the channels on sign-out and subscribes again on sign-in', async () => {
  await mount();
  mockAuthListener('SIGNED_IN', SESSION);
  mockAuthListener('SIGNED_OUT', null);
  expect(mockRemoved).toEqual(ALL_CHANNELS);
  mockAuthListener('SIGNED_IN', SESSION);
  expect(mockChannels).toEqual([...ALL_CHANNELS, ...ALL_CHANNELS]);
});

it('cleans up channels and the auth listener on unmount', async () => {
  const view = await mount();
  mockAuthListener('SIGNED_IN', SESSION);
  view.unmount();
  expect(mockRemoved).toEqual(ALL_CHANNELS);
  expect(mockUnsubscribe).toHaveBeenCalled();
});

it('never subscribes in demo mode', async () => {
  mockDemo = true;
  await mount();
  expect(mockChannels).toEqual([]);
});
