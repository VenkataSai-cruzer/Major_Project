import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';

const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  timeout: 30000,
});

type RetryableConfig = InternalAxiosRequestConfig & { _retried?: boolean };

let refreshPromise: Promise<boolean> | null = null;

/**
 * Refreshes the short-lived access cookie using the rotating HttpOnly refresh
 * cookie. No credential is ever read from or written to localStorage.
 */
export async function refreshSession(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = api
      .post('/auth/refresh')
      .then(() => true)
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

const PUBLIC_PATHS = [
  '/login',
  '/admin/login',
  '/teacher/login',
  '/staff/login',
  '/student/login',
  '/register',
  '/account/activate',
  '/account/reset',
];

function loginPathForCurrentPortal(): string {
  const path = window.location.pathname;
  if (path.startsWith('/admin')) return '/admin/login';
  if (path.startsWith('/teacher') || path.startsWith('/staff') || path.startsWith('/projector')) return '/teacher/login';
  if (path.startsWith('/student')) return '/student/login';
  return '/login';
}

function redirectToLogin(): void {
  const path = window.location.pathname;
  if (PUBLIC_PATHS.some((publicPath) => path.startsWith(publicPath))) return;
  const target = loginPathForCurrentPortal();
  window.location.assign(`${target}?expired=1`);
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetryableConfig | undefined;
    const status = error.response?.status;
    const url = config?.url || '';

    // Retry once after refreshing an expired access token. Auth endpoints are
    // excluded so a wrong password never triggers a refresh loop.
    if (status === 401 && config && !config._retried && !url.includes('/auth/')) {
      config._retried = true;
      const refreshed = await refreshSession();
      if (refreshed) return api(config);
      redirectToLogin();
    }

    return Promise.reject(error);
  }
);

export interface ApiError {
  status?: number;
  message: string;
  code?: string;
  accountStatus?: string;
}

export function getApiError(error: unknown): ApiError {
  const axiosError = error as AxiosError<{ error?: string; code?: string; status?: string }>;
  return {
    status: axiosError?.response?.status,
    message: axiosError?.response?.data?.error || axiosError?.message || 'Request failed.',
    code: axiosError?.response?.data?.code,
    accountStatus: axiosError?.response?.data?.status,
  };
}

export default api;
