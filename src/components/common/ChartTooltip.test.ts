import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dismissChartTooltips, installChartTooltipInteraction, refreshChartTooltip, registerChartTooltip } from '../../services/chartTooltipInteraction';

class FixtureElement extends EventTarget {
  constructor(private chart?: FixtureElement) { super(); }
  closest() { return this.chart ?? null; }
  contains(candidate: FixtureElement) { return candidate === this || candidate.chart === this; }
}

function event(type: string, target?: FixtureElement): Event {
  const dispatched = new Event(type);
  if (target) Object.defineProperty(dispatched, 'target', { value: target });
  return dispatched;
}

test('chart interaction ignores stale coordinates and dismisses just the active surface', t => {
  const viewport = new EventTarget();
  const windowTarget = Object.assign(new EventTarget(), { visualViewport: viewport });
  const documentTarget = Object.assign(new EventTarget(), { hidden: false });
  const originals = new Map(['window', 'document', 'Element', 'Node'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: windowTarget },
    document: { configurable: true, value: documentTarget },
    Element: { configurable: true, value: FixtureElement },
    Node: { configurable: true, value: FixtureElement },
  });
  const dispose = installChartTooltipInteraction();
  t.after(() => {
    dispose();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const chart = new FixtureElement();
  const chartTarget = new FixtureElement(chart);
  const outside = new FixtureElement();
  const panel = new FixtureElement();
  let visible = false;
  let intersecting = true;
  let reveals = 0;
  let dismissals = 0;
  const connect = () => registerChartTooltip(chart as unknown as Element, {
    element: panel as unknown as HTMLElement,
    show: () => {
      if (!intersecting) return false;
      reveals++;
      visible = true;
      return true;
    },
    hide: () => { dismissals++; visible = false; },
  });
  const select = () => documentTarget.dispatchEvent(event('click', chartTarget));
  const refresh = () => refreshChartTooltip(chart as unknown as Element);

  select(); // The chart supplies Recharts payload after the capture listener.
  const disconnect = connect();
  assert.equal(visible, true);
  select();
  assert.equal(reveals, 2);
  windowTarget.dispatchEvent(event('scroll', panel));
  assert.equal(visible, true);
  viewport.dispatchEvent(event('scroll'));
  assert.equal(visible, false);
  refresh();
  assert.equal(visible, false);
  assert.equal(dismissChartTooltips(), false);
  assert.equal(dismissals, 1);

  select();
  documentTarget.dispatchEvent(event('pointerdown', outside));
  assert.equal(visible, false);
  select();
  assert.equal(dismissChartTooltips(), true);
  assert.equal(visible, false);

  select();
  intersecting = false;
  refresh();
  assert.equal(visible, false);
  intersecting = true;
  refresh();
  assert.equal(visible, false);

  select();
  documentTarget.hidden = true;
  documentTarget.dispatchEvent(event('visibilitychange'));
  assert.equal(visible, false);
  documentTarget.hidden = false;
  select();
  disconnect();
  const disconnectRemount = connect();
  assert.equal(visible, false, 'a retained datum cannot reopen when its chart remounts');
  disconnectRemount();
});
