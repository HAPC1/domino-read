/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { recordDiagnostic } from './services/storageGuard';

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    recordDiagnostic('error', 'window.error', event.message || 'Unhandled runtime error');
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    recordDiagnostic(
      'error',
      'window.rejection',
      reason instanceof Error ? reason.message : String(reason ?? 'Unhandled promise rejection'),
    );
  });
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // ignore SW registration failure in restricted environments
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary scope="DominoRead 主界面">
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
