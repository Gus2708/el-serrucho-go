import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Platform } from 'react-native';
import { supabase, Profile, UserRole } from '../lib/supabase';
import { isDemoActive, DEMO_USER_ID, DEMO_PROFILE } from '../demo/useDemoStore';

// ── Offline cache for user role (Web/PWA only) ────────────────────────────────
const ROLE_CACHE_KEY    = 'serrucho:user-role';
const ROLE_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

type CachedRole = {
  role:      UserRole;
  is_active: boolean;
  profile:   Profile | null;
  cachedAt:  number;
};

/** admin o superempleado: pueden hacer write-back directo, compras y aprobar ajustes. */
export function isPrivilegedRole(role: UserRole | undefined | null): boolean {
  return role === 'admin' || role === 'superempleado';
}

/** Verifica si el usuario está activo y tiene permiso para hacer pedidos (semántica opt-out). */
export function canMakePedidos(userAuth?: { profile?: Profile | null; is_active?: boolean } | null): boolean {
  if (!userAuth || !userAuth.profile) return false;
  if (userAuth.is_active === false || userAuth.profile.is_active === false) return false;
  return userAuth.profile.notif_prefs?.pedidos !== false;
}

function saveRoleToLocal(data: { role: string; is_active: boolean; profile: Profile | null }) {
  if (Platform.OS !== 'web') return;
  try {
    const entry: CachedRole = {
      role:      data.role as UserRole,
      is_active: data.is_active,
      profile:   data.profile,
      cachedAt:  Date.now(),
    };
    localStorage.setItem(ROLE_CACHE_KEY, JSON.stringify(entry));
  } catch {}
}

function loadRoleFromLocal(): CachedRole | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = localStorage.getItem(ROLE_CACHE_KEY);
    if (!raw) return null;
    const parsed: CachedRole = JSON.parse(raw);
    if (!parsed.cachedAt) return null;
    if (Date.now() - parsed.cachedAt > ROLE_CACHE_TTL_MS) {
      localStorage.removeItem(ROLE_CACHE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isOffline(): boolean {
  if (Platform.OS !== 'web') return false;
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

let activeRoleUserId: string | undefined;
const roleUserListeners = new Set<() => void>();

export function publishRoleSessionUserId(userId: string | undefined): void {
  if (activeRoleUserId === userId) return;
  activeRoleUserId = userId;
  roleUserListeners.forEach((listener) => listener());
}

function subscribeRoleUserId(listener: () => void): () => void {
  roleUserListeners.add(listener);
  return () => {
    roleUserListeners.delete(listener);
  };
}

function getActiveRoleUserId(): string | undefined {
  return activeRoleUserId;
}

export function useUserRole(userId?: string) {
  const syncedUserId = useSyncExternalStore(
    subscribeRoleUserId,
    getActiveRoleUserId,
    getActiveRoleUserId,
  );
  const resolvedUserId = userId ?? syncedUserId;

  return useQuery({
    queryKey: ['user-role', resolvedUserId ?? 'current'],
    queryFn: async () => {
      let activeId = resolvedUserId;

      if (isDemoActive() || activeId === DEMO_USER_ID) {
        return { role: 'admin' as const, is_active: true, profile: DEMO_PROFILE };
      }

      if (!activeId) {
        const { data: { session } } = await supabase.auth.getSession();
        activeId = session?.user?.id;
      }

      if (!activeId) {
        // No userId at all — check if we're offline and have a cached role
        if (isOffline()) {
          const cached = loadRoleFromLocal();
          if (cached) return cached;
        }
        return { role: 'empleado' as const, is_active: false, profile: null };
      }

      // Race against a 5-second timeout to prevent infinite loading
      const fetchProfile = async () => {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', activeId)
          .single();

        if (error || !data) {
          // ── Offline fallback ──
          // If the fetch failed AND we're offline (or it timed out),
          // use the last known good role from localStorage.
          // This prevents the "pending" screen from showing when internet is down.
          const cached = loadRoleFromLocal();
          if (cached) {
            console.log('[useUserRole] Using cached role (offline/error)');
            return cached;
          }
          // A failed fetch is not "inactive": throw so the query keeps its last
          // good data and AuthGuard sees roleError instead of showing "pending".
          // Only a missing profile row (PGRST116) means the account is inactive.
          if (error && error.code !== 'PGRST116') throw error;
          return { role: 'empleado' as const, is_active: false, profile: null };
        }

        const result = {
          role: data.role as UserRole,
          is_active: data.is_active as boolean,
          profile: data as Profile
        };

        // Cache successful result for offline use
        saveRoleToLocal(result);

        return result;
      };

      const timeout = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Timeout fetching role')), 5000)
      );

      try {
        return await Promise.race([fetchProfile(), timeout]) as any;
      } catch (err) {
        console.warn('User role fetch timed out or failed:', err);
        // ── Critical offline fallback ──
        // If the network request timed out, use cached role.
        // This is the key fix: without this, a slow/no internet causes
        // is_active=false → redirect to "pending" screen.
        const cached = loadRoleFromLocal();
        if (cached) {
          console.log('[useUserRole] Using cached role after timeout');
          return cached;
        }
        throw err;
      }
    },
    staleTime: 5 * 60_000,
    gcTime:    30 * 60_000,
    retry: 2,
    // Arranque instantáneo: si hay un rol cacheado en localStorage (guardado en
    // el último fetch exitoso), lo usamos como dato inicial para que el
    // AuthGuard y el dashboard no bloqueen con "Cargando perfil...". Al marcar
    // initialDataUpdatedAt con la hora real del cache, TanStack refetchea en
    // background si ya está stale y corrige cualquier cambio de rol.
    initialData: () => loadRoleFromLocal() ?? undefined,
    initialDataUpdatedAt: () => loadRoleFromLocal()?.cachedAt,
  });
}

export function clearRoleCache() {
  publishRoleSessionUserId(undefined);
  if (Platform.OS !== 'web') return;
  try { localStorage.removeItem(ROLE_CACHE_KEY); } catch {}
}
