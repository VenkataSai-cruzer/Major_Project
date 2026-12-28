import type { ReactNode } from 'react';

/**
 * Institutional sign-in frame shared by student, teacher and admin entry
 * screens: navy top bar, plain white card, no marketing copy and no mention
 * of any other sign-in. Each address opens only its own screen.
 */
export default function AuthShell({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-slate-100">
      <header className="bg-brand-900 text-white">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-lg font-semibold leading-tight tracking-tight">SecureAssess</p>
            <p className="text-xs text-brand-200">Examination System</p>
          </div>
          <p className="hidden text-sm text-brand-100 sm:block">{title}</p>
        </div>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 py-10 sm:items-center sm:py-14">
        <section className="w-full max-w-[420px] rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-7 py-5">
            <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
          </div>
          <div className="px-7 py-6">{children}</div>
          {footer ? (
            <div className="border-t border-slate-200 px-7 py-4 text-sm text-slate-600">{footer}</div>
          ) : null}
        </section>
      </main>

      <footer className="px-6 py-4 text-center text-xs text-slate-500">
        SecureAssess Examination System
      </footer>
    </div>
  );
}
