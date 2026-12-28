import { useCallback, useEffect, useState } from 'react';
import { Award, RefreshCw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';

type CertificateTemplate = 'classic' | 'modern' | 'royal' | 'emerald';

interface Settings {
  template: CertificateTemplate;
  institutionName: string;
  institutionTagline: string;
  principalName: string;
  teacherLabel: string;
  principalLabel: string;
}

const TEMPLATES: Array<{
  id: CertificateTemplate; label: string; description: string; swatch: string;
}> = [
  { id: 'classic', label: 'A. Classic Navy / Gold', description: 'Cream, traditional double frame', swatch: 'linear-gradient(135deg,#122152 55%,#b8871f 55%)' },
  { id: 'modern', label: 'B. Modern Minimal', description: 'White, teal/blue, geometric', swatch: 'linear-gradient(135deg,#ffffff 45%,#0a7d8c 45%)' },
  { id: 'royal', label: 'C. Royal Maroon / Gold', description: 'Ivory, ornate traditional frame', swatch: 'linear-gradient(135deg,#610d1a 55%,#b8871f 55%)' },
  { id: 'emerald', label: 'D. Emerald Academic', description: 'Pale mint, deep green and gold', swatch: 'linear-gradient(135deg,#074d33 55%,#a88529 55%)' },
];

const FIELDS: Array<{ key: Exclude<keyof Settings, 'template'>; label: string; placeholder: string }> = [
  { key: 'institutionName', label: 'Institution name (printed on top)', placeholder: 'Your College Name' },
  { key: 'institutionTagline', label: 'Tagline (optional)', placeholder: 'Excellence in Education' },
  { key: 'principalName', label: 'Principal name (signature line)', placeholder: 'Dr. ...' },
  { key: 'teacherLabel', label: 'Left signature label', placeholder: 'Class Teacher' },
  { key: 'principalLabel', label: 'Right signature label', placeholder: 'Principal' },
];

export default function CertificateSettingsPanel() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/admin/certificate-settings');
      setSettings({ template: 'classic', ...res.data.settings });
    } catch (err) {
      const { message } = getApiError(err);
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!settings || saving) return;
    if (!settings.institutionName.trim()) {
      toast.error('Institution name cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.patch('/admin/certificate-settings', settings);
      setSettings({ template: 'classic', ...res.data.settings });
      toast.success('Certificate settings saved. New certificates will use this design and these details.');
    } catch (err) {
      toast.error(getApiError(err).message, { duration: 7000 });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !settings) {
    return <p className="text-slate-500 text-sm py-16 text-center">Loading certificate settings...</p>;
  }
  if (!settings) {
    return (
      <div className="card text-center py-10">
        <p className="text-red-700 text-sm">Could not load certificate settings{error ? `: ${error}` : ''}</p>
        <button onClick={load} className="btn-secondary mt-4 inline-flex items-center gap-2 text-sm py-2">
          <RefreshCw size={15} /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="card max-w-2xl">
      <h2 className="font-semibold text-slate-900 flex items-center gap-2">
        <Award size={17} className="text-amber-700" /> Certificate settings
      </h2>
      <p className="text-slate-600 text-xs mt-1 mb-5">
        These details are printed on every certificate and result PDF. Set your college name once;
        all future downloads use it automatically.
      </p>
      <div className="mb-5">
        <p className="text-xs text-slate-600 mb-2">Certificate design (used for single download and ZIP)</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Certificate design">
          {TEMPLATES.map((tpl) => {
            const selected = (settings.template || 'classic') === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setSettings({ ...settings, template: tpl.id })}
                className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                  selected
                    ? 'border-amber-400 bg-amber-400/10'
                    : 'border-slate-200 bg-slate-50 hover:border-slate-300'
                }`}
              >
                <span
                  aria-hidden
                  className="h-9 w-12 shrink-0 rounded border border-slate-200"
                  style={{ background: tpl.swatch }}
                />
                <span>
                  <span className="block text-sm text-slate-900">{tpl.label}</span>
                  <span className="block text-[11px] text-slate-600">{tpl.description}</span>
                </span>
                {selected && <span className="ml-auto text-[11px] font-medium text-amber-700">Selected</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="space-y-4">
        {FIELDS.map((field) => (
          <label key={field.key} className="block text-xs text-slate-600">
            {field.label}
            <input
              value={settings[field.key]}
              placeholder={field.placeholder}
              onChange={(e) => setSettings({ ...settings, [field.key]: e.target.value })}
              className="mt-1 w-full rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900"
            />
          </label>
        ))}
      </div>
      <button
        onClick={save}
        disabled={saving}
        className="btn-primary mt-6 flex items-center gap-2 text-sm py-2 disabled:opacity-40"
      >
        <Save size={15} /> {saving ? 'Saving...' : 'Save certificate settings'}
      </button>
    </div>
  );
}
