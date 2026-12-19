import { scaleFont } from '../src/theme/responsive';
import { useEffect, useState } from 'react';
import { Slot, useRouter, useSegments } from 'expo-router';
import Head from 'expo-router/head';

// Web only: remove input focus outline
if (typeof window !== 'undefined') {
  require('./global.css');
}
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Session } from '@supabase/supabase-js';
import { supabase } from '../src/lib/supabase';
import { clearRoleCache, publishRoleSessionUserId } from '../src/hooks/useUserRole';
import { publishFacturaSession } from '../src/hooks/useFacturasProveedor';
import { ThemeProvider, useTheme } from '../src/theme/ThemeContext';
import { elSerrucho } from '../src/theme/brands/el-serrucho';
import { MOBILE_FRAME_WIDTH, FRAMED_BODY_CLASS, FRAME_WIDTH_CSS_VAR } from '../src/theme/layout';
import * as Font from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { ActivityIndicator, Platform, View, useWindowDimensions, Text, Pressable, AppState } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PressableScale } from '../src/components/PressableScale';
import { initCrashLog, logBreadcrumb } from '../src/lib/crashLog';
import { initAuditLog, notifyAuditSession } from '../src/lib/auditLog';
import * as Sentry from '@sentry/react-native';
import { isRunningInExpoGo } from 'expo';

// Sentry: Error Monitoring, Tracing y Session Replay
Sentry.init({
  dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
  enabled: Boolean(process.env.EXPO_PUBLIC_SENTRY_DSN),
  sendDefaultPii: true,
  // Light config: replay and profiling ran on the UI thread and are the prime
  // suspect for "no responde" (ANR) on mid-range Xiaomi/Poco devices.
  tracesSampleRate: 0.1,
  enableNativeFramesTracking: !isRunningInExpoGo(),
  environment: __DEV__ ? 'development' : 'production',
});

// Instalado lo antes posible: si el proceso muere más adelante (fuentes,
// auth, push), esto ya está armado para subir el rastro apenas la app reabra.
initCrashLog();
initAuditLog();

// SplashScreen is a no-op on web
if (Platform.OS !== 'web') {
  SplashScreen.preventAutoHideAsync().catch(() => {});
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      gcTime: 24 * 60 * 60_000,       // >= maxAge del persister (los datos restaurados no se recolectan antes de usarse)
      refetchOnWindowFocus: false,    // Prevents flickering/reloading when switching windows
      refetchOnReconnect: 'always',   // Refresh data when coming back online
      networkMode: 'offlineFirst',    // Use cache first, then try network
    },
  },
});

// ── Persistencia del cache de queries ──
// Al reabrir la app (PWA o nativa), el dashboard pinta al instante con los
// últimos datos conocidos mientras refetchea en background. Solo se persisten
// las queries chicas del dashboard — nunca las listas infinitas (productos /
// ventas) que pueden crecer sin límite.
// AsyncStorage usa localStorage en web y almacenamiento nativo en Android/iOS.
const PERSISTED_QUERY_KEYS = new Set([
  'profit-summary',
  'profit-daily',
  'profit-hourly',
  'tazas-actual',
  'user-role',
  'top-productos',
  'velocidad',
  'atenciones-count',
  'sync-status',
]);

const queryPersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: 'serrucho-query-cache-v1',
  throttleTime: 2000,
});

const persistOptions = {
  persister: queryPersister,
  maxAge: 24 * 60 * 60_000,
  buster: 'v1.2.25',
  dehydrateOptions: {
    shouldDehydrateQuery: (query: { state: { status: string }; queryKey: readonly unknown[] }) =>
      query.state.status === 'success' && PERSISTED_QUERY_KEYS.has(String(query.queryKey[0])),
  },
};

import { useUserRole } from '../src/hooks/useUserRole';
import { usePWAInstallStore } from '../src/hooks/usePWAInstall';
import { useDemoStore, DEMO_SESSION } from '../src/demo/useDemoStore';
import AppUpdateModal from '../src/components/AppUpdateModal';
import { useAppUpdateStore } from '../src/hooks/useAppUpdate';

function AuthGuard({ session, ready }: { session: Session | null; ready: boolean }) {
  const [hardTimeout, setHardTimeout] = useState(false);
  const segments = useSegments();
  const router   = useRouter();
  const { colors } = useTheme();
  const isDemoMode = useDemoStore(s => s.isDemoMode);
  const { data: roleData, isLoading: roleLoading, isError: roleError } = useUserRole(session?.user?.id);

  useEffect(() => {
    const timer = setTimeout(() => {
      setHardTimeout(true);
    }, 3000); // 3s — faster fallthrough for slow networks
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    // Si no estamos listos (fuentes/auth), no hacemos nada
    if (!ready) return;
    
    // Cast a string[] porque typedRoutes restringe los valores de segments al
    // enum de rutas y no permite comparar contra '' o length 0.
    const segs = segments as string[];
    const inAuth = segs[0] === '(auth)';
    const isRoot = segs.length === 0;
    // Expo Router can sometimes represent index as [''] or []
    const isIndex = segs.length === 1 && segs[0] === '';

    if (isDemoMode) {
      if (inAuth || isRoot || isIndex) {
        router.replace('/(tabs)');
      }
      return;
    }

    if (!session) {
      // Case 1: No session -> Mandar a login si no está ahí
      if (!inAuth) {
        router.replace('/(auth)/login');
      }
    } else {
      // Case 2: Hay sesión pero estamos cargando el rol (con margen de 3s)
      if (roleLoading && !hardTimeout) return;

      // Case 3: Role loaded successfully
      if (roleData) {
        if (!roleData.is_active) {
          // ── Offline safety check ──
          // If we're offline (or the role fetch errored), DON'T redirect to pending.
          // The user had a valid session — trust it until we can verify online.
          const isOffline = Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine;
          if (isOffline || roleError) {
            // Let the user through — they have a valid JWT session
            if (inAuth || isRoot || isIndex) {
              router.replace('/(tabs)');
            }
          } else {
            // Online and confirmed not active → pending screen
            if (segs[segs.length - 1] !== 'pending') {
              router.replace('/(auth)/pending');
            }
          }
        } else {
          // Usuario activo -> Solo redireccionar si está en auth o en la raíz absoluta
          if (inAuth || isRoot || isIndex) {
            router.replace('/(tabs)');
          }
        }
      } else if (hardTimeout) {
        // Case 4: Role never loaded (timeout hit) — let user through if they have a session
        // This handles the scenario where the network is completely down.
        if (session && (inAuth || isRoot || isIndex)) {
          router.replace('/(tabs)');
        }
      }
    }
  }, [session, ready, segments, roleData, roleLoading, roleError, hardTimeout, isDemoMode]);

  // Pantalla de carga mientras se decide el destino
  // El hardTimeout asegura que si el rol tarda más de 3s, pasamos igual
  if (!ready || (session && roleLoading && !hardTimeout)) {
    return (
      <View style={{ flex: 1, backgroundColor: colors?.bg || '#010100', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
        <ActivityIndicator size="large" color={colors?.primary || '#fbbf24'} />
        {hardTimeout && (
          <Pressable 
            onPress={() => {
              if (Platform.OS === 'web') window.location.reload();
            }}
            style={{ marginTop: 20, padding: 10, backgroundColor: colors?.surface || '#111', borderRadius: 8, borderWidth: 1, borderColor: colors?.border || '#333' }}
          >
            <Text style={{ color: colors?.primary || '#fbbf24', fontSize: scaleFont(14) }}>Recargar aplicación</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return <Slot />;
}

import { useRealtimeSync } from '../src/hooks/useRealtimeSync';
import { usePushNotifications } from '../src/hooks/usePushNotifications';
import { useForegroundRefresh } from '../src/hooks/useForegroundRefresh';
import { useSessionEnforcer } from '../src/hooks/useSessionEnforcer';

function RealtimeInitializer({ children }: { children: React.ReactNode }) {
  useRealtimeSync();
  usePushNotifications();
  useForegroundRefresh();
  return <>{children}</>;
}

function AndroidUpdateChecker({ ready }: { ready: boolean }) {
  const checkForUpdates = useAppUpdateStore((s) => s.checkForUpdates);

  useEffect(() => {
    if (Platform.OS !== 'android' || !ready) return;

    const timer = setTimeout(() => {
      checkForUpdates(false).catch(() => {});
    }, 600);

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        checkForUpdates(false).catch(() => {});
      }
    });

    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [ready, checkForUpdates]);

  return <AppUpdateModal />;
}

function UpdateToast() {
  const hasUpdate = usePWAInstallStore(state => state.hasUpdate);
  const { colors } = useTheme();

  if (!hasUpdate) return null;

  const handleUpdate = () => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(registrations => {
        for (const reg of registrations) {
          if (reg.waiting) {
            reg.waiting.postMessage('skipWaiting');
          }
        }
        setTimeout(() => {
          window.location.reload();
        }, 200);
      });
    }
  };

  return (
    <View style={{
      position: 'absolute',
      bottom: 90,
      left: 16,
      right: 16,
      backgroundColor: '#1E1E1E',
      borderWidth: 1,
      borderColor: colors?.primary || '#F5B200',
      borderRadius: 14,
      padding: 14,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.3,
      shadowRadius: 5,
      elevation: 6,
      zIndex: 9999,
    }}>
      <View style={{ flex: 1, marginRight: 12 }}>
        <Text style={{ color: '#FFFFFF', fontSize: scaleFont(13), fontFamily: 'JetBrainsMono_700Bold', marginBottom: 2 }}>
          Nueva versión disponible
        </Text>
        <Text style={{ color: '#888888', fontSize: scaleFont(10), fontFamily: 'JetBrainsMono_400Regular' }}>
          Instala la última actualización para aplicar las mejoras.
        </Text>
      </View>
      <PressableScale
        onPress={handleUpdate}
        style={{
          backgroundColor: colors?.primary || '#F5B200',
          paddingVertical: 8,
          paddingHorizontal: 14,
          borderRadius: 8,
        }}
      >
        <Text style={{ color: '#0C0C0C', fontSize: scaleFont(11), fontFamily: 'JetBrainsMono_700Bold' }}>
          ACTUALIZAR
        </Text>
      </PressableScale>
    </View>
  );
}

function RootLayout() {
  const isDemoMode = useDemoStore(s => s.isDemoMode);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [failsafeActive, setFailsafeActive] = useState(false);
  const { width: windowWidth } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && windowWidth >= 768;

  const activeSession = isDemoMode ? DEMO_SESSION : session;

  // Marco mobile forzado en escritorio: modo demo o pantalla de login.
  const isRecruiterOnPc = Platform.OS === 'web' && isDesktop && (isDemoMode || !session);

  // Los Modal de React Native se montan en un portal colgado de <body>, fuera
  // del marco. Marcamos el body para que el CSS de +html.tsx los recorte.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;

    document.documentElement.style.setProperty(FRAME_WIDTH_CSS_VAR, `${MOBILE_FRAME_WIDTH}px`);
    document.body.classList.toggle(FRAMED_BODY_CLASS, isRecruiterOnPc);

    return () => {
      document.body.classList.remove(FRAMED_BODY_CLASS);
    };
  }, [isRecruiterOnPc]);

  // PWA life-cycle and event capturing
  useEffect(() => {
    if (Platform.OS !== 'web') return;

    if (typeof document !== 'undefined' && document.title !== 'El Serrucho GO') {
      document.title = 'El Serrucho GO';
    }

    // 1. Detección de display-mode standalone
    const checkStandalone = () => {
      const isStandalone = 
        window.matchMedia('(display-mode: standalone)').matches ||
        (navigator as any).standalone === true ||
        document.referrer.includes('android-app://');
      usePWAInstallStore.getState().setIsStandalone(isStandalone);
    };
    checkStandalone();

    // Escuchar si cambia el modo de despliegue
    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', checkStandalone);
    }

    // 2. Escuchar beforeinstallprompt
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      usePWAInstallStore.getState().setDeferredPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);

    // Escuchar si ya se instaló desde el navegador
    const handleAppInstalled = () => {
      console.log('PWA app installed successfully');
      usePWAInstallStore.getState().setDeferredPrompt(null);
      usePWAInstallStore.getState().setIsStandalone(true);
    };
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', checkStandalone);
      }
    };
  }, []);

  // Carga de fuentes JetBrains Mono Locales (Máxima performance)
  const [fontsLoaded, fontError] = Font.useFonts({
    'JetBrainsMono_400Regular': require('../assets/fonts/JetBrainsMono_400Regular.ttf'),
    'JetBrainsMono_500Medium':  require('../assets/fonts/JetBrainsMono_500Medium.ttf'),
    'JetBrainsMono_600SemiBold': require('../assets/fonts/JetBrainsMono_600SemiBold.ttf'),
    'JetBrainsMono_700Bold':     require('../assets/fonts/JetBrainsMono_700Bold.ttf'),
  });

  useEffect(() => {
    if (fontError) {
      console.warn('Error cargando fuentes locales:', fontError);
    }
  }, [fontError]);

  useEffect(() => {
    // ── FALLSAFE GLOBAL ──
    // Si pasados 2.5 segundos la app no ha cargado (fuentes o auth), 
    // forzamos la entrada para que el usuario no quede bloqueado.
    const globalTimeout = setTimeout(() => {
      setFailsafeActive(true);
      setAuthReady(true); // También forzamos authReady
    }, 2500);

    // ── INICIALIZACIÓN AUTH ──
    let lastSeenAuthUserId: string | null = null;
    logBreadcrumb('auth: getSession iniciado');
    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (error) {
          // Token expirado o revocado en el backend: limpiar storage local
          logBreadcrumb('auth: getSession error', { error: error.message });
          supabase.auth.signOut().catch(() => {});
          lastSeenAuthUserId = null;
          publishRoleSessionUserId(undefined);
          setSession(null);
          publishFacturaSession(null);
        } else {
          logBreadcrumb('auth: getSession resuelto', { haySesion: !!data.session });
          lastSeenAuthUserId = data.session?.user?.id ?? null;
          publishRoleSessionUserId(data.session?.user?.id);
          setSession(data.session);
          publishFacturaSession(data.session);
          notifyAuditSession('BOOT_SESSION', data.session);
        }
      })
      .catch((err) => {
        logBreadcrumb('auth: excepcion en getSession', { error: String(err?.message || err) });
        console.warn('Supabase initialization error (clearing dead session):', err?.message || err);
        supabase.auth.signOut().catch(() => {});
        lastSeenAuthUserId = null;
        publishRoleSessionUserId(undefined);
        setSession(null);
        publishFacturaSession(null);
      })
      .finally(() => {
        setAuthReady(true);
      });

    // Suscripción a cambios de auth
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, s) => {
      logBreadcrumb(`auth: evento ${event}`);
      const nextUserId = s?.user?.id ?? null;
      const userChanged = nextUserId !== lastSeenAuthUserId;
      lastSeenAuthUserId = nextUserId;
      publishRoleSessionUserId(s?.user?.id);
      setSession(s);
      // The invoice editors check this account before every send and local write.
      publishFacturaSession(s);
      notifyAuditSession(event, s);

      // Al iniciar sesión o cambiar de cuenta, invalidamos auth y rol.
      // Evitamos invalidar en INITIAL_SESSION para no duplicar la carga inicial.
      if (event === 'SIGNED_IN' && userChanged) {
        queryClient.invalidateQueries({ queryKey: ['auth-session'] });
        queryClient.invalidateQueries({ queryKey: ['user-role'] });
      } else if (event === 'SIGNED_OUT') {
        queryClient.clear();
        clearRoleCache();
      }
    });

    return () => {
      clearTimeout(globalTimeout);
      subscription.unsubscribe();
    };
  }, []);

  // Single-device login: reclama allowed_sid, escucha cambios y firma fuera
  // si otro dispositivo se queda con la sesión.
  useSessionEnforcer(activeSession);

  // La app está lista si:
  // 1. En web/PWA no bloqueamos el primer render esperando fuentes TTF (hacen swap al llegar).
  // 2. En nativo esperamos auth + fuentes locales embebidas.
  // 3. O si el failsafe se activó (evita muerte por splash).
  const isAppReady =
    !!failsafeActive ||
    (Platform.OS === 'web'
      ? !!authReady
      : (!!authReady && (!!fontsLoaded || !!fontError)));

  useEffect(() => {
    if (!isAppReady) {
      console.log(`[Boot] Waiting for: ${!authReady ? 'Auth ' : ''}${(!fontsLoaded && !fontError) ? 'Fonts' : ''}`);
    } else {
      console.log('[Boot] App Ready!');
    }
  }, [authReady, fontsLoaded, fontError, failsafeActive]);

  useEffect(() => {
    if (isAppReady) {
      // Pequeño delay para asegurar que el frame se renderice antes de ocultar
      const h = setTimeout(() => {
        SplashScreen.hideAsync().catch(() => {});
        if (Platform.OS === 'web') {
          // Registro de Service Worker para PWA
          // Registro de Service Worker para PWA
          if ('serviceWorker' in navigator) {
            const register = () => {
              navigator.serviceWorker.register('/service-worker.js').then((reg) => {
                console.log('SW Registered');
                
                // Detectar si hay una actualización disponible esperando activación
                if (reg.waiting) {
                  usePWAInstallStore.getState().setHasUpdate(true);
                }

                // Escuchar futuras actualizaciones
                reg.addEventListener('updatefound', () => {
                  const newWorker = reg.installing;
                  if (newWorker) {
                    newWorker.addEventListener('statechange', () => {
                      if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                        console.log('Nueva versión de PWA disponible para actualizar');
                        usePWAInstallStore.getState().setHasUpdate(true);
                      }
                    });
                  }
                });
              }).catch((err) => {
                console.log('SW Registration Failed', err);
              });
            };

            if (document.readyState === 'complete') {
              register();
            } else {
              window.addEventListener('load', register);
            }
          }
        }
      }, 50);
      return () => clearTimeout(h);
    }
  }, [isAppReady]);

  const inner = (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
          <RealtimeInitializer>
            <ThemeProvider>
              <>
                <Head>
                  <title>El Serrucho GO</title>
                </Head>
                <AuthGuard session={activeSession} ready={isAppReady} />
                <UpdateToast />
                <AndroidUpdateChecker ready={isAppReady} />
              </>
            </ThemeProvider>
          </RealtimeInitializer>
        </PersistQueryClientProvider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );

  if (Platform.OS === 'web') {
    // Forzamos la vista mobile centrada, donde la app luce con sus proporciones
    // ideales, para quien la abre desde un monitor de PC.
    if (isRecruiterOnPc) {
      return (
        <View style={{
          flex: 1,
          backgroundColor: '#000000',
          alignItems: 'center',
          justifyContent: 'center',
        }}>
          <View style={{
            width: '100%',
            maxWidth: MOBILE_FRAME_WIDTH,
            height: '100%',
            backgroundColor: elSerrucho.colors.bg,
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderColor: elSerrucho.colors.surfaceAlt,
            overflow: 'hidden',
          }}>
            {inner}
          </View>
        </View>
      );
    }

    // Desktop: full viewport with dark background so the area beyond
    // CONTENT_MAX_WIDTH does not flash white
    if (isDesktop) {
      return (
        <View style={{ flex: 1, backgroundColor: '#010100' }}>
          {inner}
        </View>
      );
    }

    // Verificación crítica de variables de entorno en Web
    if (!process.env.EXPO_PUBLIC_SUPABASE_URL || !process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY) {
      return (
        <View style={{ flex: 1, backgroundColor: '#010100', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <Text style={{ color: '#ef4444', textAlign: 'center', fontSize: scaleFont(16), fontWeight: 'bold' }}>Error de Configuración</Text>
          <Text style={{ color: '#9ca3af', textAlign: 'center', marginTop: 10 }}>Faltan las variables de entorno de Supabase en el servidor.</Text>
        </View>
      );
    }

    // Mobile/PWA: full screen
    return (
      <View style={{ flex: 1, backgroundColor: '#010100' }}>
        {inner}
      </View>
    );
  }

  return inner;
}

export default Sentry.wrap(RootLayout);

