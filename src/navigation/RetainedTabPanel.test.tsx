import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lazy, Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { RetainedTabPanel } from './RetainedTabPanel';

test('first Split Expenses visit renders the lazy fallback immediately and keeps visited content mounted', () => {
  let requested = 0;
  const SplitExpenses = lazy(() => {
    requested += 1;
    return new Promise<{ default: () => React.ReactNode }>(() => {});
  });
  const render = (active: boolean, visited: boolean, loading = true) => renderToString(
    <Suspense fallback={<p>Loading view...</p>}>
      <RetainedTabPanel active={active} visited={visited} activeClassName="slide">
        {loading ? <SplitExpenses /> : <p>Split Expenses</p>}
      </RetainedTabPanel>
    </Suspense>,
  );
  assert.doesNotMatch(render(false, false), /Loading view/);
  assert.equal(requested, 0);
  assert.match(render(true, false), /Loading view/);
  assert.equal(requested, 1);
  assert.match(render(false, true, false), /display:none.*Split Expenses/);
});
