import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import AdminApp from './AdminApp';
import AppToaster from '../components/ui/AppToaster';
import ErrorBoundary from '../components/ui/ErrorBoundary';
import { installGlobalErrorToast } from '../lib/globalErrors';
import '../index.css';

installGlobalErrorToast();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <ErrorBoundary>
        <AdminApp />
      </ErrorBoundary>
      <AppToaster />
    </BrowserRouter>
  </React.StrictMode>
);
