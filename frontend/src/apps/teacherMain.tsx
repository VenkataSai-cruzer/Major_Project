import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import TeacherApp from './TeacherApp';
import AppToaster from '../components/ui/AppToaster';
import '../index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <TeacherApp />
      <AppToaster />
    </BrowserRouter>
  </React.StrictMode>
);
