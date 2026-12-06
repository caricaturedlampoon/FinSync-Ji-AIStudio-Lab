import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { HtmlReportPayload } from '@src/types/index';

export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info' | 'warning';
}

export type WebThemeMode = 'light' | 'dark' | 'system';

interface SplitWebContextValue {
  theme: WebThemeMode;
  resolvedTheme: 'light' | 'dark';
  setTheme: (theme: WebThemeMode) => void;
  toggleTheme: () => void;
  toasts: ToastMessage[];
  showToast: (message: string, type?: ToastMessage['type']) => void;
  dismissToast: (id: string) => void;
  isHtmlReportViewerOpen: boolean;
  htmlReportPayload: HtmlReportPayload | null;
  openHtmlReportViewer: (payload: HtmlReportPayload) => void;
  closeHtmlReportViewer: () => void;
}

const THEME_STORAGE_KEY = 'finsync_web_theme_v1';

const SplitWebContext = createContext<SplitWebContextValue | null>(null);

function resolveSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function readStoredTheme(): WebThemeMode {
  if (typeof localStorage === 'undefined') return 'light';
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage read errors
  }
  return 'light';
}

export function applyDocumentTheme(resolved: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const bg = resolved === 'dark' ? '#090d16' : '#f8fafc';
  if (resolved === 'dark') {
    root.classList.add('dark');
    root.classList.remove('theme-black');
    root.style.colorScheme = 'dark';
    root.setAttribute('data-theme', 'dark');
  } else {
    root.classList.remove('dark');
    root.classList.remove('theme-black');
    root.style.colorScheme = 'light';
    root.setAttribute('data-theme', 'light');
  }
  root.style.backgroundColor = bg;
  if (document.body) {
    document.body.style.backgroundColor = bg;
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', resolved === 'dark' ? '#090d16' : '#059669');
  }
}

export const SplitWebProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<WebThemeMode>(() => readStoredTheme());
  const [systemDark, setSystemDark] = useState<boolean>(() => resolveSystemDark());
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [htmlReportPayload, setHtmlReportPayload] = useState<HtmlReportPayload | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    applyDocumentTheme(resolvedTheme);
  }, [resolvedTheme]);

  const setTheme = useCallback((next: WebThemeMode) => {
    setThemeState(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  }, [resolvedTheme, setTheme]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback((message: string, type: ToastMessage['type'] = 'info') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const openHtmlReportViewer = useCallback((payload: HtmlReportPayload) => {
    setHtmlReportPayload(payload);
  }, []);

  const closeHtmlReportViewer = useCallback(() => {
    setHtmlReportPayload(null);
  }, []);

  const value = useMemo<SplitWebContextValue>(
    () => ({
      theme,
      resolvedTheme,
      setTheme,
      toggleTheme,
      toasts,
      showToast,
      dismissToast,
      isHtmlReportViewerOpen: Boolean(htmlReportPayload),
      htmlReportPayload,
      openHtmlReportViewer,
      closeHtmlReportViewer,
    }),
    [
      theme,
      resolvedTheme,
      setTheme,
      toggleTheme,
      toasts,
      showToast,
      dismissToast,
      htmlReportPayload,
      openHtmlReportViewer,
      closeHtmlReportViewer,
    ],
  );

  return <SplitWebContext.Provider value={value}>{children}</SplitWebContext.Provider>;
};

export function useSplitWeb(): SplitWebContextValue {
  const ctx = useContext(SplitWebContext);
  if (!ctx) {
    throw new Error('useSplitWeb must be used within SplitWebProvider');
  }
  return ctx;
}

const overlayStack: Array<{ id: string; close: () => void }> = [];

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || overlayStack.length === 0) return;
    const top = overlayStack[overlayStack.length - 1];
    if (top) {
      event.preventDefault();
      top.close();
    }
  });
}

export function useRegisterWebOverlay(
  isOpen: boolean,
  id: string,
  _title: string,
  onClose: () => void,
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    const entry = { id, close: () => closeRef.current() };
    overlayStack.push(entry);
    if (typeof document !== 'undefined') {
      document.body.classList.add('dialog-open');
    }
    return () => {
      const idx = overlayStack.lastIndexOf(entry);
      if (idx !== -1) overlayStack.splice(idx, 1);
      if (overlayStack.length === 0 && typeof document !== 'undefined') {
        document.body.classList.remove('dialog-open');
      }
    };
  }, [isOpen, id]);
}
