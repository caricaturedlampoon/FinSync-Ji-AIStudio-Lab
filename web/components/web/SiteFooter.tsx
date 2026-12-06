import React from 'react';
import { navigateTo } from '../../utils/webRoutes';

interface SiteFooterProps {
  onOpenDownloadModal: () => void;
}

export const SiteFooter: React.FC<SiteFooterProps> = ({ onOpenDownloadModal }) => {
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-14">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 lg:gap-12">
          {/* Brand Column */}
          <div className="md:col-span-5 space-y-4">
            <div className="flex items-center gap-3">
              <img
                src="/assets/brand-logo.png"
                alt="FinSync Ji logo"
                className="w-9 h-9 rounded-xl object-cover shadow-xs"
              />
              <div>
                <div className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                  FinSync Ji
                </div>
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Log · Split · Track · Analyse · Grow
                </div>
              </div>
            </div>

            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-md">
              Personal finance and wealth companion for Android with local-first data ownership, paired with cloud-synced Split Expenses on Android and the Web.
            </p>
          </div>

          {/* Application Column */}
          <div className="md:col-span-3 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white">
              Navigation
            </h3>
            <ul className="space-y-2 text-sm text-slate-600 dark:text-slate-400">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                >
                  Home
                </a>
              </li>
              <li>
                <a
                  href="/split"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/split');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors font-semibold text-emerald-600 dark:text-emerald-400"
                >
                  Group Expenses (Web)
                </a>
              </li>
              <li>
                <a
                  href="/#features"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/#features');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                >
                  Android Features
                </a>
              </li>
              <li>
                <a
                  href="https://play.google.com/store/apps/details?id=com.finsync.app"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 font-bold text-emerald-700 dark:text-emerald-400 transition-colors"
                >
                  Get on Google Play
                </a>
              </li>
            </ul>
          </div>

          {/* Legal & Support Column */}
          <div className="md:col-span-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white">
              Legal &amp; Support
            </h3>
            <ul className="space-y-2 text-sm text-slate-600 dark:text-slate-400">
              <li>
                <a
                  href="/help"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/help');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                >
                  Help &amp; Guide
                </a>
              </li>
              <li>
                <a
                  href="/privacy"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/privacy');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                >
                  Privacy Policy
                </a>
              </li>
              <li>
                <a
                  href="/terms"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/terms');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                >
                  Terms of Service
                </a>
              </li>
              <li>
                <a
                  href="/delete-account"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/delete-account');
                  }}
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
                >
                  Delete Account
                </a>
              </li>
              <li>
                <a
                  href="mailto:caricaturedlampoon@gmail.com"
                  className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors break-all"
                >
                  Support: caricaturedlampoon@gmail.com
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span>© {new Date().getFullYear()} FinSync Ji. Publisher: FinSync Team.</span>
          <span>Designed with ❤️ by Abhii</span>
        </div>
      </div>
    </footer>
  );
};
