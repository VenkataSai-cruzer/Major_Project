import { Routes, Route, Navigate } from 'react-router-dom';
import { PublicOnly, ProtectedRoute } from '../components/RouteGuards';
import PageTransition from '../components/ui/PageTransition';
import { AdminShell } from '../components/ui/AppShell';
import AdminLoginPage from '../pages/AdminLoginPage';
import FirstRunSetupPage from '../pages/FirstRunSetupPage';
import AccountSettingsPage from '../pages/AccountSettingsPage';
import AdminDashboard from '../pages/admin/AdminDashboard';
import InfrastructurePage from '../pages/admin/InfrastructurePage';
import InfrastructureOverviewPage from '../pages/admin/InfrastructureOverviewPage';
import ServerHealthPage from '../pages/admin/ServerHealthPage';
import EquipmentPage from '../pages/admin/EquipmentPage';
import CctvPage from '../pages/admin/CctvPage';

/**
 * Administrator application: one neat app, pages in setup order.
 * Home -> People -> Students -> Lab Computers -> Backup -> Certificates
 * -> Activity -> Settings. Lab detail pages live under Lab Computers.
 */
export default function AdminApp() {
  const admin = (element: JSX.Element, allowPasswordChange = false) => (
    <ProtectedRoute roles={['admin']} loginPath="/admin/login" allowPasswordChange={allowPasswordChange}>
      <AdminShell>{element}</AdminShell>
    </ProtectedRoute>
  );

  return (
    <PageTransition>
    <Routes>
      <Route path="/admin/setup" element={<FirstRunSetupPage />} />
      <Route path="/admin/login" element={<PublicOnly><AdminLoginPage /></PublicOnly>} />
      <Route path="/admin" element={admin(<AdminDashboard section="home" />)} />
      <Route path="/admin/people" element={admin(<AdminDashboard section="people" />)} />
      <Route path="/admin/students" element={admin(<AdminDashboard section="students" />)} />
      <Route path="/admin/lab" element={admin(<InfrastructureOverviewPage />)} />
      <Route path="/admin/lab/computers" element={admin(<InfrastructurePage />)} />
      <Route path="/admin/lab/server" element={admin(<ServerHealthPage />)} />
      <Route path="/admin/lab/equipment" element={admin(<EquipmentPage />)} />
      <Route path="/admin/lab/cctv" element={admin(<CctvPage />)} />
      <Route path="/admin/backup" element={admin(<AdminDashboard section="backup" />)} />
      <Route path="/admin/certificates" element={admin(<AdminDashboard section="certificates" />)} />
      <Route path="/admin/activity" element={admin(<AdminDashboard section="activity" />)} />
      <Route path="/admin/settings" element={admin(<AccountSettingsPage />, true)} />

      {/* Old links land on the same page in the new order. */}
      <Route path="/admin/infrastructure" element={<Navigate to="/admin/lab/computers" replace />} />
      <Route path="/admin/infrastructure/overview" element={<Navigate to="/admin/lab" replace />} />
      <Route path="/admin/server" element={<Navigate to="/admin/lab/server" replace />} />
      <Route path="/admin/equipment" element={<Navigate to="/admin/lab/equipment" replace />} />
      <Route path="/admin/cctv" element={<Navigate to="/admin/lab/cctv" replace />} />
      <Route path="/admin/account" element={<Navigate to="/admin/settings" replace />} />
      <Route path="/account/settings" element={<Navigate to="/admin/settings" replace />} />
      <Route path="/account/activate" element={<Navigate to="/admin/login" replace />} />
      <Route path="/account/reset" element={<Navigate to="/admin/login" replace />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
    </PageTransition>
  );
}
