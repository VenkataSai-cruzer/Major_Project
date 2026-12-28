import { Routes, Route, Navigate, useParams } from 'react-router-dom';
import { PublicOnly, ProtectedRoute } from '../components/RouteGuards';
import PageTransition from '../components/ui/PageTransition';
import { TeacherShell } from '../components/ui/AppShell';
import StaffLoginPage from '../pages/StaffLoginPage';
import AccountSettingsPage from '../pages/AccountSettingsPage';
import TeacherDashboard from '../pages/teacher/TeacherDashboard';
import QuestionBankPage from '../pages/teacher/QuestionBankPage';
import TeacherStudentsPage from '../pages/teacher/TeacherStudentsPage';
import ProjectorMode from '../pages/teacher/ProjectorMode';
import ExamSetup from '../pages/teacher/ExamSetup';
import ExamCandidates from '../pages/teacher/ExamCandidates';
import ExamResults from '../pages/teacher/ExamResults';

function ExamRedirect({ suffix }: { suffix: string }) {
  const { examId } = useParams();
  return <Navigate to={`/teacher/exam/${examId}/${suffix}`} replace />;
}

/**
 * Teacher application: one neat app, pages in order.
 * Home -> Exams -> exam steps 1 Prepare, 2 Launch, 3 Monitor, 4 Results.
 * Question Bank, Students and Settings are their own pages.
 */
export default function TeacherApp() {
  const teacher = (element: JSX.Element, allowPasswordChange = false) => (
    <ProtectedRoute roles={['teacher']} loginPath="/teacher/login" allowPasswordChange={allowPasswordChange}>
      <TeacherShell>{element}</TeacherShell>
    </ProtectedRoute>
  );

  return (
    <PageTransition>
    <Routes>
      <Route path="/teacher/login" element={<PublicOnly><StaffLoginPage /></PublicOnly>} />
      <Route path="/teacher" element={teacher(<TeacherDashboard section="home" />)} />
      <Route path="/teacher/exams" element={teacher(<TeacherDashboard section="exams" />)} />
      <Route path="/teacher/questions" element={teacher(<QuestionBankPage />)} />
      <Route path="/teacher/students" element={teacher(<TeacherStudentsPage />)} />
      <Route path="/teacher/settings" element={teacher(<AccountSettingsPage />, true)} />

      {/* Exam flow, in order. Each step is its own page. */}
      <Route path="/teacher/exam/:examId/prepare" element={teacher(<ExamSetup />)} />
      <Route path="/teacher/exam/:examId/prepare/students" element={teacher(<ExamCandidates />)} />
      <Route path="/teacher/exam/:examId/launch" element={teacher(<TeacherDashboard section="launch" />)} />
      <Route path="/teacher/exam/:examId/monitor" element={teacher(<TeacherDashboard section="monitor" />)} />
      <Route path="/teacher/exam/:examId/results" element={teacher(<ExamResults />)} />

      {/* Big screen is deliberately shell-free. */}
      <Route path="/teacher/projector" element={
        <ProtectedRoute roles={['teacher']} loginPath="/teacher/login"><ProjectorMode /></ProtectedRoute>} />
      <Route path="/projector" element={
        <ProtectedRoute roles={['teacher']} loginPath="/teacher/login"><ProjectorMode /></ProtectedRoute>} />

      {/* Old links land on the same step in the new order. */}
      <Route path="/teacher/exam/:examId/candidates" element={<ExamRedirect suffix="prepare/students" />} />
      <Route path="/teacher/exam/:examId" element={<ExamRedirect suffix="prepare" />} />
      <Route path="/teacher/account" element={<Navigate to="/teacher/settings" replace />} />
      <Route path="/staff/login" element={<Navigate to="/teacher/login" replace />} />
      <Route path="/staff/projector" element={<Navigate to="/teacher/projector" replace />} />
      <Route path="/staff/exam/:examId/candidates" element={<ExamRedirect suffix="prepare/students" />} />
      <Route path="/staff/exam/:examId/results" element={<ExamRedirect suffix="results" />} />
      <Route path="/staff/exam/:examId" element={<ExamRedirect suffix="prepare" />} />
      <Route path="/staff" element={<Navigate to="/teacher" replace />} />
      <Route path="/account/settings" element={<Navigate to="/teacher/settings" replace />} />
      <Route path="*" element={<Navigate to="/teacher" replace />} />
    </Routes>
    </PageTransition>
  );
}
