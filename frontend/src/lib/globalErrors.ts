import toast from 'react-hot-toast';

let installed = false;
let lastToastAt = 0;

/**
 * Nothing may fail silently: an unhandled promise rejection or unexpected
 * script error anywhere in the app surfaces as a toast instead of a button
 * that appears to do nothing. Deduped so one incident cannot spam toasts.
 * Render crashes are handled separately by ErrorBoundary.
 */
export function installGlobalErrorToast(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const notify = () => {
    const now = Date.now();
    if (now - lastToastAt < 5000) return;
    lastToastAt = now;
    toast.error('Something went wrong. Please try again. If it keeps happening, reload the page.', {
      duration: 6000,
    });
  };

  window.addEventListener('unhandledrejection', notify);
  window.addEventListener('error', (event) => {
    // Ignore resource-load errors (images etc.); only real script errors.
    if (event.error) notify();
  });
}
