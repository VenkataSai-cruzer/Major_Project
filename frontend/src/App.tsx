import { Routes, Route, Navigate } from 'react-router-dom';
import { ProtectedRoute } from './components/RouteGuards';
import StudentLobbyPage from './pages/StudentLobbyPage';
import RegisterPage from './pages/RegisterPage';
import AccountTokenPage from './pages/AccountTokenPage';
import AccountSettingsPage from './pages/AccountSettingsPage';
import StudentExam from './pages/student/StudentExam';
import StudentWaiting from './pages/student/StudentWaiting';
import ExamComplete from './pages/student/ExamComplete';
import LabWorkstationGate from './components/student/LabWorkstationGate';
import PageTransition from './components/ui/PageTransition';
import DeviceEnrollPage from './pages/DeviceEnrollPage';

/**
 * Student application. The root address is the passwordless lobby itself —
 * no login, no portal directory, no mention of any other sign-in.
 * Teacher and admin are separate builds at their own addresses.
 */
export default function App() {
  return (
    <PageTransition>
    <Routes>
      <Route path="/" element={<StudentLobbyPage />} />
      {/* Old bookmarks land on the same entry screen, never a chooser. */}
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route path="/student/login" element={<Navigate to="/" replace />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/account/activate" element={<AccountTokenPage mode="activate" />} />
      <Route path="/account/reset" element={<AccountTokenPage mode="reset" />} />
      {/* Public one-time lab-PC enrollment (no login; code in URL fragment) */}
      <Route path="/device-enroll" element={<DeviceEnrollPage />} />

      <Route
        path="/student"
        element={
          <ProtectedRoute roles={['student']} loginPath="/">
            <LabWorkstationGate>
              <StudentWaiting />
            </LabWorkstationGate>
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/exam/:sessionId"
        element={
          <ProtectedRoute roles={['student']} loginPath="/">
            <LabWorkstationGate>
              <StudentExam />
            </LabWorkstationGate>
          </ProtectedRoute>
        }
      />
      <Route path="/student/complete/:sessionId" element={<ProtectedRoute roles={['student']} loginPath="/"><ExamComplete /></ProtectedRoute>} />
      <Route path="/account/settings" element={<ProtectedRoute loginPath="/" allowPasswordChange><AccountSettingsPage /></ProtectedRoute>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </PageTransition>
  );
}
