import { ReactNode } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth, UserRole } from './hooks/useAuth';
import PortalSelectPage from './pages/PortalSelectPage';
import AdminLoginPage from './pages/AdminLoginPage';
import StaffLoginPage from './pages/StaffLoginPage';
import StudentLoginPage from './pages/StudentLoginPage';
import RegisterPage from './pages/RegisterPage';
import AccountTokenPage from './pages/AccountTokenPage';
import AccountSettingsPage from './pages/AccountSettingsPage';
import AdminDashboard from './pages/admin/AdminDashboard';
import InfrastructurePage from './pages/admin/InfrastructurePage';
import InfrastructureOverviewPage from './pages/admin/InfrastructureOverviewPage';
import ServerHealthPage from './pages/admin/ServerHealthPage';
import EquipmentPage from './pages/admin/EquipmentPage';
import CctvPage from './pages/admin/CctvPage';
import TeacherDashboard from './pages/teacher/TeacherDashboard';
import ProjectorMode from './pages/teacher/ProjectorMode';
import ExamSetup from './pages/teacher/ExamSetup';
import ExamCandidates from './pages/teacher/ExamCandidates';
import ExamResults from './pages/teacher/ExamResults';
import StudentExam from './pages/student/StudentExam';
import StudentWaiting from './pages/student/StudentWaiting';
import ExamComplete from './pages/student/ExamComplete';
import LabWorkstationGate from './components/student/LabWorkstationGate';
import LoadingSpinner from './components/ui/LoadingSpinner';

const homeFor = (role?: UserRole) => (role === 'admin' ? '/admin' : role === 'teacher' ? '/teacher' : '/student');

function loginForRoles(roles?: UserRole[]): string {
  if (roles?.length === 1 && roles[0] === 'admin') return '/admin/login';
  if (roles?.length === 1 && roles[0] === 'teacher') return '/staff/login';
  if (roles?.length === 1 && roles[0] === 'student') return '/student/login';
  return '/login';
}

function ProtectedRoute({ children, roles }: { children: ReactNode; roles?: UserRole[] }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  // Frontend routing is a convenience only. Every API call is authorized server-side.
  if (!user) return <Navigate to={loginForRoles(roles)} replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (user) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

export default function App() {
  const { loading } = useAuth();

  if (loading) return <LoadingSpinner />;

  return (
    <Routes>
      {/* Portal entry and separate login pages */}
      <Route path="/login" element={<PublicOnly><PortalSelectPage /></PublicOnly>} />
      <Route path="/admin/login" element={<PublicOnly><AdminLoginPage /></PublicOnly>} />
      <Route path="/staff/login" element={<PublicOnly><StaffLoginPage /></PublicOnly>} />
      <Route path="/student/login" element={<PublicOnly><StudentLoginPage /></PublicOnly>} />
      <Route path="/register" element={<PublicOnly><RegisterPage /></PublicOnly>} />
      <Route path="/account/activate" element={<PublicOnly><AccountTokenPage mode="activate" /></PublicOnly>} />
      <Route path="/account/reset" element={<PublicOnly><AccountTokenPage mode="reset" /></PublicOnly>} />

      {/* Admin portal (infrastructure and administration only) */}
      <Route path="/admin" element={<ProtectedRoute roles={['admin']}><AdminDashboard /></ProtectedRoute>} />
      <Route path="/admin/infrastructure" element={<ProtectedRoute roles={['admin']}><InfrastructurePage /></ProtectedRoute>} />
      <Route
        path="/admin/infrastructure/overview"
        element={<ProtectedRoute roles={['admin']}><InfrastructureOverviewPage /></ProtectedRoute>}
      />
      <Route path="/admin/server" element={<ProtectedRoute roles={['admin']}><ServerHealthPage /></ProtectedRoute>} />
      <Route path="/admin/equipment" element={<ProtectedRoute roles={['admin']}><EquipmentPage /></ProtectedRoute>} />
      <Route path="/admin/cctv" element={<ProtectedRoute roles={['admin']}><CctvPage /></ProtectedRoute>} />

      {/* Staff portal (teacher / proctor) */}
      <Route path="/staff" element={<ProtectedRoute roles={['teacher']}><TeacherDashboard /></ProtectedRoute>} />
      <Route path="/staff/exam/:examId" element={<ProtectedRoute roles={['teacher']}><ExamSetup /></ProtectedRoute>} />
      <Route
        path="/staff/exam/:examId/candidates"
        element={<ProtectedRoute roles={['teacher']}><ExamCandidates /></ProtectedRoute>}
      />
      <Route
        path="/teacher/exam/:examId/candidates"
        element={<ProtectedRoute roles={['teacher']}><ExamCandidates /></ProtectedRoute>}
      />
      <Route
        path="/staff/exam/:examId/results"
        element={<ProtectedRoute roles={['teacher']}><ExamResults /></ProtectedRoute>}
      />
      <Route
        path="/teacher/exam/:examId/results"
        element={<ProtectedRoute roles={['teacher']}><ExamResults /></ProtectedRoute>}
      />
      <Route path="/staff/projector" element={<ProtectedRoute roles={['teacher']}><ProjectorMode /></ProtectedRoute>} />
      <Route path="/teacher" element={<ProtectedRoute roles={['teacher']}><TeacherDashboard /></ProtectedRoute>} />
      <Route path="/teacher/exam/:examId" element={<ProtectedRoute roles={['teacher']}><ExamSetup /></ProtectedRoute>} />
      <Route path="/projector" element={<ProtectedRoute roles={['teacher']}><ProjectorMode /></ProtectedRoute>} />

      {/* Student portal */}
      <Route
        path="/student"
        element={<ProtectedRoute roles={['student']}><LabWorkstationGate><StudentWaiting /></LabWorkstationGate></ProtectedRoute>}
      />
      <Route
        path="/student/exam/:sessionId"
        element={<ProtectedRoute roles={['student']}><LabWorkstationGate><StudentExam /></LabWorkstationGate></ProtectedRoute>}
      />
      <Route path="/student/complete/:sessionId" element={<ProtectedRoute roles={['student']}><ExamComplete /></ProtectedRoute>} />

      {/* Shared account settings (authenticated) */}
      <Route path="/account/settings" element={<ProtectedRoute><AccountSettingsPage /></ProtectedRoute>} />

      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
