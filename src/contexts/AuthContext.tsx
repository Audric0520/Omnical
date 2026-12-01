import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../services/supabase';
import { clearLocalUploadDismissals } from '../services/cloudSync';
import {
  cleanupPushSubscriptionBeforeSignOut,
  unsubscribeBrowserPushOnly,
} from '../services/pushNotifications';

export interface AuthContextValue {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isConfigured: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
}

/**
 * How long to wait for `supabase.auth.getSession()` before falling back to the
 * last known session. Offline, a refresh on an expired token retries with
 * backoff for several seconds; the app must not stay stuck behind that.
 */
const SESSION_RESTORE_TIMEOUT_MS = 3000;

const FALLBACK_SESSION_KEY = 'chronopalette_auth_fallback_v1';

/**
 * Last known auth session, kept purely as an offline fallback so a failed
 * token refresh or unreachable network never signs the user out or shows the
 * login screen. Cleared only on an explicit `SIGNED_OUT` (the sign-out button,
 * or the server confirming the session is invalid after reconnecting).
 */
function saveFallbackSession(session: Session): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(FALLBACK_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage restrictions must never break auth.
  }
}

function loadFallbackSession(): Session | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(FALLBACK_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session | null;
    return parsed && typeof parsed === 'object' && parsed.user ? parsed : null;
  } catch {
    return null;
  }
}

function clearFallbackSession(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(FALLBACK_SESSION_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(supabase));
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    let active = true;
    let settled = false;

    // Offline resilience: a failed token refresh or unreachable network must
    // never sign the user out, show the login screen, or clear local data.
    // When session restore stalls or fails, fall back to the last known
    // session so signed-in users keep their calendar.
    const restoreFallbackSession = () => {
      const fallback = loadFallbackSession();
      if (fallback?.user) {
        setSession(fallback);
        setUser(fallback.user);
      }
      setLoading(false);
    };

    const fallbackTimer = setTimeout(() => {
      if (!active || settled) return;
      settled = true;
      restoreFallbackSession();
    }, SESSION_RESTORE_TIMEOUT_MS);

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active) return;
        settled = true;
        clearTimeout(fallbackTimer);
        if (data.session) {
          saveFallbackSession(data.session);
          setSession(data.session);
          setUser(data.session.user);
        } else if (error) {
          console.warn('Failed to restore auth session:', error.message);
          restoreFallbackSession();
        } else {
          // No stored session at all: genuinely signed out on this device.
          clearLocalUploadDismissals();
          clearFallbackSession();
          setSession(null);
          setUser(null);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        settled = true;
        clearTimeout(fallbackTimer);
        console.warn('Failed to restore auth session:', err);
        restoreFallbackSession();
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        // The only path that signs the user out: the explicit sign-out button,
        // or the server confirming the session is invalid after reconnecting.
        clearFallbackSession();
        clearLocalUploadDismissals();
        void unsubscribeBrowserPushOnly();
        setSession(null);
        setUser(null);
      } else if (nextSession) {
        saveFallbackSession(nextSession);
        setSession(nextSession);
        setUser(nextSession.user);
      } else {
        // Transient null-session events (e.g. a failed token refresh) must not
        // sign the user out or clear local data.
        clearLocalUploadDismissals();
      }
      setLoading(false);
    });

    return () => {
      active = false;
      clearTimeout(fallbackTimer);
      subscription.unsubscribe();
    };
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    clearLocalUploadDismissals();
    if (!supabase) {
      setAuthError(
        'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to sign in.'
      );
      return;
    }

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });

    if (error) {
      setAuthError(error.message);
    }
  }, []);

  const signOut = useCallback(async () => {
    setAuthError(null);
    clearLocalUploadDismissals();
    await cleanupPushSubscriptionBeforeSignOut();
    if (!supabase) return;

    const { error } = await supabase.auth.signOut();
    if (error) {
      setAuthError(error.message);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      loading,
      isConfigured: isSupabaseConfigured,
      authError,
      clearAuthError,
      signInWithGoogle,
      signOut,
    }),
    [user, session, loading, authError, clearAuthError, signInWithGoogle, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
