import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Shield, UserCog, GraduationCap, ArrowRight, ShieldCheck } from 'lucide-react';

const portals = [
  {
    to: '/admin/login',
    label: 'Admin portal',
    description: 'Infrastructure, accounts, laboratory devices and the audit trail.',
    icon: Shield,
    tone: 'text-amber-300',
    surface: 'bg-amber-400/10 border-amber-300/20',
    glow: 'group-hover:border-amber-300/35',
    action: 'Administrator sign in',
  },
  {
    to: '/staff/login',
    label: 'Staff portal',
    description: 'Exam authoring, candidate eligibility, live supervision and results.',
    icon: UserCog,
    tone: 'text-indigo-300',
    surface: 'bg-indigo-400/10 border-indigo-300/20',
    glow: 'group-hover:border-indigo-300/35',
    action: 'Teacher sign in',
  },
  {
    to: '/student/login',
    label: 'Student portal',
    description: 'Assigned examinations, instructions and submission.',
    icon: GraduationCap,
    tone: 'text-violet-300',
    surface: 'bg-violet-400/10 border-violet-300/20',
    glow: 'group-hover:border-violet-300/35',
    action: 'Student sign in',
  },
];

export default function PortalSelectPage() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden p-6">
      <div className="pointer-events-none absolute -left-24 top-[-10%] h-[28rem] w-[28rem] rounded-full bg-indigo-500/10 blur-[120px]" />
      <div className="pointer-events-none absolute -right-24 bottom-[-15%] h-[26rem] w-[26rem] rounded-full bg-violet-500/10 blur-[120px]" />

      <div className="relative z-10 w-full max-w-5xl">
        <motion.header
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
          className="mb-12 text-center"
        >
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] font-medium uppercase tracking-[0.16em] text-slate-300">
            <ShieldCheck size={13} className="text-indigo-300" />
            Laboratory examination platform
          </div>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            PROCTIFY
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-slate-400">
            Server-authoritative examinations for supervised computer laboratories. Choose the
            portal that matches your role.
          </p>
        </motion.header>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {portals.map((portal, index) => {
            const Icon = portal.icon;
            return (
              <motion.div
                key={portal.to}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.08 * index, ease: [0.22, 1, 0.36, 1] }}
              >
                <Link
                  to={portal.to}
                  className={`card card-interactive group flex h-full flex-col ${portal.glow}`}
                >
                  <div
                    className={`mb-5 flex h-11 w-11 items-center justify-center rounded-xl border ${portal.surface} transition-transform duration-300 ease-smooth group-hover:scale-105`}
                  >
                    <Icon size={20} className={portal.tone} />
                  </div>
                  <h2 className="text-base font-semibold text-white">{portal.label}</h2>
                  <p className="mt-1.5 flex-1 text-sm leading-relaxed text-slate-400">
                    {portal.description}
                  </p>
                  <span className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-slate-300 transition-colors group-hover:text-white">
                    {portal.action}
                    <ArrowRight
                      size={14}
                      className="transition-transform duration-300 ease-smooth group-hover:translate-x-1"
                    />
                  </span>
                </Link>
              </motion.div>
            );
          })}
        </div>

        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.4, duration: 0.5 }}
          className="mt-10 text-center text-xs leading-relaxed text-slate-500"
        >
          Each portal has a dedicated sign-in. Accounts cannot authenticate through the wrong portal.
        </motion.p>
      </div>
    </div>
  );
}
