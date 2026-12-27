import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import {
  ShieldCheck, Users, UserCheck, UserX, Search, Upload, Plus, LogOut, Settings, Network,
  RefreshCw, KeyRound, Ban, CheckCircle2, Clock, History, X, FileSpreadsheet, Mail,
} from 'lucide-react';
import api, { getApiError } from '../../lib/api';
import { useAuth } from '../../hooks/useAuth';
import StudentRegistryPanel from './StudentRegistryPanel';
import BackupPanel from './BackupPanel';
import CertificateSettingsPanel from './CertificateSettingsPanel';

type CandidateStatus = 'pending' | 'active' | 'rejected' | 'suspended';

interface Candidate {
  id: string;
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  role: 'admin' | 'teacher' | 'student';
  status: CandidateStatus;
  activated: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

interface AuditLog {
  id: string;
  eventType: string;
  actorId: string | null;
  actorRole: string | null;
  targetUserId: string | null;
  ip: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}

interface TokenDialogState {
  title: string;
  url: string;
  note: string;
}

interface ImportResult {
  summary: { totalRows: number; created: number; rejected: number };
  rejected: Array<{ row: number; rollNo: string; reason: string }>;
  activationLinks: Array<{ rollNo: string; activationToken: string }>;
}

const STATUS_STYLES: Record<CandidateStatus, string> = {
  active: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
  pending: 'bg-amber-500/15 text-amber-700 border-amber-500/30',
  rejected: 'bg-red-500/15 text-red-700 border-red-500/30',
  suspended: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
};

const roleLabel = (role: string) => (role === 'admin' ? 'Administrator' : role === 'teacher' ? 'Teacher' : 'Student');

export default function AdminDashboard() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'candidates' | 'registry' | 'backup' | 'certificates' | 'audit'>('candidates');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [tokenDialog, setTokenDialog] = useState<TokenDialogState | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  const loadCandidates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/admin/candidates', {
        params: {
          search: search || undefined,
          status: statusFilter || undefined,
          role: roleFilter || undefined,
          limit: 100,
        },
      });
      setCandidates(res.data.candidates);
      setTotal(res.data.total);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status === 401 || status === 403) return;
      toast.error(status ? message : 'Cannot reach the server.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, roleFilter]);

  useEffect(() => {
    if (tab !== 'candidates') return;
    const timer = setTimeout(loadCandidates, 250);
    return () => clearTimeout(timer);
  }, [tab, loadCandidates]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await api.get('/admin/audit-logs', { params: { limit: 100 } });
      setAuditLogs(res.data.logs);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load audit logs.');
    } finally {
      setAuditLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'audit') loadAudit();
  }, [tab, loadAudit]);

  const stats = useMemo(
    () => ({
      total,
      pending: candidates.filter((candidate) => candidate.status === 'pending').length,
      active: candidates.filter((candidate) => candidate.status === 'active').length,
      blocked: candidates.filter((candidate) => candidate.status === 'suspended' || candidate.status === 'rejected').length,
    }),
    [candidates, total]
  );

  const runAction = async (candidate: Candidate, action: 'approve' | 'reject' | 'suspend' | 'activate') => {
    setBusyId(candidate.id);
    try {
      await api.post(`/admin/candidates/${candidate.id}/${action}`);
      toast.success(
        action === 'approve'
          ? `${candidate.name} approved`
          : action === 'reject'
            ? `${candidate.name} rejected`
            : action === 'suspend'
              ? `${candidate.name} suspended`
              : `${candidate.name} restored`
      );
      await loadCandidates();
      if (tab === 'audit') await loadAudit();
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const issueToken = async (candidate: Candidate, kind: 'invite' | 'password-reset-token') => {
    setBusyId(candidate.id);
    try {
      const res = await api.post(`/admin/candidates/${candidate.id}/${kind}`);
      const token = kind === 'invite' ? res.data.activationToken : res.data.resetToken;
      const path = kind === 'invite' ? '/account/activate' : '/account/reset';
      setTokenDialog({
        title: kind === 'invite' ? 'Account Activation Link' : 'Password Reset Link',
        url: `${window.location.origin}${path}?token=${encodeURIComponent(token)}`,
        note:
          kind === 'invite'
            ? 'Share this one-time link with the candidate. It expires in 7 days and can be used once.'
            : 'Share this one-time link with the candidate. It expires in 1 hour and can be used once.',
      });
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Could not issue the link.');
    } finally {
      setBusyId(null);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      toast.error('Choose a CSV file first');
      return;
    }

    setImporting(true);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post('/admin/candidates/import', formData);
      setImportResult(res.data);
      toast.success(`${res.data.summary.created} candidate(s) created`);
      if (fileRef.current) fileRef.current.value = '';
      await loadCandidates();
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  const copyToken = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.error('Copy failed. Select the link manually.');
    }
  };

  return (
    <div className="min-h-dvh bg-slate-100 flex flex-col">
      <header className="app-header px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <ShieldCheck className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">SecureAssess</h1>
          <span className="text-slate-500 text-sm">/ Administrator</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-slate-600 text-sm hidden md:block">{user?.name}</span>
          <button
            onClick={() => navigate('/admin/infrastructure/overview')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <Network size={15} /> Infrastructure
          </button>
          <button onClick={() => navigate('/admin/account')} className="btn-secondary flex items-center gap-2 text-sm py-2">
            <Settings size={15} /> Account
          </button>
          <button
            onClick={async () => {
              await logout();
              window.location.assign('/admin/login');
            }}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <LogOut size={15} /> Logout
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        {/* Stats */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: 'Accounts', value: stats.total, icon: Users, color: 'text-brand-700' },
            { label: 'Pending approval', value: stats.pending, icon: Clock, color: 'text-amber-700' },
            { label: 'Active', value: stats.active, icon: UserCheck, color: 'text-emerald-700' },
            { label: 'Suspended / rejected', value: stats.blocked, icon: UserX, color: 'text-red-700' },
          ].map((stat) => (
            <div key={stat.label} className="card flex items-center gap-4">
              <div className="w-10 h-10 rounded-lg bg-slate-50 flex items-center justify-center">
                <stat.icon className={`w-5 h-5 ${stat.color}`} />
              </div>
              <div>
                <p className="text-slate-600 text-xs">{stat.label}</p>
                <p className="text-2xl font-bold text-slate-900">{stat.value}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-200">
          <button
            onClick={() => setTab('candidates')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === 'candidates' ? 'border-indigo-500 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-700'
            }`}
          >
            Candidates
          </button>
          <button
            onClick={() => setTab('registry')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 transition-colors ${
              tab === 'registry' ? 'border-indigo-500 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-700'
            }`}
          >
            <Users size={14} /> Student Registry
          </button>
          <button
            onClick={() => setTab('backup')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 transition-colors ${
              tab === 'backup' ? 'border-indigo-500 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-700'
            }`}
          >
            Backup &amp; Recovery
          </button>
          <button
            onClick={() => setTab('certificates')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 transition-colors ${
              tab === 'certificates' ? 'border-indigo-500 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-700'
            }`}
          >
            Certificate Settings
          </button>
          <button
            onClick={() => setTab('audit')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px flex items-center gap-2 transition-colors ${
              tab === 'audit' ? 'border-indigo-500 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-700'
            }`}
          >
            <History size={14} /> Audit Log
          </button>
        </div>

        {tab === 'certificates' ? (
          <CertificateSettingsPanel />
        ) : tab === 'backup' ? (
          <BackupPanel />
        ) : tab === 'registry' ? (
          <StudentRegistryPanel />
        ) : tab === 'candidates' ? (
          <>
            {/* Filters */}
            <div className="card">
              <div className="flex flex-col lg:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by name, roll number or email"
                    className="input pl-10"
                  />
                </div>
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input lg:w-44">
                  <option value="">All statuses</option>
                  <option value="pending">Pending</option>
                  <option value="active">Active</option>
                  <option value="rejected">Rejected</option>
                  <option value="suspended">Suspended</option>
                </select>
                <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="input lg:w-40">
                  <option value="">All roles</option>
                  <option value="student">Students</option>
                  <option value="teacher">Teachers</option>
                  <option value="admin">Administrators</option>
                </select>
                <button onClick={loadCandidates} className="btn-secondary flex items-center justify-center gap-2">
                  <RefreshCw size={15} /> Refresh
                </button>
                <button onClick={() => setCreateOpen(true)} className="btn-primary flex items-center justify-center gap-2">
                  <Plus size={15} /> New Account
                </button>
              </div>
            </div>

            {/* Candidates table */}
            <div className="card p-0 overflow-hidden">
              <div className="table-wrap">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-slate-600 text-xs uppercase tracking-wider">
                    <tr>
                      <th className="text-left px-4 py-3">Candidate</th>
                      <th className="text-left px-4 py-3">Role</th>
                      <th className="text-left px-4 py-3">Status</th>
                      <th className="text-left px-4 py-3">Activation</th>
                      <th className="text-left px-4 py-3">Last login</th>
                      <th className="text-right px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-12 text-center text-slate-500">
                          Loading candidates...
                        </td>
                      </tr>
                    ) : candidates.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-12 text-center text-slate-500">
                          No accounts match these filters.
                        </td>
                      </tr>
                    ) : (
                      candidates.map((candidate) => (
                        <tr key={candidate.id} className="border-t border-slate-200 hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <p className="text-slate-900 font-medium">{candidate.name}</p>
                            <p className="text-slate-600 text-xs">
                              {candidate.rollNo}
                              {candidate.email ? ` · ${candidate.email}` : ''}
                              {candidate.department ? ` · ${candidate.department}` : ''}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-slate-700">{roleLabel(candidate.role)}</td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full border text-xs capitalize ${STATUS_STYLES[candidate.status]}`}>
                              {candidate.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-600 text-xs">
                            {candidate.activated ? 'Password set' : 'Invite pending'}
                          </td>
                          <td className="px-4 py-3 text-slate-600 text-xs">
                            {candidate.lastLoginAt || '—'}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              {candidate.role !== 'admin' && candidate.status === 'pending' && (
                                <>
                                  <ActionButton
                                    disabled={busyId === candidate.id}
                                    onClick={() => runAction(candidate, 'approve')}
                                    icon={<CheckCircle2 size={13} />}
                                    label="Approve"
                                    tone="emerald"
                                  />
                                  <ActionButton
                                    disabled={busyId === candidate.id}
                                    onClick={() => runAction(candidate, 'reject')}
                                    icon={<X size={13} />}
                                    label="Reject"
                                    tone="red"
                                  />
                                </>
                              )}
                              {candidate.role !== 'admin' && candidate.status === 'active' && (
                                <ActionButton
                                  disabled={busyId === candidate.id}
                                  onClick={() => runAction(candidate, 'suspend')}
                                  icon={<Ban size={13} />}
                                  label="Suspend"
                                  tone="orange"
                                />
                              )}
                              {candidate.role !== 'admin' && (candidate.status === 'suspended' || candidate.status === 'rejected') && (
                                <ActionButton
                                  disabled={busyId === candidate.id}
                                  onClick={() => runAction(candidate, 'activate')}
                                  icon={<UserCheck size={13} />}
                                  label="Restore"
                                  tone="emerald"
                                />
                              )}
                              {candidate.role !== 'admin' && (
                                <>
                                  <ActionButton
                                    disabled={busyId === candidate.id}
                                    onClick={() => issueToken(candidate, 'invite')}
                                    icon={<Mail size={13} />}
                                    label="Invite"
                                    tone="indigo"
                                  />
                                  <ActionButton
                                    disabled={busyId === candidate.id}
                                    onClick={() => issueToken(candidate, 'password-reset-token')}
                                    icon={<KeyRound size={13} />}
                                    label="Reset link"
                                    tone="slate"
                                  />
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* CSV import */}
            <form onSubmit={handleImport} className="card">
              <div className="flex items-center gap-2 mb-3">
                <FileSpreadsheet size={16} className="text-brand-700" />
                <h2 className="font-semibold text-slate-900">Import Candidates (CSV)</h2>
              </div>
              <p className="text-slate-600 text-xs mb-4">
                Required columns: <span className="font-mono text-slate-700">name, rollNo</span>. Optional:{' '}
                <span className="font-mono text-slate-700">email, department, systemNo</span>. Imported accounts are
                created as <span className="text-amber-700">pending students</span> with one-time activation links.
                Passwords are never read from the file.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="input flex-1 file:mr-3 file:py-1 file:px-3 file:rounded-md file:border-0 file:bg-brand-600/30 file:text-brand-700 file:text-sm"
                />
                <button type="submit" className="btn-primary flex items-center justify-center gap-2" disabled={importing}>
                  <Upload size={15} /> {importing ? 'Importing...' : 'Import CSV'}
                </button>
              </div>

              {importResult && (
                <div className="mt-4 space-y-3">
                  <div className="flex flex-wrap gap-4 text-sm bg-slate-50 rounded-lg p-3">
                    <span className="text-slate-700">Rows: {importResult.summary.totalRows}</span>
                    <span className="text-emerald-700">Created: {importResult.summary.created}</span>
                    <span className="text-red-700">Rejected: {importResult.summary.rejected}</span>
                  </div>

                  {importResult.rejected.length > 0 && (
                    <div className="max-h-48 overflow-y-auto text-xs">
                      {importResult.rejected.map((row, index) => (
                        <div key={`${row.row}-${index}`} className="flex gap-3 py-1 border-b border-slate-200 last:border-0">
                          <span className="text-slate-500 w-16">Row {row.row}</span>
                          <span className="text-slate-600 w-24">{row.rollNo || '—'}</span>
                          <span className="text-red-700">{row.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {importResult.activationLinks.length > 0 && (
                    <div>
                      <p className="text-slate-600 text-xs mb-2">Activation links (shown once):</p>
                      <div className="max-h-48 overflow-y-auto space-y-2">
                        {importResult.activationLinks.map((entry) => {
                          const url = `${window.location.origin}/account/activate?token=${encodeURIComponent(entry.activationToken)}`;
                          return (
                            <div key={entry.rollNo} className="flex items-center gap-3 text-xs bg-slate-50 rounded-lg p-2">
                              <span className="text-slate-700 w-28 shrink-0">{entry.rollNo}</span>
                              <span className="text-slate-500 truncate flex-1 font-mono">{url}</span>
                              <button type="button" onClick={() => copyToken(url)} className="text-brand-700 hover:text-brand-700 shrink-0">
                                Copy
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </form>
          </>
        ) : (
          <div className="card">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <History size={16} className="text-brand-700" />
                <h2 className="font-semibold text-slate-900">Identity & Access Audit Log</h2>
              </div>
              <button onClick={loadAudit} className="btn-secondary text-sm py-1.5 flex items-center gap-2">
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
            <p className="text-slate-500 text-xs mb-4">
              Append-only at the application level. Passwords, tokens and secrets are never recorded.
            </p>

            {auditLoading ? (
              <p className="text-slate-500 text-sm py-8 text-center">Loading audit entries...</p>
            ) : auditLogs.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">No audit entries yet.</p>
            ) : (
              <div className="max-h-[600px] overflow-y-auto divide-y divide-slate-200">
                {auditLogs.map((log) => (
                  <div key={log.id} className="py-2.5 flex items-start gap-3 text-xs">
                    <span className="text-slate-500 w-36 shrink-0">{log.createdAt}</span>
                    <span className="text-brand-700 font-mono w-56 shrink-0">{log.eventType}</span>
                    <span className="text-slate-600 w-24 shrink-0">{log.actorRole || 'system'}</span>
                    <span className="text-slate-500 truncate flex-1">
                      {Object.entries(log.metadata || {})
                        .map(([key, value]) => `${key}=${String(value)}`)
                        .join(' · ') || '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      <AnimatePresence>
        {createOpen && (
          <CreateAccountModal
            key="create-account"
            onClose={() => setCreateOpen(false)}
            onCreated={async (token) => {
              setCreateOpen(false);
              await loadCandidates();
              if (token) {
                setTokenDialog({
                  title: 'Account Activation Link',
                  url: `${window.location.origin}/account/activate?token=${encodeURIComponent(token)}`,
                  note: 'Share this one-time link with the new account holder. It expires in 7 days and can be used once.',
                });
              }
            }}
          />
        )}

        {tokenDialog && (
          <Modal key="token-dialog" onClose={() => setTokenDialog(null)} title={tokenDialog.title}>
            <p className="text-slate-600 text-sm mb-3">{tokenDialog.note}</p>
            <div className="bg-black/30 border border-slate-200 rounded-lg p-3 text-xs font-mono text-brand-700 break-all">
              {tokenDialog.url}
            </div>
            <div className="flex gap-3 mt-4">
              <button onClick={() => copyToken(tokenDialog.url)} className="btn-primary flex-1">
                Copy Link
              </button>
              <button onClick={() => setTokenDialog(null)} className="btn-secondary flex-1">
                Close
              </button>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  );
}

function ActionButton({
  onClick,
  icon,
  label,
  tone,
  disabled,
}: {
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  tone: 'emerald' | 'red' | 'orange' | 'indigo' | 'slate';
  disabled?: boolean;
}) {
  const tones: Record<string, string> = {
    emerald: 'text-emerald-700 border-emerald-500/30 hover:bg-emerald-500/10',
    red: 'text-red-700 border-red-500/30 hover:bg-red-500/10',
    orange: 'text-orange-400 border-orange-500/30 hover:bg-orange-500/10',
    indigo: 'text-brand-700 border-brand-500/30 hover:bg-brand-500/10',
    slate: 'text-slate-600 border-slate-200 hover:bg-slate-50',
  };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs transition-colors disabled:opacity-40 ${tones[tone]}`}
    >
      {icon}
      {label}
    </button>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="modal-overlay"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="card w-full max-w-md"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-slate-900">{title}</h3>
          <button onClick={onClose} className="text-slate-600 hover:text-slate-900">
            <X size={18} />
          </button>
        </div>
        {children}
      </motion.div>
    </motion.div>
  );
}

function CreateAccountModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (activationToken?: string) => void;
}) {
  const [form, setForm] = useState({
    role: 'student' as 'student' | 'teacher',
    name: '',
    rollNo: '',
    email: '',
    department: '',
    systemNo: '',
    password: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const update = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.rollNo.trim()) {
      toast.error('Name and roll number / staff ID are required');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post('/admin/candidates', {
        role: form.role,
        name: form.name.trim(),
        rollNo: form.rollNo.trim().toUpperCase(),
        email: form.email.trim() || undefined,
        department: form.department.trim() || undefined,
        systemNo: form.systemNo ? Number(form.systemNo) : undefined,
        password: form.password || undefined,
      });
      toast.success('Account created');
      onCreated(res.data.activationToken);
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Could not create the account.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title="Create Account" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs text-slate-600 mb-1.5">Role</label>
          <select className="input" value={form.role} onChange={update('role')}>
            <option value="student">Student</option>
            <option value="teacher">Teacher / Proctor</option>
          </select>
          <p className="text-slate-500 text-xs mt-1">Administrator accounts can only be created with the bootstrap CLI.</p>
        </div>

        <div>
          <label className="block text-xs text-slate-600 mb-1.5">Full name *</label>
          <input className="input" value={form.name} onChange={update('name')} required />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-slate-600 mb-1.5">Roll No / Staff ID *</label>
            <input className="input uppercase" value={form.rollNo} onChange={update('rollNo')} required />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-1.5">System No</label>
            <input type="number" min={1} className="input" value={form.systemNo} onChange={update('systemNo')} />
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-600 mb-1.5">Email</label>
          <input type="email" className="input" value={form.email} onChange={update('email')} />
        </div>

        <div>
          <label className="block text-xs text-slate-600 mb-1.5">Department</label>
          <input className="input" value={form.department} onChange={update('department')} />
        </div>

        <div>
          <label className="block text-xs text-slate-600 mb-1.5">Initial password (optional)</label>
          <input type="password" className="input" value={form.password} onChange={update('password')} autoComplete="new-password" />
          <p className="text-slate-500 text-xs mt-1">
            Leave blank to generate a one-time activation link instead. Passwords must be at least 10 characters.
          </p>
        </div>

        <div className="flex gap-3 pt-2">
          <button type="submit" className="btn-primary flex-1" disabled={submitting}>
            {submitting ? 'Creating...' : 'Create Account'}
          </button>
          <button type="button" onClick={onClose} className="btn-secondary flex-1">
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
