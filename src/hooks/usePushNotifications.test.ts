let effectCleanup: (() => void) | undefined;
let capturedEffect: (() => (() => void) | void) | undefined;
let authCallback: ((event: string, session: { user: { id: string } } | null) => void) | undefined;

const mockUpsert = jest.fn();
const mockGetSession = jest.fn();
const mockUnsubscribe = jest.fn();

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useEffect: (fn: () => (() => void) | void) => {
    capturedEffect = fn;
    effectCleanup = fn() || undefined;
  },
}));

jest.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
}));

jest.mock('../demo/useDemoStore', () => ({
  isDemoActive: () => false,
}));

jest.mock('../lib/crashLog', () => ({
  logBreadcrumb: jest.fn(),
}));

jest.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
      onAuthStateChange: (cb: (event: string, session: { user: { id: string } } | null) => void) => {
        authCallback = cb;
        return { data: { subscription: { unsubscribe: mockUnsubscribe } } };
      },
    },
    from: (table: string) => ({
      upsert: (payload: unknown, options: unknown) => mockUpsert(table, payload, options),
    }),
  },
}));

import { usePushNotifications, resetWebPushSyncState } from './usePushNotifications';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('usePushNotifications (web deduplication)', () => {
  const originalWindow = global.window;
  const originalNavigator = global.navigator;
  const originalNotification = (global as Record<string, unknown>).Notification;

  beforeEach(() => {
    resetWebPushSyncState();
    capturedEffect = undefined;
    effectCleanup = undefined;
    authCallback = undefined;
    mockUpsert.mockReset().mockResolvedValue({ error: null });
    mockUnsubscribe.mockReset();
    mockGetSession.mockReset().mockResolvedValue({
      data: { session: { user: { id: 'user-1' } } },
    });

    (global as Record<string, unknown>).window = {
      PushManager: function PushManager() {},
    };
    (global as Record<string, unknown>).navigator = {
      userAgent: 'jest-agent',
      serviceWorker: {
        ready: Promise.resolve({
          pushManager: {
            getSubscription: jest.fn().mockResolvedValue({
              toJSON: () => ({ endpoint: 'https://push.example/sub-1' }),
            }),
            subscribe: jest.fn(),
          },
        }),
      },
    };
    (global as Record<string, unknown>).Notification = {
      permission: 'granted',
    };
  });

  afterEach(() => {
    effectCleanup?.();
    (global as Record<string, unknown>).window = originalWindow;
    (global as Record<string, unknown>).navigator = originalNavigator;
    (global as Record<string, unknown>).Notification = originalNotification;
  });

  it('coalesces mount, INITIAL_SESSION, and SIGNED_IN into a single upsert', async () => {
    let resolveUpsert: ((value: { error: null }) => void) | undefined;
    mockUpsert.mockImplementationOnce(
      () => new Promise((resolve) => { resolveUpsert = resolve; }),
    );

    usePushNotifications();
    authCallback?.('INITIAL_SESSION', { user: { id: 'user-1' } });
    authCallback?.('SIGNED_IN', { user: { id: 'user-1' } });

    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(1);

    resolveUpsert?.({ error: null });
    await flushMicrotasks();

    authCallback?.('SIGNED_IN', { user: { id: 'user-1' } });
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(capturedEffect).toBeDefined();
  });

  it('ignores TOKEN_REFRESHED without firing another upsert', async () => {
    usePushNotifications();
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(1);

    authCallback?.('TOKEN_REFRESHED', { user: { id: 'user-1' } });
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(1);
  });

  it('resets dedupe state on SIGNED_OUT so the next SIGNED_IN upserts again', async () => {
    usePushNotifications();
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(1);

    authCallback?.('SIGNED_OUT', null);
    authCallback?.('SIGNED_IN', { user: { id: 'user-1' } });
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(2);
  });

  it('does not cache failed upserts so a subsequent retry succeeds', async () => {
    mockUpsert
      .mockResolvedValueOnce({ error: new Error('network failed') })
      .mockResolvedValueOnce({ error: null });

    usePushNotifications();
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(1);

    authCallback?.('SIGNED_IN', { user: { id: 'user-1' } });
    await flushMicrotasks();
    expect(mockUpsert).toHaveBeenCalledTimes(2);
  });
});
