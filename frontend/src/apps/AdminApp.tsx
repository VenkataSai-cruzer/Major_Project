import { Routes, Route, Navigate } from 'react-router-dom';
import { PublicOnly, ProtectedRoute } from '../components/RouteGuards';
import PageTransition from '../components/ui/PageTransition';
import AdminLoginPage from '../pages/AdminLoginPage';
import AccountSettingsPage from '../pages/AccountSettingsPage';
import AdminDashboard from '../pages/admin/AdminDashboard';
import InfrastructurePage from '../pages/admin/InfrastructurePage';
import InfrastructureOverviewPage from '../pages/admin/InfrastructureOverviewPage';
import ServerHealthPage from '../pages/admin/ServerHealthPage';
import EquipmentPage from '../pages/admin/EquipmentPage';
import CctvPage from '../pages/admin/CctvPage';

/**
 * Administrator application. It talks to the same API and the same database as
 * the teacher and candidate applications; only the routes bundled here differ.
 */
export default function AdminApp() {
  const admin = (element: JSX.Element, allowPasswordChange = false) => (
    <ProtectedRoute roles={['admin']} loginPath="/admin/login" allowPasswordChange={allowPasswordChange}>
      {element}
    </ProtectedRoute>
  );

  return (
    <PageTransition>
    <Routes>
      <Route path="/admin/login" element={<PublicOnly><AdminLoginPage /></PublicOnly>} />
      <Route path="/admin" element={admin(<AdminDashboard />)} />
      <Route path="/admin/infrastructure" element={admin(<InfrastructurePage />)} />
      <Route path="/admin/infrastructure/overview" element={admin(<InfrastructureOverviewPage />)} />
      <Route path="/admin/server" element={admin(<ServerHealthPage />)} />
      <Route path="/admin/equipment" element={admin(<EquipmentPage />)} />
      <Route path="/admin/cctv" element={admin(<CctvPage />)} />
      <Route path="/admin/account" element={admin(<AccountSettingsPage />, true)} />

      {/* Legacy paths that used to live in the single combined application. */}
      <Route path="/account/settings" element={<Navigate to="/admin/account" replace />} />
      <Route path="/account/activate" element={<Navigate to="/admin/login" replace />} />
      <Route path="/account/reset" element={<Navigate to="/admin/login" replace />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
    </PageTransition>
  );
}
