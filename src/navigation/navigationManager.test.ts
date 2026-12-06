import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationStackManager } from './navigationManager';
import { keyboardManager } from '../services/keyboardManager';

test('forwarded Back dismisses the IME, then the nested picker, then unlocks and restores the page', t => {
  const nav = new NavigationStackManager();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const root = { classList: { add: (name: string) => classes.add(name), contains: (name: string) => classes.has(name), remove: (name: string) => classes.delete(name) }, style: {}, scrollTop: 0 };
  const classes = new Set<string>();
  const restored: number[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root, body: root } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { scrollY: 165, scrollTo: ({ top }) => restored.push(top) } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const events: string[] = [];
  let imeOpen = true;
  t.mock.method(keyboardManager, 'dismissAndroidImeOnBack', () => {
    if (!imeOpen) return false;
    events.push('ime');
    imeOpen = false;
    return true;
  });
  const cleanup = nav.registerOverlay('record', 'Record Transaction', () => events.push('form'));
  nav.registerOverlay('picker', 'Choose date', () => events.push('picker'));
  assert.equal(classes.has('dialog-open'), true);
  assert.equal(nav.handleHardwareBack(), true);
  assert.deepEqual(events, ['ime']);
  assert.equal(nav.getActiveOverlaysCount(), 2);
  assert.equal(nav.handleHardwareBack(), true);
  assert.deepEqual(events, ['ime', 'picker']);
  assert.equal(classes.has('dialog-open'), true);
  assert.deepEqual(restored, []);
  t.mock.timers.tick(180);
  assert.equal(nav.handleHardwareBack(), true);
  cleanup();
  assert.deepEqual(events, ['ime', 'picker', 'form']);
  assert.equal(classes.has('dialog-open'), false);
  assert.deepEqual(restored, [165]);
  assert.equal(root.scrollTop, 165);
});

test('a busy overlay consumes repeated Back presses without exposing the overlay behind it', () => {
  const nav = new NavigationStackManager();
  const dismissed: string[] = [];
  let busy = true;
  nav.registerOverlay('settings', 'Settings', () => dismissed.push('settings'));
  nav.registerOverlay('reset', 'Reset to Zero', () => dismissed.push('reset'), () => !busy);
  assert.equal(nav.dismissTopOverlay(), true);
  assert.equal(nav.dismissTopOverlay(), true);
  assert.deepEqual(dismissed, []);
  assert.equal(nav.getActiveOverlaysCount(), 2);
  busy = false;
  assert.equal(nav.dismissTopOverlay(), true);
  assert.deepEqual(dismissed, ['reset']);
  assert.equal(nav.getActiveOverlaysCount(), 1);
});

test('Tier 1 overlay registration enforces per-registration Symbol token safety', () => {
  const nav = new NavigationStackManager();
  let dismissedFirst = 0;
  let dismissedSecond = 0;

  // Register initial overlay
  const unregisterOld = nav.registerOverlay('transaction_modal', 'Add Transaction', () => {
    dismissedFirst++;
  });
  assert.equal(nav.getActiveOverlaysCount(), 1);

  // Re-register with the same ID (simulates overlapping mount/edit transition)
  const unregisterNew = nav.registerOverlay('transaction_modal', 'Add Transaction', () => {
    dismissedSecond++;
  });
  assert.equal(nav.getActiveOverlaysCount(), 1);

  // Stale cleanup must NOT remove the newer registration
  unregisterOld();
  assert.equal(nav.getActiveOverlaysCount(), 1);

  // Hardware back must dismiss the active (newer) overlay
  const handled = nav.handleHardwareBack();
  assert.equal(handled, true);
  assert.equal(dismissedFirst, 0);
  assert.equal(dismissedSecond, 1);
  assert.equal(nav.getActiveOverlaysCount(), 0);

  // Cleanup on already-popped registration is a safe no-op
  unregisterNew();
  assert.equal(nav.getActiveOverlaysCount(), 0);
});

test('3-Tier priority: Overlay -> Subscreen -> Screen Breadcrumb -> Double-Back Exit', async () => {
  const nav = new NavigationStackManager();
  const events: string[] = [];

  nav.setExitToastHandler((msg) => events.push(`toast:${msg}`));
  nav.setExitAppHandler(() => events.push('exit'));
  nav.setScreenChangeHandler((screen) => events.push(`screen:${screen}`));

  // Navigate Home -> Accounts -> Tools
  nav.pushScreen('accounts');
  nav.pushScreen('tools');
  assert.equal(nav.getCurrentScreen(), 'tools');
  assert.deepEqual(nav.getScreenHistory(), ['home', 'accounts', 'tools']);

  // Enter Tier 2 subscreen (Passbook) + Tier 1 overlay (Transaction Modal)
  const unregisterSub = nav.registerSubscreen('passbook_1', 'HDFC Bank', () => {
    events.push('pop:passbook_1');
  });
  nav.registerOverlay('transaction_modal', 'Transaction Entry', () => {
    events.push('dismiss:transaction_modal');
  });

  // Back 1: Dismiss Tier 1 overlay first
  assert.equal(nav.handleHardwareBack(), true);
  assert.deepEqual(events, ['dismiss:transaction_modal']);
  assert.equal(nav.getActiveOverlaysCount(), 0);
  assert.equal(nav.getActiveSubscreensCount(), 1);

  // Wait past 180ms transition debounce
  await new Promise((r) => setTimeout(r, 200));

  // Back 2: Pop Tier 2 subscreen
  assert.equal(nav.handleHardwareBack(), true);
  assert.deepEqual(events, ['dismiss:transaction_modal', 'pop:passbook_1']);
  assert.equal(nav.getActiveSubscreensCount(), 0);
  unregisterSub();

  await new Promise((r) => setTimeout(r, 200));

  // Back 3: Pop screen breadcrumb Tools -> Accounts
  assert.equal(nav.handleHardwareBack(), true);
  assert.equal(nav.getCurrentScreen(), 'accounts');

  await new Promise((r) => setTimeout(r, 200));

  // Back 4: Pop screen breadcrumb Accounts -> Home
  assert.equal(nav.handleHardwareBack(), true);
  assert.equal(nav.getCurrentScreen(), 'home');
  assert.equal(nav.canGoBack(), false);

  await new Promise((r) => setTimeout(r, 200));

  // Back 5 (Root, 1st press): Shows exit confirmation toast
  const firstRootResult = nav.handleHardwareBack();
  assert.equal(firstRootResult, true);
  assert.equal(events[events.length - 1], 'toast:Press back again to exit FinSync');

  // Back 6 (Root, 2nd press immediately < 180ms): Must NOT be dropped by debounce; triggers exit!
  const secondRootResult = nav.handleHardwareBack();
  assert.equal(secondRootResult, false);
  assert.equal(events[events.length - 1], 'exit');
});

test('Root double-back exit expires after 2500ms and re-prompts instead of closing', async () => {
  const nav = new NavigationStackManager();
  let toastCount = 0;
  let exitCount = 0;

  nav.setExitToastHandler(() => toastCount++);
  nav.setExitAppHandler(() => exitCount++);

  const originalNow = Date.now;
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;

  try {
    // First press at root
    assert.equal(nav.handleHardwareBack(), true);
    assert.equal(toastCount, 1);
    assert.equal(exitCount, 0);

    // Advance clock 2600ms (past 2500ms timeout)
    fakeNow += 2600;
    assert.equal(nav.handleHardwareBack(), true);
    assert.equal(toastCount, 2);
    assert.equal(exitCount, 0);

    // Second press 500ms later (< 2500ms) -> exits app cleanly
    fakeNow += 500;
    assert.equal(nav.handleHardwareBack(), false);
    assert.equal(exitCount, 1);
  } finally {
    Date.now = originalNow;
  }
});

test('Double back button exits from home screen even after navigating across multiple tabs', async () => {
  const nav = new NavigationStackManager();
  const events: string[] = [];

  nav.setExitToastHandler((msg) => events.push(`toast:${msg}`));
  nav.setExitAppHandler(() => events.push('exit'));

  // Navigate Home -> Accounts -> Investments -> Home (accumulates history stack)
  nav.pushScreen('accounts');
  nav.pushScreen('investments');
  nav.pushScreen('home');
  assert.equal(nav.getCurrentScreen(), 'home');

  // 1st Back press at Home -> shows exit toast
  assert.equal(nav.handleHardwareBack(), true);
  assert.equal(events[events.length - 1], 'toast:Press back again to exit FinSync');

  // 2nd Back press (< 2500ms) -> exits app
  assert.equal(nav.handleHardwareBack(), false);
  assert.equal(events[events.length - 1], 'exit');
});
