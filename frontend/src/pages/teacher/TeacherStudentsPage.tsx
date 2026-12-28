import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { GraduationCap } from 'lucide-react';
import api, { getApiError } from '../../lib/api';
import { PageHeader } from '../../components/ui/AppShell';

interface Section { classYear: string; section: string; department?: string; count: number }

/** Students: class/section list from the one-time registry. Import is admin setup. */
export default function TeacherStudentsPage() {
  const [sections, setSections] = useState<Section[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/exam/sections');
      setSections(Array.isArray(res.data.sections) ? res.data.sections : []);
      setError(null);
    } catch (e) {
      const { status, message } = getApiError(e);
      if (status !== 401 && status !== 403) { setError(message); toast.error(message); }
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const total = sections.reduce((sum, s) => sum + (s.count || 0), 0);
  return (
    <main className="app-page">
      <PageHeader eyebrow="Teacher" title="Students"
        description="Students are saved once by class and section. When you prepare an exam, you pick the section and the students come automatically." />
      {error ? (
        <div role="alert" className="card flex items-center justify-between gap-4 border-red-200 bg-red-50">
          <p className="text-sm text-red-700">Could not load students: {error}</p>
          <button onClick={() => void load()} className="btn-secondary text-sm py-2">Retry</button>
        </div>
      ) : loading ? (
        <div className="space-y-3" aria-label="Loading"><div className="skeleton h-24" /><div className="skeleton h-40" /></div>
      ) : sections.length === 0 ? (
        <div className="card py-14 text-center">
          <GraduationCap className="mx-auto mb-3 h-10 w-10 text-slate-300" />
          <p className="font-medium">No students saved yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-600">
            Ask the admin to import the student list once. After that, every exam can pick a section here.
          </p>
          <Link to="/teacher/exams" className="btn-primary mt-4 text-sm py-2">Go to Exams</Link>
        </div>
      ) : (
        <>
          <p className="mb-4 text-sm text-slate-600">{total} students in {sections.length} class/section{sections.length === 1 ? '' : 's'}.</p>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {sections.map((s) => (
              <div key={`${s.classYear}-${s.section}-${s.department || ''}`} className="card">
                <p className="text-lg font-bold">{s.classYear} · Section {s.section}</p>
                <p className="mt-1 text-sm text-slate-600">{s.department || 'Department not set'}</p>
                <p className="mt-3 text-sm"><span className="font-semibold">{s.count}</span> students</p>
                <Link to="/teacher/exams" className="btn-secondary mt-4 text-sm py-2">Use in an exam</Link>
              </div>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
