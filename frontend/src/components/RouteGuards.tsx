import { ReactNode, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth, UserRole } from '../hooks/useAuth';
import LoadingSpinner from './ui/LoadingSpinner';

export const homeFor = (role?: UserRole) => (role === 'admin' ? '/admin' : role === 'teacher' ? '/teacher' : '/student');

/**
 * Role mismatches are handed to another application (admin, teacher, candidate
 * are separate builds), so the browser does a full navigation instead of trying
 * to route to a page this bundle does not contain.
 */
function CrossAppRedirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return <LoadingSpinner />;
}

export function ProtectedRoute({
  children,
  roles,
  loginPath = '/',
  allowPasswordChange = false,
}: {
  children: ReactNode;
  roles?: UserRole[];
  loginPath?: string;
  allowPasswordChange?: boolean;
}) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  // Frontend routing is a convenience only. Every API call is authorized server-side.
  if (!user) return <Navigate to={loginPath} replace />;
  if (user.mustChangePassword && user.role !== 'student' && !allowPasswordChange) {
    const accountPath =
      user.role === 'admin' ? '/admin/account' : user.role === 'teacher' ? '/teacher/account' : '/account/settings';
    return <Navigate to={accountPath} replace />;
  }
  if (roles && !roles.includes(user.role)) return <CrossAppRedirect to={homeFor(user.role)} />;
  return <>{children}</>;
}

export function PublicOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (user) return <CrossAppRedirect to={homeFor(user.role)} />;
  return <>{children}</>;
}
