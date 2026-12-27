import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import toast from 'react-hot-toast';
import App from './App';
import AppToaster from './components/ui/AppToaster';
import ErrorBoundary from './components/ui/ErrorBoundary';
import { installGlobalErrorToast } from './lib/globalErrors';
import { redeemAgentHandoffFromUrl } from './lib/device';
import './index.css';

installGlobalErrorToast();

function renderApp() {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <BrowserRouter>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
        <AppToaster />
      </BrowserRouter>
    </React.StrictMode>
  );
}

// Lab Agent launch: exchange the one-time handoff code in the URL fragment
// for a fresh device credential BEFORE the app reads device state. Failure
// is shown clearly (never silent); the app still renders so the student can
// see the device error screen and ask the teacher to launch again.
redeemAgentHandoffFromUrl()
  .catch((error: Error) => {
    setTimeout(() => toast.error(error.message, { duration: 8000 }), 0);
  })
  .finally(renderApp);
