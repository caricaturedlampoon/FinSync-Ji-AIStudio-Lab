import type { ReactNode } from 'react';

/** Mount on the first active render, then retain the panel when switching away. */
export function RetainedTabPanel({ active, visited, activeClassName, children }: {
  active: boolean;
  visited: boolean;
  activeClassName: string;
  children: ReactNode;
}) {
  if (!active && !visited) return null;
  return <div className={active ? activeClassName : ''} style={{ display: active ? 'block' : 'none' }}>{children}</div>;
}
