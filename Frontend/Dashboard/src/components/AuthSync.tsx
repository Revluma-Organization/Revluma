import { useEffect } from 'react';
import {
  clearAuthStorage,
  getAccessToken,
  onAuthBroadcast,
  redirectToLogin,
} from '@/lib/auth/session';
import { LOGIN_PATH } from '@/lib/auth/constants';
import { startSessionKeepAlive } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/authStore';
import { isSupportTab } from '@/lib/support/supportMode';

/**
 * Keeps authentication synchronized across browser tabs.
 * When one tab logs out, every other tab clears state and redirects to login.
 * Does not re-broadcast (avoids feedback loops).
 * Also blocks bfcache restoration of protected pages after logout, and keeps
 * the access token fresh while the dashboard is open.
 */
export function AuthSync() {
  const resetLocalAuthState = useAuthStore((s) => s.resetLocalAuthState);
  const synchroniseSession = useAuthStore((s) => s.synchroniseSession);

  // Renew the access token before it expires and as soon as a suspended tab
  // (iOS Safari) comes back, instead of on the first request afterwards.
  useEffect(() => startSessionKeepAlive(), []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'rv-auth' || event.key === null) synchroniseSession();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [synchroniseSession]);

  useEffect(() => {
    return onAuthBroadcast((message) => {
      if (message.type !== 'logout') return;
      resetLocalAuthState();
      clearAuthStorage();
      try {
        queryClient.clear();
      } catch {
        // ignore
      }
      redirectToLogin(true, false);
    });
  }, [resetLocalAuthState]);

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || isSupportTab()) return;
      synchroniseSession();
      if (!getAccessToken()) {
        resetLocalAuthState();
        window.location.replace(LOGIN_PATH);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [resetLocalAuthState, synchroniseSession]);

  return null;
}
