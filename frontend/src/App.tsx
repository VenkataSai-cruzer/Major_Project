import { Routes, Route, Navigate } from 'react-router-dom';
import { ProtectedRoute } from './components/RouteGuards';
import PortalSelectPage from './pages/PortalSelectPage';
import StudentLoginPage from './pages/StudentLoginPage';
import RegisterPage from './pages/RegisterPage';
import AccountTokenPage from './pages/AccountTokenPage';
import AccountSettingsPage from './pages/AccountSettingsPage';
import StudentExam from './pages/student/StudentExam';
import StudentWaiting from './pages/student/StudentWaiting';
import ExamComplete from './pages/student/ExamComplete';
import LabWorkstationGate from './components/student/LabWorkstationGate';
import DeviceEnrollPage from './pages/DeviceEnrollPage';

/**
 * Candidate / portal application. Admin and teacher are separate builds
 * (admin.html and teacher.html) served by the same backend and database.
 */
export default function App() {
  return (
    <Routes>
      {/* Portal directory and candidate sign-in */}
      <Route path="/login" element={<PortalSelectPage />} />
      <Route path="/admin/login" element={<Navigate to="/login" replace />} />
      <Route path="/teacher/login" element={<Navigate to="/login" replace />} />
      <Route path="/staff/login" element={<Navigate to="/login" replace />} />
      <Route path="/student/login" element={<StudentLoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/account/activate" element={<AccountTokenPage mode="activate" />} />
      <Route path="/account/reset" element={<AccountTokenPage mode="reset" />} />
      {/* Public one-time lab-PC enrollment (no login; code in URL fragment) */}
      <Route path="/device-enroll" element={<DeviceEnrollPage />} />

      {/* Candidate portal */}
      <Route
        path="/student"
        element={
          <ProtectedRoute roles={['student']} loginPath="/student/login">
            <LabWorkstationGate>
              <StudentWaiting />
            </LabWorkstationGate>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/exam/:sessionId"
        element={
          <ProtectedRoute roles={['student']} loginPath="/student/login">
            <LabWorkstationGate>
              <StudentExam />
            </LabWorkstationGate>
          </ProtectedRoute>
        }
      />
      <Route path="/student/complete/:sessionId" element={<ProtectedRoute roles={['student']} loginPath="/student/login"><ExamComplete /></ProtectedRoute>} />

      {/* Candidate account settings */}
      <Route path="/account/settings" element={<ProtectedRoute loginPath="/login" allowPasswordChange><AccountSettingsPage /></ProtectedRoute>} />

      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
