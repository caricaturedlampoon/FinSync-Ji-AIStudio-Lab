import React, { useState } from 'react';
import { Sun, Moon, Menu, X, ArrowUpRight, Download } from 'lucide-react';
import { useSplitWeb } from '../../context/SplitWebContext';
import { navigateTo, type WebRouteMatch } from '../../utils/webRoutes';

interface SiteHeaderProps {
  currentRoute: WebRouteMatch['route'];
  onOpenDownloadModal: () => void;
}

export const SiteHeader: React.FC<SiteHeaderProps> = ({
  currentRoute,
  onOpenDownloadModal,
}) => {
  const { theme, toggleTheme } = useSplitWeb();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleNav = (path: string) => {
    setMobileMenuOpen(false);
    navigateTo(path);
  };

  return (
    <header className="sticky top-0 z-40 w-full bg-white/90 dark:bg-slate-950/90 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        {/* Left: Brand */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            handleNav('/');
          }}
          className="flex items-center gap-2.5 shrink-0 group focus:outline-none"
        >
          <img
            src="/assets/brand-logo.png"
            alt="FinSync Ji logo"
            className="w-9 h-9 rounded-xl object-cover shadow-xs"
          />
          <div className="flex flex-col leading-none">
            <span className="text-base font-extrabold tracking-tight text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors whitespace-nowrap">
              FinSync Ji
            </span>
            <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Personal Finance &amp; Split
            </span>
          </div>
        </a>

        {/* Center/Right: Desktop Navigation */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1 lg:gap-2">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/');
            }}
            className={`px-3 py-2 rounded-xl text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
              currentRoute === 'home'
                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/40'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70'
            }`}
          >
            Home
          </a>

          <a
            href="/#features"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/#features');
            }}
            className="px-3 py-2 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 transition-colors"
          >
            Features
          </a>

          <a
            href="/split"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/split');
            }}
            className={`px-3 py-2 rounded-xl text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
              currentRoute.startsWith('split')
                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/40'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70'
            }`}
          >
            Group Expenses
          </a>

          <a
            href="/help"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/help');
            }}
            className={`px-3 py-2 rounded-xl text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
              currentRoute === 'help'
                ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50/80 dark:bg-emerald-950/40'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70'
            }`}
          >
            Help &amp; Guide
          </a>

          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/privacy');
            }}
            className="px-3 py-2 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 transition-colors"
          >
            Privacy Policy
          </a>

          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/terms');
            }}
            className="px-3 py-2 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 transition-colors"
          >
            Terms of Service
          </a>

          <a
            href="https://play.google.com/store/apps/details?id=com.finsync.app"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-2 rounded-xl text-sm font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 whitespace-nowrap shrink-0 transition-colors"
          >
            Google Play
          </a>
        </nav>

        {/* Right Utilities */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-700" />}
          </button>

          <a
            href="/split"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/split');
            }}
            className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold whitespace-nowrap shrink-0 shadow-xs transition-colors"
          >
            <span>Open Split Expenses</span>
            <ArrowUpRight className="w-4 h-4" />
          </a>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            className="md:hidden p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 space-y-1 shadow-lg">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/');
            }}
            className={`block px-3.5 py-2.5 rounded-xl text-sm font-semibold ${
              currentRoute === 'home'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400'
                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Home
          </a>
          <a
            href="/#features"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/#features');
            }}
            className="block px-3.5 py-2.5 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Features
          </a>
          <a
            href="/split"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/split');
            }}
            className="block px-3.5 py-2.5 rounded-xl text-sm font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
          >
            Group Expenses
          </a>
          <a
            href="/help"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/help');
            }}
            className="block px-3.5 py-2.5 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Help &amp; Guide
          </a>
          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/privacy');
            }}
            className="block px-3.5 py-2.5 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Privacy Policy
          </a>
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              handleNav('/terms');
            }}
            className="block px-3.5 py-2.5 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Terms of Service
          </a>
          <a
            href="https://play.google.com/store/apps/details?id=com.finsync.app"
            target="_blank"
            rel="noopener noreferrer"
            className="block px-3.5 py-2.5 rounded-xl text-sm font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
          >
            Google Play
          </a>
        </div>
      )}
    </header>
  );
};
