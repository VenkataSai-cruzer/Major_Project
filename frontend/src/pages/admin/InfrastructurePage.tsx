import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Copy,
  KeyRound,
  LayoutDashboard,
  Link2,
  Monitor,
  Network,
  Plus,
  RefreshCw,
  Router,
  Save,
  Server,
  ShieldCheck,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';
import { enrollmentLink } from '../../lib/device';
import SebAdminPanel from './SebAdminPanel';

interface NetworkProfile {
  id: string;
  name: string;
  description: string;
  cidrs: string[];
  isActive: boolean;
  previousProfileId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface PolicyResponse {
  boundary: string[];
  effective: {
    cidrs: string[];
    source: 'profile' | 'environment';
    profileId: string | null;
    profileName: string | null;
    profileInvalid: boolean;
  };
}

interface Diagnostics {
  configured: {
    environmentBoundary: string[];
    trustedProxies: string[];
    effectiveCIDRs: string[];
    policySource: string;
    profileId: string | null;
    profileName: string | null;
    profileInvalid: boolean;
  };
  observed: Array<{
    name: string;
    family: string;
    address: string;
    netmask: string;
    cidr: string | null;
    mac: string;
    internal: boolean;
  }>;
  note: string;
}

interface LabDevice {
  id: string;
  deviceId: string;
  name: string;
  labRoom: string;
  assignedIp: string | null;
  status: 'pending' | 'approved' | 'revoked';
  credentialVersion: number;
  enrolledAt?: string | null;
  deviceRole?: 'student' | 'console';
  lastSeenAt: string | null;
  approvedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface BulkCreatedDevice {
  id: string;
  deviceId: string;
  name: string;
  labRoom: string;
  status: string;
  enrollmentCode: string;
  enrollPath: string;
  expiresAt: string;
}

interface IssuedEnrollment {
  name: string;
  deviceId: string;
  link: string;
  expiresAt: string;
}

const EMPTY_FORM = { name: '', description: '', cidrs: '' };
const EMPTY_BULK_FORM = { labRoom: '', prefix: 'LAB-PC-', count: '70', startAt: '1' };

function formatDateTime(value: string | null | undefined): string {
  if (!value) return 'Never';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}
const EMPTY_DEVICE_FORM = { deviceId: '', name: '', labRoom: '', assignedIp: '' };

/** Device credential is generated in the browser; the server only stores a hash. */
function generateDeviceCredential(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export default function InfrastructurePage() {
  const navigate = useNavigate();

  const [profiles, setProfiles] = useState<NetworkProfile[]>([]);
  const [policy, setPolicy] = useState<PolicyResponse | null>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [devices, setDevices] = useState<LabDevice[]>([]);
  const [deviceForm, setDeviceForm] = useState(EMPTY_DEVICE_FORM);
  const [deviceSaving, setDeviceSaving] = useState(false);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [issuedCredential, setIssuedCredential] = useState<{ deviceId: string; credential: string } | null>(null);

  const [bulkForm, setBulkForm] = useState(EMPTY_BULK_FORM);
  const [bulkSaving, setBulkSaving] = useState(false);
  // One-time enrollment links from the last bulk create. The server cannot
  // show these codes again, so they stay until the admin dismisses them.
  const [bulkResult, setBulkResult] = useState<BulkCreatedDevice[] | null>(null);
  const [issuedEnrollment, setIssuedEnrollment] = useState<IssuedEnrollment | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [profilesRes, policyRes, diagnosticsRes, devicesRes] = await Promise.all([
        api.get('/infrastructure/network/profiles'),
        api.get('/infrastructure/network/policy'),
        api.get('/infrastructure/network/diagnostics'),
        api.get('/infrastructure/devices'),
      ]);
      setProfiles(profilesRes.data.profiles);
      setPolicy(policyRes.data);
      setDiagnostics(diagnosticsRes.data);
      setDevices(devicesRes.data.devices);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load infrastructure settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const save = async () => {
    if (!form.name.trim() || !form.cidrs.trim()) {
      toast.error('Give a name and at least one lab network address, e.g. 192.168.1.0/24.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name,
        description: form.description,
        cidrs: form.cidrs,
      };
      if (editingId) {
        await api.patch(`/infrastructure/network/profiles/${editingId}`, payload);
        toast.success('Network profile updated.');
      } else {
        await api.post('/infrastructure/network/profiles', payload);
        toast.success('Network profile created.');
      }
      resetForm();
      await load();
    } catch (error) {
      const { message } = getApiError(error);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const activate = async (profile: NetworkProfile) => {
    if (!window.confirm(`Activate "${profile.name}"? This changes the laboratory network policy used at examination start.`)) {
      return;
    }
    setBusyId(profile.id);
    try {
      await api.post(`/infrastructure/network/profiles/${profile.id}/activate`);
      toast.success(`Activated ${profile.name}.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyId(null);
    }
  };

  const rollback = async () => {
    if (!window.confirm('Restore the previous network profile?')) return;
    setSaving(true);
    try {
      await api.post('/infrastructure/network/rollback');
      toast.success('Previous network profile restored.');
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setSaving(false);
    }
  };

  const registerDevice = async () => {
    if (!deviceForm.deviceId.trim() || !deviceForm.name.trim()) {
      toast.error('Device ID and computer name are required.');
      return;
    }

    setDeviceSaving(true);
    const credential = generateDeviceCredential();
    try {
      const res = await api.post('/infrastructure/devices', { ...deviceForm, credential });
      setIssuedCredential({ deviceId: res.data.device.deviceId, credential });
      setDeviceForm(EMPTY_DEVICE_FORM);
      toast.success('Computer registered as pending.');
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setDeviceSaving(false);
    }
  };

  const approveDevice = async (device: LabDevice) => {
    setBusyDeviceId(device.id);
    try {
      await api.post(`/infrastructure/devices/${device.id}/approve`);
      toast.success(`${device.deviceId} approved.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyDeviceId(null);
    }
  };

  const revokeDevice = async (device: LabDevice) => {
    if (!window.confirm(`Revoke ${device.deviceId}? Its credential will stop granting examination access.`)) return;
    setBusyDeviceId(device.id);
    try {
      await api.post(`/infrastructure/devices/${device.id}/revoke`);
      toast.success(`${device.deviceId} revoked.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyDeviceId(null);
    }
  };

  const rotateDevice = async (device: LabDevice) => {
    if (!window.confirm(`Rotate the credential for ${device.deviceId}? The current credential stops working immediately.`)) {
      return;
    }
    setBusyDeviceId(device.id);
    const credential = generateDeviceCredential();
    try {
      await api.post(`/infrastructure/devices/${device.id}/rotate-credential`, { credential });
      setIssuedCredential({ deviceId: device.deviceId, credential });
      toast.success('Credential rotated.');
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyDeviceId(null);
    }
  };

  const copyText = async (text: string, successMessage: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(successMessage);
    } catch {
      toast.error('Copy failed. Select the text and copy it manually.');
    }
  };

  const createBulkDevices = async () => {
    const labRoom = bulkForm.labRoom.trim();
    const prefix = bulkForm.prefix.trim();
    const count = Number(bulkForm.count);
    const startAt = Number(bulkForm.startAt);
    if (!labRoom || !prefix) {
      toast.error('Lab room and computer name prefix are required.');
      return;
    }
    if (!Number.isInteger(count) || count < 1 || count > 500) {
      toast.error('Number of computers must be a whole number between 1 and 500.');
      return;
    }
    if (!Number.isInteger(startAt) || startAt < 0) {
      toast.error('Start number must be a whole number (0 or more).');
      return;
    }

    setBulkSaving(true);
    try {
      const res = await api.post('/infrastructure/devices/bulk', { labRoom, prefix, count, startAt });
      const created: BulkCreatedDevice[] = Array.isArray(res.data.devices) ? res.data.devices : [];
      setBulkResult(created);
      toast.success(
        `${created.length} computer${created.length === 1 ? '' : 's'} created. Copy or print the enrollment links below — each code is shown only once.`,
        { duration: 8000 }
      );
      await load();
      document
        .getElementById('bulk-enrollment-links')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBulkSaving(false);
    }
  };

  const copyAllBulkLinks = async () => {
    if (!bulkResult || bulkResult.length === 0) return;
    const lines = bulkResult.map((device) => {
      const label = device.name && device.name !== device.deviceId
        ? `${device.name} (${device.deviceId})`
        : device.deviceId;
      return `${label} — ${enrollmentLink(device.enrollPath)}`;
    });
    const header = bulkResult[0].labRoom ? `Enrollment links — ${bulkResult[0].labRoom}\n` : 'Enrollment links\n';
    await copyText(
      header + lines.join('\n'),
      'All enrollment links copied. Paste them into a document to print — open each link only on its own PC.'
    );
  };

  const newEnrollmentCode = async (device: LabDevice) => {
    if (
      !window.confirm(
        `Create a new enrollment code for ${device.name} (${device.deviceId})? ` +
          'Any earlier unused code for this PC stops working. Open the new link on that PC to enroll its browser.'
      )
    ) {
      return;
    }
    setBusyDeviceId(device.id);
    try {
      const res = await api.post(`/infrastructure/devices/${device.id}/enrollment-code`);
      setIssuedEnrollment({
        name: res.data.device?.name || device.name,
        deviceId: res.data.device?.deviceId || device.deviceId,
        link: enrollmentLink(res.data.enrollPath),
        expiresAt: res.data.expiresAt,
      });
      toast.success(`New enrollment link created for ${device.name}. It is shown once, below.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyDeviceId(null);
    }
  };

  const toggleDeviceRole = async (device: LabDevice) => {
    const nextRole = device.deviceRole === 'console' ? 'student' : 'console';
    if (
      !window.confirm(
        nextRole === 'console'
          ? `Make ${device.name} the server/console computer? No student can write an exam on it, and seating will skip it.`
          : `Make ${device.name} a student PC again? Staff login will be blocked on it.`
      )
    ) return;
    setBusyDeviceId(device.id);
    try {
      await api.post(`/infrastructure/devices/${device.id}/role`, { role: nextRole });
      toast.success(`${device.name} is now a ${nextRole === 'console' ? 'console (admin/teacher only)' : 'student PC'}.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyDeviceId(null);
    }
  };

  const copyCredential = async () => {
    if (!issuedCredential) return;
    try {
      await navigator.clipboard.writeText(issuedCredential.credential);
      toast.success('Credential copied. Store it in the Lab Agent configuration.');
    } catch {
      toast.error('Copy failed. Select the credential manually.');
    }
  };

  const startEdit = (profile: NetworkProfile) => {
    setEditingId(profile.id);
    setForm({
      name: profile.name,
      description: profile.description,
      cidrs: profile.cidrs.join('\n'),
    });
  };

  const activeProfile = profiles.find((profile) => profile.isActive) ?? null;
  const approvedDevices = devices.filter((device) => device.status === 'approved').length;

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="app-header px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Network className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">Lab computers &amp; settings</h1>
          <span className="text-slate-500 text-sm">/ Network policy</span>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/admin/lab')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <LayoutDashboard size={15} /> Overview
          </button>
          <button
            onClick={() => navigate('/admin/lab/equipment')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <Router size={15} /> Equipment
          </button>
          <button
            onClick={() => navigate('/admin/lab/cctv')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <Camera size={15} /> CCTV
          </button>
          <button
            onClick={() => navigate('/admin/lab/server')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <Server size={15} /> Server
          </button>
          <button onClick={() => load()} className="btn-secondary flex items-center gap-2 text-sm py-2" disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          <button onClick={() => navigate('/admin')} className="btn-secondary flex items-center gap-2 text-sm py-2">
            <ArrowLeft size={15} /> Admin
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <div className="card border-amber-500/30 bg-amber-500/5">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-amber-800">Application policy only</p>
              <p className="text-slate-600 text-sm mt-1">
                These settings control which networks SecureAssess accepts examination traffic from. Saving a CIDR
                does not change the operating-system network adapter, router, switch, DHCP, VLAN or firewall.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="card">
            <p className="text-slate-600 text-xs uppercase tracking-wide">Environment boundary</p>
            <div className="flex flex-wrap gap-2 mt-3">
              {(policy?.boundary ?? []).length === 0 ? (
                <span className="text-red-700 text-sm">LAB_SUBNET_CIDRS is not configured.</span>
              ) : (
                policy!.boundary.map((cidr) => (
                  <span key={cidr} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-sm text-slate-900">
                    {cidr}
                  </span>
                ))
              )}
            </div>
            <p className="text-slate-500 text-xs mt-3">Profiles may narrow this boundary, never expand it.</p>
          </div>

          <div className="card">
            <p className="text-slate-600 text-xs uppercase tracking-wide">Effective policy</p>
            <p className="text-slate-900 font-semibold mt-2">
              {policy?.effective.source === 'profile'
                ? policy.effective.profileName || 'Active profile'
                : 'Environment boundary'}
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              {(policy?.effective.cidrs ?? []).map((cidr) => (
                <span key={cidr} className="bg-brand-500/15 border border-brand-500/30 rounded-lg px-2.5 py-1 text-sm text-brand-700">
                  {cidr}
                </span>
              ))}
            </div>
            {policy?.effective.profileInvalid && (
              <p className="text-red-700 text-xs mt-3">
                The active profile is outside the current boundary and was not applied.
              </p>
            )}
          </div>

          <div className="card flex flex-col justify-between">
            <div>
              <p className="text-slate-600 text-xs uppercase tracking-wide">Active profile</p>
              <p className="text-slate-900 font-semibold mt-2">{activeProfile?.name ?? 'None'}</p>
              <p className="text-slate-500 text-xs mt-1">
                {activeProfile ? activeProfile.cidrs.join(', ') : 'Examination start uses the environment boundary.'}
              </p>
            </div>
            <button
              onClick={rollback}
              disabled={!activeProfile?.previousProfileId || saving}
              className="btn-secondary text-sm py-2 mt-4 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Roll back to previous
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="xl:col-span-2 card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Server size={16} className="text-brand-700" /> Network profiles
              </h2>
              <span className="text-slate-500 text-sm">{profiles.length} saved</span>
            </div>

            {profiles.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">No network profiles yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-600 border-b border-slate-200">
                      <th className="py-2 pr-4 font-medium">Name</th>
                      <th className="py-2 pr-4 font-medium">CIDRs</th>
                      <th className="py-2 pr-4 font-medium">State</th>
                      <th className="py-2 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profiles.map((profile) => (
                      <tr key={profile.id} className="border-b border-slate-200 last:border-0">
                        <td className="py-3 pr-4">
                          <p className="text-slate-900 font-medium">{profile.name}</p>
                          {profile.description && <p className="text-slate-500 text-xs mt-0.5">{profile.description}</p>}
                        </td>
                        <td className="py-3 pr-4 text-slate-700">
                          <div className="flex flex-wrap gap-1.5">
                            {profile.cidrs.map((cidr) => (
                              <span key={cidr} className="bg-slate-50 rounded px-2 py-0.5 text-xs">{cidr}</span>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 pr-4">
                          {profile.isActive ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-700 text-xs bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2.5 py-1">
                              <CheckCircle2 size={12} /> Active
                            </span>
                          ) : (
                            <span className="text-slate-600 text-xs">Inactive</span>
                          )}
                        </td>
                        <td className="py-3 text-right whitespace-nowrap">
                          <button
                            onClick={() => startEdit(profile)}
                            disabled={profile.isActive}
                            className="text-brand-700 hover:text-brand-700 text-xs disabled:opacity-30 disabled:cursor-not-allowed mr-3"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => activate(profile)}
                            disabled={profile.isActive || busyId === profile.id}
                            className="text-emerald-700 hover:text-emerald-700 text-xs disabled:opacity-30 disabled:cursor-not-allowed"
                          >
                            {busyId === profile.id ? 'Activating...' : 'Activate'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h2 className="font-semibold text-slate-900 flex items-center gap-2 mb-4">
              <ShieldCheck size={16} className="text-brand-700" />
              {editingId ? 'Edit profile' : 'New profile'}
            </h2>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-600 mb-1 block">Name</label>
                <input
                  className="input"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  placeholder="Main examination lab"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Description (optional)</label>
                <input
                  className="input"
                  value={form.description}
                  onChange={(event) => setForm({ ...form, description: event.target.value })}
                  placeholder="Lab 2, ground floor"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Lab network addresses (advanced)</label>
                <textarea
                  className="input resize-none h-28 font-mono text-sm"
                  value={form.cidrs}
                  onChange={(event) => setForm({ ...form, cidrs: event.target.value })}
                  placeholder={'10.20.5.0/24\n10.20.6.0/24'}
                />
                <p className="text-slate-500 text-xs mt-1">Which computer addresses may open exams, e.g. 192.168.1.0/24. One per line. Ask your lab in-charge if unsure.</p>
              </div>

              <div className="flex gap-2 pt-1">
                {editingId && (
                  <button onClick={resetForm} className="btn-secondary flex-1 text-sm py-2">
                    Cancel
                  </button>
                )}
                <button
                  onClick={save}
                  disabled={saving}
                  className="btn-primary flex-1 text-sm py-2 flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Save size={14} /> {saving ? 'Saving...' : editingId ? 'Save changes' : 'Create profile'}
                </button>
              </div>
            </div>
          </div>
        </div>

        {issuedCredential && (
          <div className="card border-brand-500/30 bg-brand-500/5">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="font-semibold text-brand-700">Copy this credential now — it will not be shown again</p>
                <p className="text-slate-600 text-sm mt-1">
                  Store it in the Lab Agent configuration for <span className="font-mono">{issuedCredential.deviceId}</span>.
                  SecureAssess stores only a hash and cannot retrieve the value later.
                </p>
                <code className="block mt-3 bg-slate-900/50 border border-slate-200 rounded-lg px-3 py-2 text-xs font-mono text-brand-700 break-all">
                  {issuedCredential.credential}
                </code>
              </div>
              <div className="flex md:flex-col gap-2 flex-shrink-0">
                <button onClick={copyCredential} className="btn-secondary text-sm py-2 flex items-center gap-2">
                  <Copy size={14} /> Copy
                </button>
                <button onClick={() => setIssuedCredential(null)} className="btn-secondary text-sm py-2">
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        {issuedEnrollment && (
          <div className="card border-brand-500/30 bg-brand-500/5">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="font-semibold text-brand-700">
                  Enrollment link for {issuedEnrollment.name} — shown only once
                </p>
                <p className="text-slate-600 text-sm mt-1">
                  Open this link on <span className="font-mono">{issuedEnrollment.deviceId}</span> itself
                  (no login needed). It enrolls that PC’s browser once and then stops working.
                  Expires {formatDateTime(issuedEnrollment.expiresAt)}.
                </p>
                <code className="block mt-3 bg-slate-900/50 border border-slate-200 rounded-lg px-3 py-2 text-xs font-mono text-brand-700 break-all">
                  {issuedEnrollment.link}
                </code>
              </div>
              <div className="flex md:flex-col gap-2 flex-shrink-0">
                <button
                  onClick={() => copyText(issuedEnrollment.link, 'Enrollment link copied. Open it only on that PC.')}
                  className="btn-secondary text-sm py-2 flex items-center gap-2"
                >
                  <Copy size={14} /> Copy link
                </button>
                <button onClick={() => setIssuedEnrollment(null)} className="btn-secondary text-sm py-2">
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="xl:col-span-2 card">
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Monitor size={16} className="text-brand-700" /> Laboratory computers
              </h2>
              <span className="text-slate-500 text-sm">
                {devices.length} registered · {approvedDevices} approved
              </span>
            </div>

            {devices.length > 0 && (
              <p className="text-amber-700/80 text-xs mb-4">
                Device verification is active. Students must present an approved device credential on every examination
                request. IP address and heartbeat do not prove physical presence.
              </p>
            )}

            {devices.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">No laboratory computers registered.</p>
            ) : (
              <div className="table-wrap">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-600 border-b border-slate-200">
                      <th className="py-2 pr-4 font-medium">Computer</th>
                      <th className="py-2 pr-4 font-medium">Lab / IP</th>
                      <th className="py-2 pr-4 font-medium">Status</th>
                      <th className="py-2 pr-4 font-medium">Enrolled</th>
                      <th className="py-2 pr-4 font-medium">Last seen</th>
                      <th className="py-2 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {devices.map((device) => (
                      <tr key={device.id} className="border-b border-slate-200 last:border-0">
                        <td className="py-3 pr-4">
                          <p className="text-slate-900 font-medium">{device.name}</p>
                          <p className="text-slate-600 text-xs font-mono mt-0.5">{device.deviceId}</p>
                        </td>
                        <td className="py-3 pr-4 text-slate-700">
                          <p>{device.labRoom || '—'}</p>
                          <p className="text-slate-500 text-xs font-mono mt-0.5">{device.assignedIp || 'No address'}</p>
                        </td>
                        <td className="py-3 pr-4">
                          {device.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-700 text-xs bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2.5 py-1">
                              <CheckCircle2 size={12} /> Approved
                            </span>
                          ) : device.status === 'pending' ? (
                            <span className="inline-flex items-center gap-1.5 text-amber-700 text-xs bg-amber-500/10 border border-amber-500/30 rounded-full px-2.5 py-1">
                              Pending
                            </span>
                          ) : (
                            <span className="text-red-700 text-xs">Revoked</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-slate-600 text-xs">
                          {device.enrolledAt ? formatDateTime(device.enrolledAt) : 'Not yet'}
                        </td>
                        <td className="py-3 pr-4 text-slate-600 text-xs">{formatDateTime(device.lastSeenAt)}</td>
                        <td className="py-3 text-right whitespace-nowrap">
                          {device.status === 'pending' && (
                            <button
                              onClick={() => approveDevice(device)}
                              disabled={busyDeviceId === device.id}
                              className="text-emerald-700 hover:text-emerald-700 text-xs disabled:opacity-30 mr-3"
                            >
                              Approve
                            </button>
                          )}
                          {device.status !== 'revoked' && (
                            <button
                              onClick={() => revokeDevice(device)}
                              disabled={busyDeviceId === device.id}
                              className="text-red-700 hover:text-red-700 text-xs disabled:opacity-30 mr-3"
                            >
                              Revoke
                            </button>
                          )}
                          <button
                            onClick={() => newEnrollmentCode(device)}
                            disabled={busyDeviceId === device.id}
                            className="text-brand-700 hover:text-brand-700 text-xs disabled:opacity-30 mr-3"
                            title="Create a one-time link to enroll this PC's browser"
                          >
                            {busyDeviceId === device.id ? 'Working…' : 'New enrollment code'}
                          </button>
                          <button
                            onClick={() => rotateDevice(device)}
                            disabled={busyDeviceId === device.id}
                            className="text-brand-700 hover:text-brand-700 text-xs disabled:opacity-30"
                          >
                            Rotate credential
                          </button>
                          <button
                            onClick={() => toggleDeviceRole(device)}
                            disabled={busyDeviceId === device.id}
                            className="text-amber-700 hover:text-amber-800 text-xs disabled:opacity-30 ml-3"
                            title="Console = server PC (admin/teacher only, no student exam). Student PC = exam only."
                          >
                            {device.deviceRole === 'console' ? 'Console PC — make student' : 'Make console PC'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-6">
          <div className="card">
            <h2 className="font-semibold text-slate-900 flex items-center gap-2 mb-2">
              <Monitor size={16} className="text-brand-700" /> Create a whole lab
            </h2>
            <p className="text-slate-600 text-xs mb-4 leading-relaxed">
              Creates every PC in the lab at once and gives one enrollment link per PC. Open each
              link on its own PC (no login, nothing to install) — that browser is then enrolled.
              Updates reach every PC automatically because it is just the web app.
            </p>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-600 mb-1 block">Lab room</label>
                <input
                  className="input"
                  value={bulkForm.labRoom}
                  onChange={(event) => setBulkForm({ ...bulkForm, labRoom: event.target.value })}
                  placeholder="Lab A"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Computer name prefix</label>
                <input
                  className="input font-mono"
                  value={bulkForm.prefix}
                  onChange={(event) => setBulkForm({ ...bulkForm, prefix: event.target.value })}
                  placeholder="LAB-PC-"
                />
                <p className="text-slate-500 text-xs mt-1">Names become LAB-PC-01, LAB-PC-02, …</p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">How many PCs</label>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={500}
                    value={bulkForm.count}
                    onChange={(event) => setBulkForm({ ...bulkForm, count: event.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">Start number</label>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={bulkForm.startAt}
                    onChange={(event) => setBulkForm({ ...bulkForm, startAt: event.target.value })}
                  />
                </div>
              </div>

              <button
                onClick={createBulkDevices}
                disabled={bulkSaving}
                className="btn-primary w-full text-sm py-2 flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Link2 size={14} /> {bulkSaving ? 'Creating computers…' : 'Create computers + enrollment links'}
              </button>

              <p className="text-slate-500 text-xs leading-relaxed">
                Each enrollment code works once and is shown only once — copy or print the list
                straight after creating. Browser enrollment can be copied by someone with access to
                that browser profile; an installed Lab Agent is the stronger end state.
              </p>
            </div>
          </div>

          <div className="card">
            <h2 className="font-semibold text-slate-900 flex items-center gap-2 mb-4">
              <Plus size={16} className="text-brand-700" /> Register computer
            </h2>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-600 mb-1 block">Device ID</label>
                <input
                  className="input font-mono"
                  value={deviceForm.deviceId}
                  onChange={(event) => setDeviceForm({ ...deviceForm, deviceId: event.target.value })}
                  placeholder="LAB-PC-01"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Computer name</label>
                <input
                  className="input"
                  value={deviceForm.name}
                  onChange={(event) => setDeviceForm({ ...deviceForm, name: event.target.value })}
                  placeholder="Examination PC 01"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Lab or room</label>
                <input
                  className="input"
                  value={deviceForm.labRoom}
                  onChange={(event) => setDeviceForm({ ...deviceForm, labRoom: event.target.value })}
                  placeholder="Lab A, ground floor"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Assigned IP (optional)</label>
                <input
                  className="input font-mono"
                  value={deviceForm.assignedIp}
                  onChange={(event) => setDeviceForm({ ...deviceForm, assignedIp: event.target.value })}
                  placeholder="10.20.5.21"
                />
                <p className="text-slate-500 text-xs mt-1">Informational only. IP never establishes device identity.</p>
              </div>

              <button
                onClick={registerDevice}
                disabled={deviceSaving}
                className="btn-primary w-full text-sm py-2 flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <KeyRound size={14} /> {deviceSaving ? 'Registering...' : 'Register and issue credential'}
              </button>

              <p className="text-slate-500 text-xs">
                The credential is generated in this browser and sent once. SecureAssess stores only a hash; copy it into the
                Lab Agent configuration immediately.
              </p>
            </div>
          </div>
          </div>
        </div>

        {bulkResult && bulkResult.length > 0 && (
          <div id="bulk-enrollment-links" className="card border-brand-500/30 bg-brand-500/5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-2">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Link2 size={16} className="text-brand-700" />
                Enrollment links — {bulkResult.length} computer{bulkResult.length === 1 ? '' : 's'}
                {bulkResult[0].labRoom ? ` · ${bulkResult[0].labRoom}` : ''}
              </h2>
              <div className="flex gap-2">
                <button onClick={copyAllBulkLinks} className="btn-primary text-sm py-2 flex items-center gap-2">
                  <Copy size={14} /> Copy all (for printing)
                </button>
                <button
                  onClick={() => {
                    if (window.confirm('Dismiss these enrollment links? The codes cannot be shown again. Make sure you copied or printed them first.')) {
                      setBulkResult(null);
                    }
                  }}
                  className="btn-secondary text-sm py-2"
                >
                  Dismiss
                </button>
              </div>
            </div>
            <p className="text-amber-700/80 text-xs mb-4">
              Shown only once. Open each link only on its own PC — it enrolls that PC’s browser and
              then stops working. Codes expire {formatDateTime(bulkResult[0].expiresAt)}.
            </p>
            <div className="overflow-auto max-h-[32rem]">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-600 border-b border-slate-200">
                    <th className="py-2 pr-4 font-medium">Computer</th>
                    <th className="py-2 pr-4 font-medium">Lab</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 pr-4 font-medium">Enrollment link</th>
                    <th className="py-2 font-medium text-right">Copy</th>
                  </tr>
                </thead>
                <tbody>
                  {bulkResult.map((device) => {
                    const link = enrollmentLink(device.enrollPath);
                    return (
                      <tr key={device.id} className="border-b border-slate-200 last:border-0">
                        <td className="py-2.5 pr-4">
                          <p className="text-slate-900 font-medium">{device.name}</p>
                          <p className="text-slate-600 text-xs font-mono mt-0.5">{device.deviceId}</p>
                        </td>
                        <td className="py-2.5 pr-4 text-slate-700">{device.labRoom || '—'}</td>
                        <td className="py-2.5 pr-4 text-slate-700 capitalize">{device.status}</td>
                        <td className="py-2.5 pr-4">
                          <code className="text-xs font-mono text-brand-700 break-all">{link}</code>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <button
                            onClick={() => copyText(link, `Enrollment link for ${device.name} copied. Open it only on that PC.`)}
                            className="text-brand-700 hover:text-brand-700 text-xs inline-flex items-center gap-1"
                          >
                            <Copy size={12} /> Copy link
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <SebAdminPanel />

        <div className="card">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-slate-900 flex items-center gap-2">
              <Server size={16} className="text-brand-700" /> Server network diagnostics
            </h2>
            <span className="text-slate-500 text-xs">Read-only</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div className="bg-slate-50 rounded-xl p-4">
              <p className="text-slate-600 text-xs uppercase tracking-wide mb-2">Configured</p>
              <dl className="text-sm space-y-1">
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-600">Boundary</dt>
                  <dd className="text-slate-900 text-right">{diagnostics?.configured.environmentBoundary.join(', ') || '—'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-600">Effective CIDRs</dt>
                  <dd className="text-slate-900 text-right">{diagnostics?.configured.effectiveCIDRs.join(', ') || '—'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-600">Trusted proxies</dt>
                  <dd className="text-slate-900 text-right">{diagnostics?.configured.trustedProxies.join(', ') || 'None'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-600">Source</dt>
                  <dd className="text-slate-900 text-right">{diagnostics?.configured.policySource || '—'}</dd>
                </div>
              </dl>
            </div>

            <div className="bg-slate-50 rounded-xl p-4">
              <p className="text-slate-600 text-xs uppercase tracking-wide mb-2">Observed interfaces</p>
              <div className="max-h-40 overflow-y-auto text-sm">
                {(diagnostics?.observed ?? []).length === 0 ? (
                  <p className="text-slate-500">No interfaces reported.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {diagnostics!.observed.map((entry, index) => (
                      <li key={`${entry.name}-${entry.address}-${index}`} className="flex justify-between gap-3">
                        <span className="text-slate-600">{entry.name}</span>
                        <span className="text-slate-900 font-mono text-xs text-right">
                          {entry.address}
                          {entry.cidr ? ` (${entry.cidr})` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>

          <p className="text-slate-500 text-xs">{diagnostics?.note}</p>
        </div>
      </main>
    </div>
  );
}
