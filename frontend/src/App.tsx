import { ReactNode } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth, UserRole } from './hooks/useAuth';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import AccountTokenPage from './pages/AccountTokenPage';
import AccountSettingsPage from './pages/AccountSettingsPage';
import AdminDashboard from './pages/admin/AdminDashboard';
import TeacherDashboard from './pages/teacher/TeacherDashboard';
import ProjectorMode from './pages/teacher/ProjectorMode';
import ExamSetup from './pages/teacher/ExamSetup';
import StudentExam from './pages/student/StudentExam';
import StudentWaiting from './pages/student/StudentWaiting';
import ExamComplete from './pages/student/ExamComplete';
import LoadingSpinner from './components/ui/LoadingSpinner';

const homeFor = (role?: UserRole) => (role === 'admin' ? '/admin' : role === 'teacher' ? '/teacher' : '/student');

function ProtectedRoute({ children, roles }: { children: ReactNode; roles?: UserRole[] }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (!user) return <Navigate to="/login" replace />;
  // Frontend routing is a convenience only. Every API call is authorized server-side.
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
      {/* Public */}
      <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
      <Route path="/register" element={<PublicOnly><RegisterPage /></PublicOnly>} />
      <Route path="/account/activate" element={<PublicOnly><AccountTokenPage mode="activate" /></PublicOnly>} />
      <Route path="/account/reset" element={<PublicOnly><AccountTokenPage mode="reset" /></PublicOnly>} />

      {/* Administrator */}
      <Route path="/admin" element={<ProtectedRoute roles={['admin']}><AdminDashboard /></ProtectedRoute>} />

      {/* Teacher / Proctor */}
      <Route path="/teacher" element={<ProtectedRoute roles={['teacher']}><TeacherDashboard /></ProtectedRoute>} />
      <Route path="/teacher/exam/:examId" element={<ProtectedRoute roles={['teacher']}><ExamSetup /></ProtectedRoute>} />
      <Route path="/projector" element={<ProtectedRoute roles={['teacher']}><ProjectorMode /></ProtectedRoute>} />

      {/* Student */}
      <Route path="/student" element={<ProtectedRoute roles={['student']}><StudentWaiting /></ProtectedRoute>} />
      <Route path="/student/exam/:sessionId" element={<ProtectedRoute roles={['student']}><StudentExam /></ProtectedRoute>} />
      <Route path="/student/complete/:sessionId" element={<ProtectedRoute roles={['student']}><ExamComplete /></ProtectedRoute>} />

      {/* Shared account settings */}
      <Route path="/account/settings" element={<ProtectedRoute><AccountSettingsPage /></ProtectedRoute>} />

      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
