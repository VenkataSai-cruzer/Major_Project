import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../lib/api';
import { disconnectSocket } from '../lib/socket';

export type UserRole = 'admin' | 'teacher' | 'student';

export interface AuthUser {
  id: string;
  role: UserRole;
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  status: string;
  mustChangePassword: boolean;
}

// Module-level cache shared by every useAuth() consumer. Only non-secret profile
// data is cached; authentication itself lives in HttpOnly cookies.
let cachedUser: AuthUser | null = null;
let loaded = false;
let inFlight: Promise<AuthUser | null> | null = null;
const listeners = new Set<(user: AuthUser | null) => void>();

function publish(user: AuthUser | null): void {
  cachedUser = user;
  loaded = true;
  listeners.forEach((listener) => listener(user));
}

function fetchProfile(): Promise<AuthUser | null> {
  if (loaded) return Promise.resolve(cachedUser);
  if (!inFlight) {
    inFlight = api
      .get('/auth/me')
      .then((res) => {
        publish(res.data.user as AuthUser);
        return cachedUser;
      })
      .catch((error) => {
        publish(null);
        // 401/403 simply means "not signed in". Anything else (server down,
        // 5xx) must be said out loud, not silently look like a sign-out.
        const { status } = getApiError(error);
        if (status !== 401 && status !== 403) {
          toast.error('Cannot reach the server. Check the connection and reload the page.', {
            duration: 7000,
          });
        }
        return null;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(cachedUser);
  const [loading, setLoading] = useState(!loaded);

  useEffect(() => {
    let active = true;
    const listener = (next: AuthUser | null) => {
      if (active) setUser(next);
    };
    listeners.add(listener);

    fetchProfile().finally(() => {
      if (active) {
        setUser(cachedUser);
        setLoading(false);
      }
    });

    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, []);

  const signIn = useCallback(
    async (identifier: string, password: string, systemNo?: number, portal?: 'admin' | 'staff' | 'student') => {
      const res = await api.post('/auth/login', { identifier, password, systemNo, portal });
      publish(res.data.user as AuthUser);
      return res.data.user as AuthUser;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Local sign-out still proceeds when the server is unreachable.
    }
    disconnectSocket();
    publish(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    const res = await api.get('/auth/me');
    publish(res.data.user as AuthUser);
    return res.data.user as AuthUser;
  }, []);

  return { user, loading, signIn, logout, refreshProfile };
}

/** Allows non-React modules (e.g. session-expired handlers) to clear the cache. */
export function clearAuthCache(): void {
  publish(null);
}
