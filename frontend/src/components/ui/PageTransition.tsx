import { useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Subtle route transition for all three apps: fast fade/rise on navigation,
 * scroll reset to top. Animation is CSS-only (180ms) and disabled by the
 * global prefers-reduced-motion rule, so it never delays an exam action.
 */
export default function PageTransition({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname]);

  return (
    <div key={pathname} className="page-enter">
      {children}
    </div>
  );
}
