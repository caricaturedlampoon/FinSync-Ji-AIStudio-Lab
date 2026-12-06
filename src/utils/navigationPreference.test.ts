import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_NAVIGATION_TABS,
  isValidNavigationTabs,
  navigationTabsForShortcut,
  normalizeNavigationTabs,
} from './navigationPreference';

const coldStart = (storedSettings: { navigationTabs?: unknown }) =>
  normalizeNavigationTabs(JSON.parse(JSON.stringify(storedSettings)).navigationTabs);

test('fresh installation defaults to Split Expenses', () => {
  assert.deepEqual(DEFAULT_NAVIGATION_TABS, ['home', 'accounts', 'split_expenses', 'analytics']);
  assert.deepEqual(coldStart({}), DEFAULT_NAVIGATION_TABS);
});

test('explicit Split Expenses preference survives repeated cold starts', () => {
  const stored = { navigationTabs: navigationTabsForShortcut('split_expenses') };
  assert.equal(isValidNavigationTabs(stored.navigationTabs), true);
  assert.deepEqual(coldStart(stored), stored.navigationTabs);
  assert.deepEqual(coldStart({ navigationTabs: coldStart(stored) }), stored.navigationTabs);
  assert.deepEqual(coldStart({ navigationTabs: coldStart(stored) }), stored.navigationTabs);
});

test('explicit Investments preference survives repeated cold starts', () => {
  const stored = { navigationTabs: navigationTabsForShortcut('investments') };
  assert.equal(isValidNavigationTabs(stored.navigationTabs), true);
  assert.deepEqual(coldStart(stored), stored.navigationTabs);
  assert.deepEqual(coldStart({ navigationTabs: coldStart(stored) }), stored.navigationTabs);
});

test('existing and restored valid settings are preserved while legacy invalid values use the new default', () => {
  const restored = { navigationTabs: ['home', 'accounts', 'investments', 'analytics'] };
  assert.deepEqual(coldStart(restored), restored.navigationTabs);
  assert.deepEqual(coldStart({ navigationTabs: ['home', 'accounts', 'investments', 'analytics', 'debts'] }), DEFAULT_NAVIGATION_TABS);
  assert.deepEqual(coldStart({ navigationTabs: ['home', 'accounts', 'split_expenses', 'split_expenses'] }), DEFAULT_NAVIGATION_TABS);
});

test('onboarding maps both choices without changing the persisted preference later', () => {
  assert.deepEqual(navigationTabsForShortcut('split_expenses'), ['home', 'accounts', 'split_expenses', 'analytics']);
  assert.deepEqual(navigationTabsForShortcut('investments'), ['home', 'accounts', 'investments', 'analytics']);
  const explicitInvestments = navigationTabsForShortcut('investments');
  assert.deepEqual(normalizeNavigationTabs(explicitInvestments), explicitInvestments);
});
