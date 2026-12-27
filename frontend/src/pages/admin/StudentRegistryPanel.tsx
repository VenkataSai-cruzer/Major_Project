import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Pencil,
  RefreshCw,
  Search,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';
import StudentAvatar from '../../components/ui/StudentAvatar';
import {
  formatRejectedRow,
  sectionLabel,
  type CsvImportResult,
  type RegistryStudent,
  type SectionSummary,
} from '../../lib/seating';

/**
 * Master student registry: imported ONCE at initial setup (registered
 * number, name, class/year, section, photo), then reused for every exam —
 * many sections share one lab by timetable, so exams just pick section(s)
 * instead of re-importing students each time. Re-importing the same file
 * upserts by registered number (created/reused), never duplicates.
 */
export default function StudentRegistryPanel() {
  const [students, setStudents] = useState<RegistryStudent[]>([]);
  const [sections, setSections] = useState<SectionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [classYearFilter, setClassYearFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');

  const [csvText, setCsvText] = useState('');
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<CsvImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [editing, setEditing] = useState<RegistryStudent | null>(null);
  const [editForm, setEditForm] = useState({ name: '', classYear: '', section: '', department: '', photoUrl: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/admin/students/registry', {
        params: {
          search: search || undefined,
          classYear: classYearFilter || undefined,
          section: sectionFilter || undefined,
        },
      });
      setStudents(Array.isArray(res.data.students) ? res.data.students : []);
      if (Array.isArray(res.data.sections)) setSections(res.data.sections);
      setLoadError(null);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setLoadError(message || 'Could not load the student registry.');
      }
    } finally {
      setLoading(false);
    }
  }, [search, classYearFilter, sectionFilter]);

  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [load]);

  const classYears = useMemo(
    () => Array.from(new Set(sections.map((s) => s.classYear).filter(Boolean))).sort(),
    [sections]
  );
  const sectionOptions = useMemo(
    () =>
      Array.from(
        new Set(
          sections
            .filter((s) => !classYearFilter || s.classYear === classYearFilter)
            .map((s) => s.section)
            .filter(Boolean)
        )
      ).sort(),
    [sections, classYearFilter]
  );
  const totalStudents = useMemo(
    () => sections.reduce((sum, s) => sum + (s.count || 0), 0),
    [sections]
  );

  const importRegistry = async () => {
    if (importing) return;
    if (!csvFile && !csvText.trim()) {
      toast.error('Choose a CSV file or paste the CSV text first.');
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const res = csvFile
        ? await api.post(
            '/admin/students/import-registry',
            (() => {
              const form = new FormData();
              form.append('file', csvFile);
              return form;
            })(),
            { headers: { 'Content-Type': 'multipart/form-data' } }
          )
        : await api.post('/admin/students/import-registry', { csvText });
      const result = res.data as CsvImportResult;
      setImportResult(result);
      toast.success(
        `Registry imported: ${result.summary.created} created, ${result.summary.reused} updated/reused, ${result.summary.rejected} rejected.`,
        { duration: 8000 }
      );
      setCsvFile(null);
      setCsvText('');
      await load();
    } catch (error) {
      const { message } = getApiError(error);
      setImportError(message || 'Registry import failed. Check the file and try again.');
      toast.error(message || 'Registry import failed.');
    } finally {
      setImporting(false);
    }
  };

  const startEdit = (student: RegistryStudent) => {
    setEditing(student);
    setEditForm({
      name: student.name || '',
      classYear: student.classYear || '',
      section: student.section || '',
      department: student.department || '',
      photoUrl: student.photoUrl || '',
    });
  };

  const saveEdit = async () => {
    if (!editing || savingEdit) return;
    if (!editForm.name.trim()) {
      toast.error('Student name is required.');
      return;
    }
    setSavingEdit(true);
    try {
      const res = await api.patch(`/admin/candidates/${editing.id}`, {
        name: editForm.name.trim(),
        classYear: editForm.classYear.trim(),
        section: editForm.section.trim(),
        department: editForm.department.trim(),
        photoUrl: editForm.photoUrl.trim(),
      });
      const updated = res.data.student as RegistryStudent | undefined;
      if (updated) {
        setStudents((prev) => prev.map((s) => (s.id === editing.id ? { ...s, ...updated } : s)));
      }
      toast.success(`${editForm.name.trim()} updated.`);
      setEditing(null);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not update this student. Please try again.');
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleStatus = async (student: RegistryStudent) => {
    if (busyId) return;
    const deactivate = student.status === 'active';
    if (
      deactivate &&
      !window.confirm(
        `Deactivate ${student.name} (${student.rollNo})? They will not be able to sign in or start exams until reactivated.`
      )
    ) {
      return;
    }
    setBusyId(student.id);
    try {
      const res = await api.patch(`/admin/candidates/${student.id}`, {
        status: deactivate ? 'suspended' : 'active',
      });
      const updated = res.data.student as RegistryStudent | undefined;
      setStudents((prev) =>
        prev.map((s) =>
          s.id === student.id ? { ...s, ...(updated ?? {}), status: updated?.status ?? (deactivate ? 'suspended' : 'active') } : s
        )
      );
      toast.success(deactivate ? `${student.name} deactivated.` : `${student.name} reactivated.`);
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not change this student’s status. Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="card h-fit">
          <h2 className="font-semibold text-white flex items-center gap-2">
            <Upload size={16} className="text-indigo-400" /> Import student registry (one-time setup)
          </h2>
          <p className="text-white/40 text-xs mt-2 leading-relaxed">
            Import every student once. Exams then pick class/section(s) from this registry — no
            per-exam imports. Re-importing updates students by registered number.
          </p>
          <p className="text-white/40 text-xs mt-2 leading-relaxed">
            Columns: <span className="font-mono text-white/60">registeredNumber</span> (or rollNo),{' '}
            <span className="font-mono text-white/60">name, classYear, section</span>, optionally email,
            department, photoUrl.
          </p>
          <code className="block mt-3 bg-navy-950/70 border border-white/10 rounded-lg px-3 py-2 text-[11px] font-mono text-white/60 overflow-x-auto whitespace-nowrap">
            registeredNumber,name,classYear,section,department,photoUrl
          </code>

          <label className="btn-secondary mt-4 flex cursor-pointer items-center justify-center gap-2 text-sm py-2">
            <Upload size={14} />
            {csvFile ? csvFile.name : 'Choose CSV file'}
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              aria-label="Choose registry CSV file"
              onChange={(event) => setCsvFile(event.target.files?.[0] ?? null)}
            />
          </label>
          {csvFile && (
            <button
              onClick={() => setCsvFile(null)}
              className="mt-2 w-full text-center text-xs text-white/40 hover:text-white/70"
            >
              Clear file (paste text instead)
            </button>
          )}

          <label className="text-xs text-white/50 mt-4 mb-1 block" htmlFor="registry-csv-paste">
            …or paste CSV text
          </label>
          <textarea
            id="registry-csv-paste"
            className="input resize-none h-28 font-mono text-xs"
            value={csvText}
            onChange={(event) => setCsvText(event.target.value)}
            placeholder={'registeredNumber,name,classYear,section\n2026CS001,Asha Rao,3rd Year,A'}
            disabled={!!csvFile}
          />

          <button
            onClick={importRegistry}
            disabled={importing || (!csvFile && !csvText.trim())}
            className="btn-primary w-full text-sm py-2 mt-3 flex items-center justify-center gap-2 disabled:opacity-40"
          >
            <Upload size={14} /> {importing ? 'Importing registry…' : 'Import registry'}
          </button>

          {importError && (
            <div role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
              <p className="text-red-300 text-xs">{importError}</p>
              <button
                onClick={importRegistry}
                disabled={importing}
                className="text-red-200 text-xs font-semibold mt-1 disabled:opacity-40"
              >
                Retry import
              </button>
            </div>
          )}

          {importResult && (
            <div className="mt-4 rounded-lg border border-white/10 bg-white/5 px-3 py-3" role="status">
              <p className="text-white text-sm font-medium">Import report</p>
              <div className="flex flex-wrap gap-1.5 mt-2 text-xs">
                <span className="bg-white/5 border border-white/10 rounded-full px-2.5 py-1 text-white/70">
                  {importResult.summary.totalRows} rows
                </span>
                <span className="bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2.5 py-1 text-emerald-300">
                  {importResult.summary.created} created
                </span>
                <span className="bg-indigo-500/10 border border-indigo-500/30 rounded-full px-2.5 py-1 text-indigo-300">
                  {importResult.summary.reused} reused/updated
                </span>
                <span className="bg-red-500/10 border border-red-500/30 rounded-full px-2.5 py-1 text-red-300">
                  {importResult.summary.rejected} rejected
                </span>
              </div>
              {importResult.rejected.length > 0 ? (
                <ul className="mt-3 space-y-1 text-xs text-red-300/90 max-h-40 overflow-y-auto">
                  {importResult.rejected.map((row, index) => (
                    <li key={index}>{formatRejectedRow(row)}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-emerald-300/80 text-xs mt-3">No rows rejected.</p>
              )}
            </div>
          )}
        </div>

        <div className="xl:col-span-2 card p-0 overflow-hidden">
          <div className="px-6 py-4 border-b border-white/10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold text-white flex items-center gap-2">
                <Users size={16} className="text-indigo-400" /> Student registry
              </h2>
              <span className="text-white/40 text-sm">
                {totalStudents} students · {sections.length} class/section group{sections.length === 1 ? '' : 's'}
              </span>
            </div>
            {sections.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-3">
                {sections.map((entry) => (
                  <span
                    key={`${entry.classYear}-${entry.section}`}
                    className="bg-white/5 border border-white/10 rounded-full px-2.5 py-1 text-xs text-white/60"
                  >
                    {sectionLabel(entry)} · {entry.count}
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-col lg:flex-row gap-3 mt-4">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name or registered number"
                  className="input pl-10 py-2 text-sm"
                  aria-label="Search registry"
                />
              </div>
              <select
                value={classYearFilter}
                onChange={(event) => {
                  setClassYearFilter(event.target.value);
                  setSectionFilter('');
                }}
                className="input lg:w-44 py-2 text-sm"
                aria-label="Filter by class/year"
              >
                <option value="">All classes/years</option>
                {classYears.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
              <select
                value={sectionFilter}
                onChange={(event) => setSectionFilter(event.target.value)}
                className="input lg:w-40 py-2 text-sm"
                aria-label="Filter by section"
              >
                <option value="">All sections</option>
                {sectionOptions.map((section) => (
                  <option key={section} value={section}>
                    Section {section}
                  </option>
                ))}
              </select>
              <button
                onClick={load}
                disabled={loading}
                className="btn-secondary flex items-center justify-center gap-2 text-sm py-2 disabled:opacity-40"
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
              </button>
            </div>
            {loadError && (
              <div role="alert" className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
                <p className="text-red-300 text-xs">{loadError}</p>
                <button onClick={load} disabled={loading} className="shrink-0 text-red-200 text-xs font-semibold disabled:opacity-40">
                  Retry
                </button>
              </div>
            )}
          </div>

          {loading && students.length === 0 ? (
            <p className="text-white/30 text-sm py-12 text-center">Loading registry…</p>
          ) : students.length === 0 ? (
            <p className="text-white/30 text-sm py-12 text-center px-6">
              {search || classYearFilter || sectionFilter
                ? 'No students match these filters.'
                : 'Registry is empty. Import the student CSV once (left) to set up every class and section.'}
            </p>
          ) : (
            <div className="overflow-auto max-h-[560px]">
              <table className="w-full text-sm">
                <thead className="bg-white/5 text-white/40 text-xs uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-6 py-3">Student</th>
                    <th className="text-left px-6 py-3">Class / Section</th>
                    <th className="text-left px-6 py-3">Department</th>
                    <th className="text-left px-6 py-3">Status</th>
                    <th className="text-right px-6 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((student) => (
                    <tr key={student.id} className="border-t border-white/5 hover:bg-white/5">
                      <td className="px-6 py-3">
                        <div className="flex items-center gap-3">
                          <StudentAvatar name={student.name} photoUrl={student.photoUrl} />
                          <div>
                            <p className="text-white font-medium">{student.name}</p>
                            <p className="text-white/40 text-xs">{student.rollNo}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-3 text-white/60">{sectionLabel(student)}</td>
                      <td className="px-6 py-3 text-white/60">{student.department || '—'}</td>
                      <td className="px-6 py-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs capitalize ${
                            student.status === 'active'
                              ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                              : 'bg-orange-500/15 text-orange-400 border-orange-500/30'
                          }`}
                        >
                          {student.status === 'active' ? 'Active' : student.status}
                        </span>
                      </td>
                      <td className="px-6 py-3">
                        <div className="flex items-center justify-end gap-3 whitespace-nowrap">
                          <button
                            onClick={() => startEdit(student)}
                            className="text-indigo-300 hover:text-indigo-200 text-xs inline-flex items-center gap-1"
                          >
                            <Pencil size={13} /> Edit
                          </button>
                          {student.status === 'active' ? (
                            <button
                              onClick={() => toggleStatus(student)}
                              disabled={busyId === student.id}
                              className="text-orange-300 hover:text-orange-200 text-xs inline-flex items-center gap-1 disabled:opacity-40"
                            >
                              <Ban size={13} /> {busyId === student.id ? 'Deactivating…' : 'Deactivate'}
                            </button>
                          ) : (
                            <button
                              onClick={() => toggleStatus(student)}
                              disabled={busyId === student.id}
                              className="text-emerald-300 hover:text-emerald-200 text-xs inline-flex items-center gap-1 disabled:opacity-40"
                            >
                              <UserCheck size={13} /> {busyId === student.id ? 'Reactivating…' : 'Reactivate'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {editing && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="card w-full max-w-md" role="dialog" aria-label={`Edit ${editing.name}`}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="font-bold text-white">Edit student</h3>
              <button onClick={() => setEditing(null)} className="text-white/40 hover:text-white" aria-label="Close edit">
                <X size={18} />
              </button>
            </div>
            <p className="text-white/40 text-xs mb-4">
              Registered number {editing.rollNo} stays the same — it is the student’s identity.
            </p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-white/50 mb-1.5" htmlFor="registry-edit-name">Name</label>
                <input
                  id="registry-edit-name"
                  className="input"
                  value={editForm.name}
                  onChange={(event) => setEditForm({ ...editForm, name: event.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-white/50 mb-1.5" htmlFor="registry-edit-class">Class / Year</label>
                  <input
                    id="registry-edit-class"
                    className="input"
                    value={editForm.classYear}
                    onChange={(event) => setEditForm({ ...editForm, classYear: event.target.value })}
                    placeholder="3rd Year"
                  />
                </div>
                <div>
                  <label className="block text-xs text-white/50 mb-1.5" htmlFor="registry-edit-section">Section</label>
                  <input
                    id="registry-edit-section"
                    className="input"
                    value={editForm.section}
                    onChange={(event) => setEditForm({ ...editForm, section: event.target.value })}
                    placeholder="A"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-white/50 mb-1.5" htmlFor="registry-edit-dept">Department</label>
                <input
                  id="registry-edit-dept"
                  className="input"
                  value={editForm.department}
                  onChange={(event) => setEditForm({ ...editForm, department: event.target.value })}
                />
              </div>
              <div>
                <label className="block text-xs text-white/50 mb-1.5" htmlFor="registry-edit-photo">Photo URL</label>
                <input
                  id="registry-edit-photo"
                  className="input"
                  value={editForm.photoUrl}
                  onChange={(event) => setEditForm({ ...editForm, photoUrl: event.target.value })}
                  placeholder="https://…"
                />
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  onClick={saveEdit}
                  disabled={savingEdit}
                  className="btn-primary flex-1 flex items-center justify-center gap-2 disabled:opacity-40"
                >
                  <CheckCircle2 size={15} /> {savingEdit ? 'Saving…' : 'Save changes'}
                </button>
                <button onClick={() => setEditing(null)} disabled={savingEdit} className="btn-secondary flex-1 disabled:opacity-40">
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
