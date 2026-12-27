import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Camera,
  Pencil,
  Plus,
  RefreshCw,
  Save,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';

type CctvType = 'camera' | 'nvr' | 'dvr';
type ObservedStatus = 'unknown' | 'reachable' | 'unreachable';

interface CctvObservation {
  status: ObservedStatus;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  latencyMs: number | null;
  errorCode: string | null;
  source: 'tcp' | 'mock' | null;
  mock: boolean;
  note: string;
}

interface CctvDevice {
  id: string;
  name: string;
  type: CctvType;
  vendor: string;
  model: string;
  managementHost: string;
  managementPort: number;
  labRoom: string;
  cameraLocation: string;
  protocol: string;
  capabilities: string;
  monitoringEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  observation: CctvObservation;
}

const EMPTY_FORM = {
  name: '',
  type: 'camera' as CctvType,
  vendor: '',
  model: '',
  managementHost: '',
  managementPort: '554',
  labRoom: '',
  cameraLocation: '',
  protocol: '',
  capabilities: '',
  monitoringEnabled: true,
};

export default function CctvPage() {
  const navigate = useNavigate();

  const [devices, setDevices] = useState<CctvDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pollingAll, setPollingAll] = useState(false);

  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/infrastructure/cctv');
      setDevices(res.data.devices);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load CCTV inventory.');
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
    if (!form.name.trim() || !form.managementHost.trim()) {
      toast.error('Device name and management address are required.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...form,
        managementPort: Number(form.managementPort) || 554,
      };
      if (editingId) {
        await api.patch(`/infrastructure/cctv/${editingId}`, payload);
        toast.success('Device updated.');
      } else {
        await api.post('/infrastructure/cctv', payload);
        toast.success('Device registered.');
      }
      resetForm();
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setSaving(false);
    }
  };

  const pollOne = async (item: CctvDevice) => {
    setBusyId(item.id);
    try {
      const res = await api.post(`/infrastructure/cctv/${item.id}/poll`);
      const observation = res.data.device.observation as CctvObservation;
      toast.success(
        observation.status === 'reachable'
          ? `${item.name} is reachable (${observation.latencyMs ?? '—'} ms).`
          : `${item.name} is unreachable${observation.errorCode ? ` (${observation.errorCode})` : ''}.`
      );
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyId(null);
    }
  };

  const pollAll = async () => {
    setPollingAll(true);
    try {
      const res = await api.post('/infrastructure/cctv/poll');
      const summary = res.data.summary as { checked: number; reachable: number; unreachable: number };
      toast.success(`Checked ${summary.checked}: ${summary.reachable} reachable, ${summary.unreachable} unreachable.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setPollingAll(false);
    }
  };

  const toggleMonitoring = async (item: CctvDevice) => {
    setBusyId(item.id);
    try {
      await api.patch(`/infrastructure/cctv/${item.id}`, { monitoringEnabled: !item.monitoringEnabled });
      toast.success(item.monitoringEnabled ? 'Monitoring disabled.' : 'Monitoring enabled.');
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusyId(null);
    }
  };

  const startEdit = (item: CctvDevice) => {
    setEditingId(item.id);
    setForm({
      name: item.name,
      type: item.type,
      vendor: item.vendor,
      model: item.model,
      managementHost: item.managementHost,
      managementPort: String(item.managementPort),
      labRoom: item.labRoom,
      cameraLocation: item.cameraLocation,
      protocol: item.protocol,
      capabilities: item.capabilities,
      monitoringEnabled: item.monitoringEnabled,
    });
  };

  const mockResults = devices.some((item) => item.observation.mock);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="app-header px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Camera className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">CCTV and NVR foundation</h1>
          <span className="text-slate-500 text-sm">/ Inventory and connectivity</span>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={pollAll}
            disabled={pollingAll || devices.length === 0}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <Activity size={15} className={pollingAll ? 'animate-pulse' : ''} /> Check all
          </button>
          <button onClick={() => load()} className="btn-secondary flex items-center gap-2 text-sm py-2" disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          <button
            onClick={() => navigate('/admin/infrastructure')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <ArrowLeft size={15} /> Infrastructure
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <div className="card border-amber-500/30 bg-amber-500/5">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-amber-800">Connectivity foundation — not live video, recording or detection</p>
              <p className="text-slate-600 text-sm mt-1">
                SecureAssess records CCTV/NVR inventory and performs read-only TCP connectivity probes to the configured
                management address and port. It does not open or fetch RTSP/ONVIF streams, capture snapshots, record
                video, retain footage, or perform facial recognition or movement detection. A reachable status only means
                the management port accepted a connection; it does <strong>not</strong> establish video quality, stream
                availability, or successful recording.
              </p>
              {mockResults && (
                <p className="text-amber-700 text-sm mt-2 font-semibold">
                  MOCK RESULTS present: at least one observation came from the test adapter, not real hardware.
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <div className="xl:col-span-2 card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Camera size={16} className="text-brand-700" /> Cameras and recorders
              </h2>
              <span className="text-slate-500 text-sm">{devices.length} registered</span>
            </div>

            {devices.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">No cameras or NVR/DVR devices registered.</p>
            ) : (
              <div className="table-wrap">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-slate-600 border-b border-slate-200">
                      <th className="py-2 pr-4 font-medium">Device</th>
                      <th className="py-2 pr-4 font-medium">Location</th>
                      <th className="py-2 pr-4 font-medium">Observed</th>
                      <th className="py-2 pr-4 font-medium">Last check</th>
                      <th className="py-2 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {devices.map((item) => (
                      <tr key={item.id} className="border-b border-slate-200 last:border-0">
                        <td className="py-3 pr-4">
                          <p className="text-slate-900 font-medium">{item.name}</p>
                          <p className="text-slate-500 text-xs mt-0.5 uppercase">
                            {item.type}
                            {item.vendor ? ` · ${item.vendor}` : ''}
                            {item.model ? ` ${item.model}` : ''}
                          </p>
                          <p className="text-slate-500 text-xs font-mono mt-0.5">
                            {item.managementHost}:{item.managementPort}
                          </p>
                          {(item.protocol || item.capabilities) && (
                            <p className="text-slate-500 text-xs mt-0.5">
                              {[item.protocol, item.capabilities].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </td>
                        <td className="py-3 pr-4">
                          <p className="text-slate-700 text-xs">{item.labRoom || 'No room recorded'}</p>
                          <p className="text-slate-500 text-xs mt-0.5">{item.cameraLocation || 'No camera location recorded'}</p>
                        </td>
                        <td className="py-3 pr-4">
                          {!item.monitoringEnabled ? (
                            <span className="text-slate-600 text-xs">Monitoring disabled</span>
                          ) : item.observation.status === 'reachable' ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-700 text-xs bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2.5 py-1">
                              Reachable{item.observation.latencyMs !== null ? ` · ${item.observation.latencyMs} ms` : ''}
                            </span>
                          ) : item.observation.status === 'unreachable' ? (
                            <span className="inline-flex items-center gap-1.5 text-red-700 text-xs bg-red-500/10 border border-red-500/30 rounded-full px-2.5 py-1">
                              Unreachable{item.observation.errorCode ? ` · ${item.observation.errorCode}` : ''}
                            </span>
                          ) : (
                            <span className="text-slate-600 text-xs">Not checked</span>
                          )}
                          {item.observation.mock && <p className="text-amber-700/80 text-[11px] mt-1">MOCK RESULT</p>}
                        </td>
                        <td className="py-3 pr-4 text-slate-600 text-xs">
                          <p>{item.observation.lastCheckedAt || 'Never'}</p>
                          <p className="text-slate-500 mt-0.5">Last success: {item.observation.lastSuccessAt || 'Never'}</p>
                        </td>
                        <td className="py-3 text-right whitespace-nowrap">
                          <button
                            onClick={() => pollOne(item)}
                            disabled={busyId === item.id || !item.monitoringEnabled}
                            className="text-brand-700 hover:text-brand-700 text-xs disabled:opacity-30 disabled:cursor-not-allowed mr-3"
                          >
                            {busyId === item.id ? 'Checking...' : 'Check now'}
                          </button>
                          <button onClick={() => startEdit(item)} className="text-slate-700 hover:text-slate-900 text-xs mr-3">
                            Edit
                          </button>
                          <button
                            onClick={() => toggleMonitoring(item)}
                            disabled={busyId === item.id}
                            className="text-amber-700 hover:text-amber-800 text-xs disabled:opacity-30"
                          >
                            {item.monitoringEnabled ? 'Disable' : 'Enable'}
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
              {editingId ? <Pencil size={16} className="text-brand-700" /> : <Plus size={16} className="text-brand-700" />}
              {editingId ? 'Edit device' : 'Register device'}
            </h2>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-600 mb-1 block">Name</label>
                <input
                  className="input"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  placeholder="Lab A front camera"
                />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Type</label>
                <select
                  className="input"
                  value={form.type}
                  onChange={(event) => setForm({ ...form, type: event.target.value as CctvType })}
                >
                  <option value="camera">Camera</option>
                  <option value="nvr">NVR</option>
                  <option value="dvr">DVR</option>
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="text-xs text-slate-600 mb-1 block">Management address</label>
                  <input
                    className="input font-mono"
                    value={form.managementHost}
                    onChange={(event) => setForm({ ...form, managementHost: event.target.value })}
                    placeholder="10.20.10.15"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">Port</label>
                  <input
                    className="input font-mono"
                    value={form.managementPort}
                    onChange={(event) => setForm({ ...form, managementPort: event.target.value })}
                    placeholder="554"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">Vendor (optional)</label>
                  <input className="input" value={form.vendor} onChange={(event) => setForm({ ...form, vendor: event.target.value })} placeholder="Vendor" />
                </div>
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">Model (optional)</label>
                  <input className="input" value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} placeholder="Model" />
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Lab or room</label>
                <input className="input" value={form.labRoom} onChange={(event) => setForm({ ...form, labRoom: event.target.value })} placeholder="Lab A" />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Camera location</label>
                <input className="input" value={form.cameraLocation} onChange={(event) => setForm({ ...form, cameraLocation: event.target.value })} placeholder="Front-left corner, facing rows" />
              </div>

              <div>
                <label className="text-xs text-slate-600 mb-1 block">Protocol / capability labels (optional)</label>
                <input
                  className="input"
                  value={form.protocol}
                  onChange={(event) => setForm({ ...form, protocol: event.target.value })}
                  placeholder="e.g. onvif, rtsp, tcp"
                />
                <input
                  className="input mt-2"
                  value={form.capabilities}
                  onChange={(event) => setForm({ ...form, capabilities: event.target.value })}
                  placeholder="e.g. ptz, night-vision (labels only, no URLs/credentials)"
                />
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={form.monitoringEnabled}
                  onChange={(event) => setForm({ ...form, monitoringEnabled: event.target.checked })}
                />
                Enable read-only connectivity checks
              </label>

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
                  <Save size={14} /> {saving ? 'Saving...' : editingId ? 'Save changes' : 'Register device'}
                </button>
              </div>

              <p className="text-slate-500 text-xs">
                No credentials or stream URLs are stored. Protocol/capability fields accept labels only. Connectivity checks
                never stream, record or fetch video.
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
