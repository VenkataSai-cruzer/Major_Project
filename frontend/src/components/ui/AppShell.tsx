import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Award, BookOpenCheck, ClipboardList, History, Home, LogOut, Monitor,
  Settings, ShieldCheck, Users, DatabaseBackup, GraduationCap,
} from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import ConnectionBanner from './ConnectionBanner';

export interface ShellNavItem { to: string; label: string; icon: typeof Home; end?: boolean }

export const TEACHER_NAV: ShellNavItem[] = [
  { to: '/teacher', label: 'Home', icon: Home, end: true },
  { to: '/teacher/exams', label: 'Exams', icon: ClipboardList },
  { to: '/teacher/questions', label: 'Question Bank', icon: BookOpenCheck },
  { to: '/teacher/students', label: 'Students', icon: GraduationCap },
  { to: '/teacher/settings', label: 'Settings', icon: Settings },
];

export const ADMIN_NAV: ShellNavItem[] = [
  { to: '/admin', label: 'Home', icon: Home, end: true },
  { to: '/admin/people', label: 'People', icon: Users },
  { to: '/admin/students', label: 'Students', icon: GraduationCap },
  { to: '/admin/lab', label: 'Lab Computers', icon: Monitor },
  { to: '/admin/backup', label: 'Backup', icon: DatabaseBackup },
  { to: '/admin/certificates', label: 'Certificates', icon: Award },
  { to: '/admin/activity', label: 'Activity', icon: History },
  { to: '/admin/settings', label: 'Settings', icon: Settings },
];

/**
 * One application frame for teacher and admin: same sidebar, same order,
 * one focused page at a time. Students never see this shell.
 */
export default function AppShell({ role, children }: { role: 'teacher' | 'admin'; children: ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const nav = role === 'teacher' ? TEACHER_NAV : ADMIN_NAV;
  const loginPath = role === 'teacher' ? '/teacher/login' : '/admin/login';
  // Exam step pages belong under Exams in the sidebar.
  const activePath = role === 'teacher' && location.pathname.startsWith('/teacher/exam/')
    ? '/teacher/exams' : location.pathname;
  const adminLab = role === 'admin' && location.pathname.startsWith('/admin/lab');

  return (
    <div className="app-shell min-h-dvh bg-slate-100 text-slate-900">
      <ConnectionBanner />
      <aside className="app-sidebar" aria-label={`${role} navigation`}>
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="flex h-9 w-9 items-center justify-center rounded-md bg-brand-700 text-white">
            <ShieldCheck size={20} />
          </span>
          <span>
            <span className="block text-[15px] font-bold leading-tight">SecureAssess</span>
            <span className="block text-xs capitalize text-slate-500">{role}</span>
          </span>
        </div>
        <nav className="app-nav">
          {nav.map((item) => {
            const active = item.end ? activePath === item.to
              : activePath === item.to || activePath.startsWith(`${item.to}/`)
                || (adminLab && item.to === '/admin/lab');
            return (
              <NavLink key={item.to} to={item.to} end={item.end}
                className={`app-nav-link ${active ? 'app-nav-link-active' : ''}`}
                aria-current={active ? 'page' : undefined}>
                <item.icon size={17} aria-hidden /> {item.label}
              </NavLink>
            );
          })}
        </nav>
        <div className="mt-auto border-t border-slate-200 px-5 py-4">
          {user?.name && <p className="mb-2 truncate text-sm font-medium">{user.name}</p>}
          <button type="button" className="app-nav-link w-full"
            onClick={async () => { await logout(); window.location.assign(loginPath); }}>
            <LogOut size={17} aria-hidden /> Logout
          </button>
        </div>
      </aside>
      <div className="app-content">{children}</div>
    </div>
  );
}

export function TeacherShell({ children }: { children: ReactNode }) {
  return <AppShell role="teacher">{children}</AppShell>;
}
export function AdminShell({ children }: { children: ReactNode }) {
  return <AppShell role="admin">{children}</AppShell>;
}

/** Consistent page heading: breadcrumb, title, one primary action. */
export function PageHeader({ eyebrow, title, description, action }: {
  eyebrow?: string; title: string; description?: string; action?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        {eyebrow && <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{eyebrow}</p>}
        <h1 className="text-2xl font-bold">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-slate-600">{description}</p>}
      </div>
      {action}
    </div>
  );
}
