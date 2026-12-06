import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { registerSW } from 'virtual:pwa-register';
import { Capacitor } from '@capacitor/core';
import { initNotificationEngine } from './services/offlineNotificationEngine';
import { keyboardManager } from './services/keyboardManager';

if (typeof window !== 'undefined') {
  const win = window as any;
  if (!win.Capacitor) {
    win.Capacitor = {};
  }
  if (typeof win.Capacitor.nativePromise !== 'function') {
    win.Capacitor.nativePromise = function (pluginName: string, methodName: string, options?: any) {
      if (typeof win.Capacitor.toNative === 'function') {
        return new Promise((resolve, reject) => {
          win.Capacitor.toNative(pluginName, methodName, options, {
            resolve,
            reject,
          });
        });
      }
      return Promise.reject(new Error(`Capacitor.toNative is not available for ${pluginName}.${methodName}`));
    };
  }
  if (typeof (Capacitor as any).nativePromise !== 'function') {
    (Capacitor as any).nativePromise = win.Capacitor.nativePromise;
  }
}

if (typeof window !== 'undefined') {
  performance.mark('finsync_startup_start');
  keyboardManager.init();

  // Global Unhandled Promise Rejection Handler: Prevents crashes on network/storage/auth errors
  window.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    const reason = event.reason;
    const msg = reason?.message || String(reason || '');
    console.warn('[FinSync Safeguard]: Handled unhandled promise rejection safely:', msg);
  });

  // Global Uncaught Script Error Handler
  window.addEventListener('error', (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    console.warn('[FinSync Safeguard]: Runtime exception caught gracefully:', event.error || event.message);
  });

  // Network connectivity status logging
  window.addEventListener('online', () => {
    console.log('[FinSync:Network]: Device connected to network. Online features active.');
  });
  window.addEventListener('offline', () => {
    console.log('[FinSync:Network]: Device offline. Operating in 100% offline local mode.');
  });

  // Defer nonessential background work until after initial render / FMP (WhatsApp-level optimization)
  window.addEventListener('load', () => {
    setTimeout(() => {
      initNotificationEngine().catch(() => {});
      if (!Capacitor.isNativePlatform() && 'serviceWorker' in navigator) {
        try {
          registerSW({ immediate: true });
        } catch {}
      }
      if (typeof performance.measure === 'function') {
        try {
          performance.measure('finsync_startup_total', 'finsync_startup_start');
          const measure = performance.getEntriesByName('finsync_startup_total')[0];
          if (measure) {
            console.log(`[FinSync:Performance] Total startup milestone: ${measure.duration.toFixed(2)}ms`);
          }
        } catch {}
      }
    }, 300);
  });
}

function mountApp() {
  performance.mark('finsync_react_mount');
  createRoot(document.getElementById('root')!).render(<App />);
}

if (Capacitor.getPlatform() === 'android') {
  void keyboardManager.waitForAndroidInsets().then(mountApp).catch(error => {
    console.error('[FinSync:Startup] Unable to initialize Android window insets', error);
  });
} else {
  mountApp();
}
