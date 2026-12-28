import { Routes, Route, Navigate, useParams } from 'react-router-dom';
import { PublicOnly, ProtectedRoute } from '../components/RouteGuards';
import PageTransition from '../components/ui/PageTransition';
import StaffLoginPage from '../pages/StaffLoginPage';
import AccountSettingsPage from '../pages/AccountSettingsPage';
import TeacherDashboard from '../pages/teacher/TeacherDashboard';
import ProjectorMode from '../pages/teacher/ProjectorMode';
import ExamSetup from '../pages/teacher/ExamSetup';
import ExamCandidates from '../pages/teacher/ExamCandidates';
import ExamResults from '../pages/teacher/ExamResults';

function StaffExamRedirect({ section }: { section?: 'candidates' | 'results' }) {
  const { examId } = useParams();
  const suffix = section ? `/${section}` : '';
  return <Navigate to={`/teacher/exam/${examId}${suffix}`} replace />;
}

/**
 * Teacher application, installed on the laboratory server. It creates and hosts
 * examinations; candidates reach the same server with the candidate application.
 * Accounts and results live in the shared database, so signing in from another
 * machine shows the same examinations and the same student list.
 */
export default function TeacherApp() {
  const teacher = (element: JSX.Element, allowPasswordChange = false) => (
    <ProtectedRoute roles={['teacher']} loginPath="/teacher/login" allowPasswordChange={allowPasswordChange}>
      {element}
    </ProtectedRoute>
  );

  return (
    <PageTransition>
    <Routes>
      <Route path="/teacher/login" element={<PublicOnly><StaffLoginPage /></PublicOnly>} />
      <Route path="/teacher" element={teacher(<TeacherDashboard />)} />
      <Route path="/teacher/exam/:examId" element={teacher(<ExamSetup />)} />
      <Route path="/teacher/exam/:examId/candidates" element={teacher(<ExamCandidates />)} />
      <Route path="/teacher/exam/:examId/results" element={teacher(<ExamResults />)} />
      <Route path="/teacher/account" element={teacher(<AccountSettingsPage />, true)} />
      <Route path="/teacher/projector" element={teacher(<ProjectorMode />)} />
      <Route path="/projector" element={teacher(<ProjectorMode />)} />

      {/* Legacy /staff paths from the single combined application. */}
      <Route path="/staff/login" element={<Navigate to="/teacher/login" replace />} />
      <Route path="/staff/projector" element={<Navigate to="/teacher/projector" replace />} />
      <Route path="/staff/exam/:examId/candidates" element={<StaffExamRedirect section="candidates" />} />
      <Route path="/staff/exam/:examId/results" element={<StaffExamRedirect section="results" />} />
      <Route path="/staff/exam/:examId" element={<StaffExamRedirect />} />
      <Route path="/staff" element={<Navigate to="/teacher" replace />} />
      <Route path="/account/settings" element={<Navigate to="/teacher/account" replace />} />
      <Route path="*" element={<Navigate to="/teacher" replace />} />
    </Routes>
    </PageTransition>
  );
}
