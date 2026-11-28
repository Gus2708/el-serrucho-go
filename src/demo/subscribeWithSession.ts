import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { isDemoActive } from './useDemoStore';

/**
 * Opens a screen's realtime channel only with an employee session, setting its token first,
 * and removes it on sign-out. Demo mode opens nothing. Returns the effect cleanup.
 */
export function subscribeWithSession(openChannel: () => RealtimeChannel): () => void {
  if (isDemoActive()) return () => {};
  let channel: RealtimeChannel | null = null;

  function removeChannel(): void {
    if (channel) supabase.removeChannel(channel);
    channel = null;
  }

  const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
    if (!session?.access_token) {
      removeChannel();
      return;
    }
    supabase.realtime.setAuth(session.access_token);
    if (!channel) channel = openChannel();
  });

  return () => {
    removeChannel();
    subscription.unsubscribe();
  };
}
