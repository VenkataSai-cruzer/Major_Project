import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import { deviceHeaders } from './device';
import { sebHeaders } from './seb';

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
  // Public lab-PC enrollment: must work without a login and never bounce
  // to a login page when the one-time code is refused.
  '/device-enroll',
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

// Every request carries this browser's lab-computer enrollment (if any) so
// the server can enforce lab-only exams. Read fresh per request: enrolling
// or re-enrolling this PC takes effect without a reload.
api.interceptors.request.use((config) => {
  for (const [name, value] of Object.entries(deviceHeaders())) {
    config.headers.set(name, value);
  }
  // Phase 5: SEB JS-API proof (empty in Chrome; SEB exams then refuse clearly).
  for (const [name, value] of Object.entries(sebHeaders())) {
    config.headers.set(name, value);
  }
  return config;
});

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
  const status = axiosError?.response?.status;
  return {
    status,
    // No response at all = server unreachable; say so plainly instead of
    // leaking axios' "Network Error" / "Request failed with status code N".
    message:
      axiosError?.response?.data?.error ||
      (status
        ? `Request failed (${status}). Please try again.`
        : 'Cannot reach the server. Check the connection and try again.'),
    code: axiosError?.response?.data?.code,
    accountStatus: axiosError?.response?.data?.status,
  };
}

/**
 * Same as getApiError for `responseType: 'blob'` downloads (certificate,
 * CSV reports): the server's JSON error arrives as a Blob, so it must be
 * read before the real message can be shown instead of a generic failure.
 */
export async function getBlobApiError(error: unknown): Promise<ApiError> {
  const data = (error as AxiosError)?.response?.data;
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text()) as { error?: string; code?: string };
      if (parsed?.error) {
        return { status: (error as AxiosError).response?.status, message: parsed.error, code: parsed.code };
      }
    } catch {
      // Not JSON; fall through to the generic message.
    }
  }
  return getApiError(error);
}

export default api;
