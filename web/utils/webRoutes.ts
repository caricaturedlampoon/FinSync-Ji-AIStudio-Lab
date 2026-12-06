export type WebRouteMatch =
  | { route: 'home' }
  | { route: 'privacy' }
  | { route: 'terms' }
  | { route: 'help' }
  | { route: 'delete_account'; start?: true }
  | { route: 'split' }
  | { route: 'split_groups' }
  | { route: 'split_group_detail'; groupId: string }
  | { route: 'split_join'; joinCredential?: string };

function normalizePathname(pathname: string): string {
  if (!pathname) return '/';
  const collapsed = pathname.replace(/\/{2,}/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.slice(0, -1);
  }
  return collapsed;
}

export function parseWebRoute(pathname: string, search: string = ''): WebRouteMatch {
  const path = normalizePathname(pathname);

  if (path === '/privacy' || path === '/privacy-policy') {
    return { route: 'privacy' };
  }
  if (path === '/terms' || path === '/terms-of-service') {
    return { route: 'terms' };
  }

  if (path === '/help') return { route: 'help' };
  if (path === '/delete-account') {
    return new URLSearchParams(search).get('start') === '1'
      ? { route: 'delete_account', start: true }
      : { route: 'delete_account' };
  }

  if (path === '/split/join' || path === '/join') {
    const params = new URLSearchParams(search);
    const token = params.get('token')?.trim();
    const code = params.get('code')?.trim();
    const joinCredential = token || code || undefined;
    return { route: 'split_join', joinCredential };
  }

  if (path.startsWith('/split/groups/')) {
    const rawId = path.slice('/split/groups/'.length).split('/')[0];
    if (rawId) {
      try {
        return { route: 'split_group_detail', groupId: decodeURIComponent(rawId) };
      } catch {
        return { route: 'split_group_detail', groupId: rawId };
      }
    }
    return { route: 'split_groups' };
  }

  if (path === '/split/groups') {
    return { route: 'split_groups' };
  }

  if (path === '/split' || path.startsWith('/split/')) {
    return { route: 'split' };
  }

  return { route: 'home' };
}

export function isSplitRoute(match: WebRouteMatch): boolean {
  return (
    match.route === 'split' ||
    match.route === 'split_groups' ||
    match.route === 'split_group_detail' ||
    match.route === 'split_join'
  );
}

export function navigateTo(path: string, replace = false): void {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (current === path) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  if (replace) {
    window.history.replaceState({}, '', path);
  } else {
    window.history.pushState({}, '', path);
  }

  window.dispatchEvent(new PopStateEvent('popstate'));

  const hashIdx = path.indexOf('#');
  if (hashIdx >= 0) {
    const targetId = path.slice(hashIdx + 1);
    requestAnimationFrame(() => {
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  } else {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}
