import { createRoot } from 'react-dom/client';
import App from './WebApp.tsx';
import './index.css';
import { registerSW } from 'virtual:pwa-register';

if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    const reason = event.reason;
    const msg = reason?.message || String(reason || '');
    console.warn('[FinSync Ji]: Handled unhandled promise rejection safely:', msg);
  });

  window.addEventListener('load', () => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      try {
        registerSW({ immediate: true });
      } catch {
        // Ignore service worker registration errors in unsupported environments
      }
    }
  });
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(<App />);
}
