import { Component, ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

/**
 * Last line of defence: a render crash must never leave a blank white page
 * with no explanation. The student/teacher sees what happened and gets a
 * Reload button; exam state lives on the server, so reloading is safe.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    // Visible fallback below is the user feedback; this is for diagnostics.
    console.error('Unhandled UI error:', error);
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-slate-100">
        <div className="max-w-md w-full card border-red-500/30 bg-red-500/5 text-center" role="alert">
          <div className="w-14 h-14 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle size={26} className="text-red-700" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Something went wrong</h1>
          <p className="text-slate-700 text-sm mt-2 leading-relaxed">
            This page hit an unexpected error. Your examination answers and account are stored on
            the server, so reloading is safe and will not lose saved work.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="btn-primary mt-6 inline-flex items-center justify-center gap-2"
          >
            <RotateCcw size={15} /> Reload page
          </button>
        </div>
      </div>
    );
  }
}
