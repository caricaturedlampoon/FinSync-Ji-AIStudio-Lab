import React, { Suspense, useEffect, useState } from 'react';
import { SplitWebProvider } from './context/SplitWebContext';
import { ToastContainer } from './components/common/ToastContainer';
import { ErrorBoundary } from '@src/components/common/ErrorBoundary';
import { HomePage } from './pages/HomePage';
import { PrivacyPage } from './pages/PrivacyPage';
import { TermsPage } from './pages/TermsPage';
import { PublicSupportPage } from './pages/PublicSupportPage';
import { isSplitRoute, parseWebRoute, type WebRouteMatch } from './utils/webRoutes';

// Load the Split Expenses workspace separately from the public site.
const SplitAppRoot = React.lazy(() => import('./pages/SplitAppRoot'));

const SplitSuspenseFallback: React.FC = () => (
  <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300">
    <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
    <span className="text-xs font-semibold">Loading Split Expenses workspace...</span>
  </div>
);

function getCurrentRouteMatch(): WebRouteMatch {
  if (typeof window === 'undefined') return { route: 'home' };
  return parseWebRoute(window.location.pathname, window.location.search);
}

export default function App() {
  const [routeMatch, setRouteMatch] = useState<WebRouteMatch>(getCurrentRouteMatch);

  useEffect(() => {
    const syncRoute = () => setRouteMatch(getCurrentRouteMatch());
    window.addEventListener('popstate', syncRoute);
    return () => window.removeEventListener('popstate', syncRoute);
  }, []);

  const renderPage = () => {
    if (isSplitRoute(routeMatch)) {
      return (
        <Suspense fallback={<SplitSuspenseFallback />}>
          <SplitAppRoot routeMatch={routeMatch} />
        </Suspense>
      );
    }

    if (routeMatch.route === 'privacy') {
      return <PrivacyPage />;
    }

    if (routeMatch.route === 'terms') {
      return <TermsPage />;
    }

    if (routeMatch.route === 'help' || routeMatch.route === 'delete_account') {
      return <PublicSupportPage route={routeMatch.route} startDeletion={routeMatch.route === 'delete_account' && routeMatch.start} />;
    }

    return <HomePage />;
  };

  return (
    <ErrorBoundary fallbackTitle="FinSync Ji Safeguard">
      <SplitWebProvider>
        {renderPage()}
        <ToastContainer />
      </SplitWebProvider>
    </ErrorBoundary>
  );
}
