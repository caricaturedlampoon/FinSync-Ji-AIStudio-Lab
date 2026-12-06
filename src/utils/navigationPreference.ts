import type { ActiveTab } from '../types';

export const DEFAULT_NAVIGATION_TABS: ActiveTab[] = ['home', 'accounts', 'split_expenses', 'analytics'];

const VALID_NAVIGATION_TAB_KEYS: ReadonlySet<ActiveTab> = new Set([
  'home',
  'accounts',
  'investments',
  'analytics',
  'debts',
  'split_expenses',
]);

export const isValidNavigationTabs = (value: unknown): value is ActiveTab[] =>
  Array.isArray(value) &&
  value.length === DEFAULT_NAVIGATION_TABS.length &&
  value.every((tab): tab is ActiveTab => typeof tab === 'string' && VALID_NAVIGATION_TAB_KEYS.has(tab as ActiveTab)) &&
  new Set(value).size === value.length;

export const normalizeNavigationTabs = (value: unknown): ActiveTab[] =>
  isValidNavigationTabs(value) ? [...value] : [...DEFAULT_NAVIGATION_TABS];

export const navigationTabsForShortcut = (shortcut: 'split_expenses' | 'investments'): ActiveTab[] =>
  shortcut === 'investments'
    ? ['home', 'accounts', 'investments', 'analytics']
    : [...DEFAULT_NAVIGATION_TABS];
