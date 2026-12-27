import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { X, BookOpen } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';
import { sectionKey, sectionLabel, type SectionSummary } from '../../lib/seating';
import LockModeFields, { type LockMode } from './LockModeFields';

interface Props {
  onClose: () => void;
  onCreated: () => void;
}

export default function CreateExamModal({ onClose, onCreated }: Props) {
  const [form, setForm] = useState({
    title: '',
    description: '',
    duration: 3600,
    violationThreshold: 3,
    pointDeductionPerViolation: 5,
    lockMode: 'browser' as LockMode,
    sebFallbackAllowed: false,
  });
  const [loading, setLoading] = useState(false);
  // Optional: add registry section(s) right away (timetable slot = this
  // lab sitting). Skipping is fine — the Candidates page has the picker.
  const [sections, setSections] = useState<SectionSummary[]>([]);
  const [sectionsError, setSectionsError] = useState<string | null>(null);
  const [selectedSections, setSelectedSections] = useState<Set<string>>(new Set());
  const [timetableSlot, setTimetableSlot] = useState('');

  const loadSections = useCallback(async () => {
    try {
      const res = await api.get('/exam/sections');
      setSections(Array.isArray(res.data.sections) ? res.data.sections : []);
      setSectionsError(null);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setSectionsError(message || 'Could not load registry sections.');
      }
    }
  }, []);

  useEffect(() => {
    loadSections();
  }, [loadSections]);

  const toggleSection = (entry: SectionSummary) => {
    const key = sectionKey(entry);
    setSelectedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await api.post('/exam', form);
      const examId = res.data?._id || res.data?.id || res.data?.exam?._id || res.data?.exam?.id;
      const chosen = sections.filter((entry) => selectedSections.has(sectionKey(entry)));
      if (chosen.length > 0 && examId) {
        try {
          const added = await api.post(`/exam/${examId}/candidates/from-sections`, {
            sections: chosen.map((entry) => ({ classYear: entry.classYear, section: entry.section })),
            ...(timetableSlot.trim() ? { timetableSlot: timetableSlot.trim() } : {}),
          });
          toast.success(
            `Exam created. ${added.data.assigned} student(s) added from ${chosen.length} section(s) — assign seats from Candidates.`,
            { duration: 8000 }
          );
        } catch (error) {
          // Exam exists; never make the teacher re-create it. Say exactly
          // what failed and where to retry.
          toast.error(
            `Exam created, but adding section students failed: ${getApiError(error).message} Open the exam’s Candidates page to add sections there.`,
            { duration: 9000 }
          );
        }
      } else if (chosen.length > 0) {
        toast.error(
          'Exam created, but its id was not returned, so section students were not added. Add them from the Candidates page.',
          { duration: 9000 }
        );
      } else {
        toast.success('Exam created!');
      }
      onCreated();
    } catch (error) {
      toast.error(getApiError(error).message || 'Failed to create exam');
    } finally {
      setLoading(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.9, opacity: 0 }}
        className="card w-full max-w-md max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-600/20 flex items-center justify-center">
              <BookOpen size={16} className="text-indigo-400" />
            </div>
            <h2 className="font-bold text-lg">Create New Exam</h2>
          </div>
          <button onClick={onClose} className="text-white/40 hover:text-white transition-colors">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-xs text-white/50 mb-1.5 block">Exam Title *</label>
            <input
              className="input"
              placeholder="e.g. Computer Networks Mid-Term"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              required
            />
          </div>

          <div>
            <label className="text-xs text-white/50 mb-1.5 block">Description</label>
            <textarea
              className="input resize-none h-20"
              placeholder="Optional description..."
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs text-white/50 mb-1.5 block">Duration (minutes)</label>
              <input
                type="number"
                className="input"
                value={form.duration / 60}
                onChange={(e) => setForm({ ...form, duration: Number(e.target.value) * 60 })}
                min={10} max={180}
              />
            </div>
            <div>
              <label className="text-xs text-white/50 mb-1.5 block">Violation Threshold</label>
              <input
                type="number"
                className="input"
                value={form.violationThreshold}
                onChange={(e) => setForm({ ...form, violationThreshold: Number(e.target.value) })}
                min={1} max={10}
              />
            </div>
          </div>

          <div>
            <label className="text-xs text-white/50 mb-1.5 block">Points deducted per violation</label>
            <input
              type="number"
              className="input"
              value={form.pointDeductionPerViolation}
              onChange={(e) => setForm({ ...form, pointDeductionPerViolation: Number(e.target.value) })}
              min={0} max={50}
            />
          </div>

          <LockModeFields
            lockMode={form.lockMode}
            sebFallbackAllowed={form.sebFallbackAllowed}
            onChange={(lockMode, sebFallbackAllowed) => setForm({ ...form, lockMode, sebFallbackAllowed })}
          />

          <div>
            <label className="text-xs text-white/50 mb-1.5 block">
              Students from registry (optional)
            </label>
            {sectionsError ? (
              <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
                <p className="text-red-300 text-xs">{sectionsError} You can still create the exam and add sections later.</p>
                <button type="button" onClick={loadSections} className="text-red-200 text-xs font-semibold mt-1">
                  Retry loading sections
                </button>
              </div>
            ) : sections.length === 0 ? (
              <p className="text-white/30 text-xs">
                No class/sections in the registry yet — create the exam now, add students later from Candidates.
              </p>
            ) : (
              <>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {sections.map((entry) => (
                    <label
                      key={sectionKey(entry)}
                      className="flex items-center gap-3 rounded-lg px-3 py-2 cursor-pointer hover:bg-white/5 border border-white/5"
                    >
                      <input
                        type="checkbox"
                        checked={selectedSections.has(sectionKey(entry))}
                        onChange={() => toggleSection(entry)}
                      />
                      <span className="flex-1 text-white text-sm">{sectionLabel(entry)}</span>
                      <span className="text-white/40 text-xs">{entry.count} students</span>
                    </label>
                  ))}
                </div>
                <input
                  className="input mt-2"
                  value={timetableSlot}
                  onChange={(e) => setTimetableSlot(e.target.value)}
                  placeholder="Timetable slot (optional) — e.g. Mon 10:00 Lab A"
                  aria-label="Timetable slot"
                />
              </>
            )}
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="btn-secondary flex-1">Cancel</button>
            <button type="submit" className="btn-primary flex-1" disabled={loading}>
              {loading ? 'Creating...' : 'Create Exam'}
            </button>
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
}
