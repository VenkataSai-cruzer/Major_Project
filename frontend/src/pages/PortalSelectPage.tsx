import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Shield, UserCog, GraduationCap, ArrowRight } from 'lucide-react';

export default function PortalSelectPage() {
  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-navy-950">
      <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-64 h-64 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-3xl relative z-10">
        <motion.div initial={{ opacity: 0, y: -16 }} animate={{ opacity: 1, y: 0 }} className="text-center mb-10">
          <h1 className="text-4xl font-bold text-gradient">Proctify</h1>
          <p className="text-white/50 mt-2 text-sm">Select your portal to continue</p>
        </motion.div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Link to="/admin/login" className="card hover:border-amber-500/40 hover:bg-navy-800/60 transition-all duration-300 group">
            <div className="w-12 h-12 rounded-xl bg-amber-500/15 flex items-center justify-center mb-4 group-hover:bg-amber-500/25">
              <Shield className="w-6 h-6 text-amber-400" />
            </div>
            <h2 className="text-lg font-semibold text-white">Admin Portal</h2>
            <p className="text-white/40 text-sm mt-1">Infrastructure, users, configuration and audit.</p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm text-amber-300/80">
              Administrator sign in <ArrowRight size={14} />
            </span>
          </Link>

          <Link to="/staff/login" className="card hover:border-indigo-500/40 hover:bg-navy-800/60 transition-all duration-300 group">
            <div className="w-12 h-12 rounded-xl bg-indigo-500/15 flex items-center justify-center mb-4 group-hover:bg-indigo-500/25">
              <UserCog className="w-6 h-6 text-indigo-400" />
            </div>
            <h2 className="text-lg font-semibold text-white">Staff Portal</h2>
            <p className="text-white/40 text-sm mt-1">Exam creation, candidates, supervision and reports.</p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm text-indigo-300/80">
              Staff sign in <ArrowRight size={14} />
            </span>
          </Link>

          <Link to="/student/login" className="card hover:border-purple-500/40 hover:bg-navy-800/60 transition-all duration-300 group">
            <div className="w-12 h-12 rounded-xl bg-purple-500/15 flex items-center justify-center mb-4 group-hover:bg-purple-500/25">
              <GraduationCap className="w-6 h-6 text-purple-400" />
            </div>
            <h2 className="text-lg font-semibold text-white">Student Portal</h2>
            <p className="text-white/40 text-sm mt-1">Assigned examinations, instructions and submission.</p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm text-purple-300/80">
              Student sign in <ArrowRight size={14} />
            </span>
          </Link>
        </div>

        <p className="text-center text-white/25 text-xs mt-8">
          Each portal has a dedicated sign-in. Accounts cannot authenticate through the wrong portal.
        </p>
      </div>
    </div>
  );
}
