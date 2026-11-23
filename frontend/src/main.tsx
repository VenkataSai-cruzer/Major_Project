import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
      <Toaster
        position="top-right"
        gutter={10}
        toastOptions={{
          style: {
            background: 'rgba(17, 22, 43, 0.96)',
            color: '#e8ecfb',
            border: '1px solid rgba(255, 255, 255, 0.10)',
            borderRadius: '14px',
            padding: '12px 16px',
            fontSize: '14px',
            fontWeight: 500,
            boxShadow: '0 20px 40px -24px rgba(2, 6, 23, 0.95)',
            backdropFilter: 'blur(12px)',
          },
          success: { iconTheme: { primary: '#34d399', secondary: '#11162b' } },
          error: { iconTheme: { primary: '#f87171', secondary: '#11162b' } },
          duration: 4000,
        }}
      />
    </BrowserRouter>
  </React.StrictMode>
);
