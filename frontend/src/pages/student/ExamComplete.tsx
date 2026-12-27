import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import ReactConfetti from 'react-confetti';
import { Trophy, Download, Home, ShieldCheck, AlertTriangle, TrendingUp } from 'lucide-react';
import api, { getApiError, getBlobApiError } from '../../lib/api';
import DifficultyBadge from '../../components/ui/DifficultyBadge';

interface SessionData {
  score: number | null; // null until teacher publishes results
  currentLevel: 'easy' | 'medium' | 'hard';
  violationCount: number;
  answeredQuestions: Array<{ isCorrect: boolean; difficulty: string; pointsEarned: number }>;
  status: string;
  startTime: string;
  endTime: string;
  maxMarks?: number;
  examId: { title: string; violationThreshold: number; resultsPublished?: number | boolean };
}

export default function ExamComplete() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const [session, setSession] = useState<SessionData | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadingResult, setDownloadingResult] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!sessionId) return;
    setLoadError(null);
    api.get(`/exam/session/${sessionId}`).then((res) => {
      setSession(res.data);
      const isClean =
        res.data.violationCount < (res.data.examId?.violationThreshold || 3) &&
        (res.data.examId?.resultsPublished === true || Number(res.data.examId?.resultsPublished) === 1);
      if (isClean) {
        setTimeout(() => setShowConfetti(true), 500);
        setTimeout(() => setShowConfetti(false), 8000);
      }
    }).catch((error) => {
      // Was an unhandled rejection leaving an endless spinner.
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setLoadError(message);
        toast.error(message);
      }
    });
  }, [sessionId]);

  useEffect(() => { load(); }, [load]);

  const handleDownloadCertificate = async () => {
    if (!sessionId) return;
    setDownloading(true);
    try {
      const res = await api.get(`/certificate/${sessionId}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `certificate-${sessionId}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Certificate downloaded');
    } catch (err: unknown) {
      // Server JSON error arrives as a Blob; parse it for the real reason.
      const { status, message } = await getBlobApiError(err);
      toast.error(
        status === 403 && !message.includes('violation')
          ? `Certificate not issued: ${message}`
          : message || 'Certificate download failed. Please try again.',
        { duration: 7000 }
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadResult = async () => {
    const examId = (session as any)?.examId?.id || (session as any)?.examId?._id;
    if (!examId) { toast.error('Exam details are missing. Please refresh and try again.'); return; }
    setDownloadingResult(true);
    try {
      const res = await api.get(`/exam/${examId}/my-result/pdf`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my-result.pdf';
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Result PDF downloaded');
    } catch (err: unknown) {
      const { message } = await getBlobApiError(err);
      toast.error(message || 'Result download failed. Please try again.', { duration: 7000 });
    } finally {
      setDownloadingResult(false);
    }
  };

  if (!session) {
    return (
      <div className="exam-shell flex items-center justify-center p-6">
        {loadError ? (
          <div className="exam-card max-w-md w-full px-8 py-8 text-center" role="alert">
            <AlertTriangle className="mx-auto mb-3 text-red-600" size={28} />
            <p className="text-sm font-medium text-slate-800">
              Could not load your result: {loadError}
            </p>
            <button onClick={load} className="exam-btn mt-5 w-full text-sm">Retry</button>
            <button
              onClick={() => navigate('/student')}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Home size={16} /> Return to Portal
            </button>
          </div>
        ) : (
          <div className="w-12 h-12 border-4 border-indigo-900 border-t-indigo-500 rounded-full animate-spin" />
        )}
      </div>
    );
  }

  const totalQ = session.answeredQuestions.length;
  const correctQ = session.answeredQuestions.filter((q) => q.isCorrect).length;
  const accuracy = totalQ > 0 ? Math.round((correctQ / totalQ) * 100) : 0;
  const maxPossible = session.maxMarks ?? session.answeredQuestions.reduce((s, q) => s + (q.difficulty === 'easy' ? 10 : q.difficulty === 'medium' ? 20 : 30), 0);
  const isEligible = session.violationCount < (session.examId?.violationThreshold || 3);
  const timeTaken = session.startTime && session.endTime
    ? Math.round((new Date(session.endTime).getTime() - new Date(session.startTime).getTime()) / 60000)
    : 0;
  const resultsPublished =
    session.examId?.resultsPublished === true || Number(session.examId?.resultsPublished) === 1;

  return (
    <div className="exam-shell flex items-center justify-center p-6">
      {showConfetti && <ReactConfetti recycle={false} numberOfPieces={400} gravity={0.2} />}

      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        className="w-full max-w-lg"
      >
        {/* Header */}
        <div className="text-center mb-8">
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: 'spring', stiffness: 200, delay: 0.2 }}
            className={`w-24 h-24 rounded-full flex items-center justify-center mx-auto mb-4 ${
              isEligible ? 'bg-brand-50 border-2 border-brand-200' : 'bg-red-50 border-2 border-red-200'
            }`}
          >
            {isEligible ? (
              <Trophy className="w-12 h-12 text-brand-700" />
            ) : (
              <AlertTriangle className="w-12 h-12 text-red-600" />
            )}
          </motion.div>

          <h1 className="text-3xl font-bold text-slate-900">
            {isEligible ? 'Exam Complete!' : 'Under Review'}
          </h1>
          <p className="text-slate-500 mt-2 text-sm">
            {session.examId?.title}
          </p>
        </div>

        {/* Stats */}
        <div className="exam-card mb-6">
          {resultsPublished ? (
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div className="bg-slate-50 rounded-xl p-4 text-center">
                <p className="text-4xl font-bold text-brand-700">{session.score}</p>
                <p className="text-slate-500 text-xs mt-1">Total Score</p>
                <p className="text-slate-400 text-xs">of {maxPossible} possible</p>
              </div>
              <div className="bg-slate-50 rounded-xl p-4 text-center">
                <p className="text-4xl font-bold text-brand-700">{accuracy}%</p>
                <p className="text-slate-500 text-xs mt-1">Accuracy</p>
                <p className="text-slate-400 text-xs">{correctQ}/{totalQ} correct</p>
              </div>
            </div>
          ) : (
            <div className="bg-slate-50 rounded-xl p-4 mb-4">
              <p className="font-semibold text-slate-900">Results are not published yet</p>
              <p className="text-slate-500 text-xs mt-1">
                Your submission is recorded. Your score, answer breakdown and certificate become available once your
                teacher publishes the results for this examination.
              </p>
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div className="bg-slate-50 rounded-xl p-3 text-center">
              <DifficultyBadge level={session.currentLevel} />
              <p className="text-slate-500 text-xs mt-2">Level Reached</p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 text-center">
              <p className={`text-xl font-bold ${session.violationCount === 0 ? 'text-green-700' : session.violationCount <= 2 ? 'text-amber-400' : 'text-red-600'}`}>
                {session.violationCount}
              </p>
              <p className="text-slate-500 text-xs mt-1">Violations</p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 text-center">
              <p className="text-xl font-bold text-slate-900">{timeTaken}m</p>
              <p className="text-slate-500 text-xs mt-1">Time Taken</p>
            </div>
          </div>
        </div>

        {/* Certificate Section — gated by result publication as well as eligibility */}
        {resultsPublished ? (isEligible ? (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5 }}
            className="exam-card mb-4 border-brand-200 bg-brand-50"
          >
            <div className="flex items-center gap-3 mb-3">
              <ShieldCheck className="text-brand-700" size={20} />
              <div>
                <p className="font-semibold text-slate-900">Certificate Available</p>
                <p className="text-slate-500 text-xs">You completed the exam within integrity limits</p>
              </div>
            </div>
            <button
              onClick={handleDownloadCertificate}
              disabled={downloading}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Download size={16} />
              {downloading ? 'Generating...' : 'Download Certificate'}
            </button>
          </motion.div>
        ) : (
          <div className="exam-card mb-4 border-red-200 bg-red-500/5">
            <div className="flex items-center gap-3">
              <AlertTriangle className="text-red-600 flex-shrink-0" size={20} />
              <div>
                <p className="font-semibold text-red-300">Certificate Not Issued</p>
                <p className="text-slate-500 text-xs">Violation threshold exceeded. Your exam is under review.</p>
              </div>
            </div>
          </div>
        )) : null}

        {resultsPublished && (
          <button
            onClick={handleDownloadResult}
            disabled={downloadingResult}
            className="btn-primary w-full flex items-center justify-center gap-2 mb-4 disabled:opacity-50"
          >
            <Download size={16} />
            {downloadingResult ? 'Preparing...' : 'Download Result PDF'}
          </button>
        )}

        <button onClick={() => navigate('/student')} className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50">
          <Home size={16} /> Return to Portal
        </button>
      </motion.div>
    </div>
  );
}
