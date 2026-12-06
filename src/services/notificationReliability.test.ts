import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Account, Debt, InvestmentHolding, Loan, RecurringTransaction, SipSchedule, Transaction } from '../types';
import { toInputDate } from '../utils/formatters';
import {
  DEFAULT_NOTIFICATION_SETTINGS, claimNotification, diffPaymentAlarms, dispatchLocalNotification,
  evaluateOfflineReminders, getStoredNotificationSettings, getStoredNotifications,
  notifyAutoAdjustmentResult, requestNotificationPermission, reserveNotificationId, saveNotificationSettings,
  saveStoredNotifications, setNotificationAccountUid, observeNotificationActions, queueNativeNotificationAction,
} from './offlineNotificationEngine';
import { CAPACITOR_APP_RESUMED } from './capacitorLifecycle';
import { PAYMENT_ALARM_OWNER, planActiveReminders, planPaymentAlarms, type ReminderData } from './notificationReminders';
import { checkAndDispatchBudgetAlerts, claimBudgetThresholds, getCurrentMonthKey } from './budgetEngine';

const now = (year: number, month: number, day: number, hour = 0) => new Date(year, month - 1, day, hour);

test('native tap routing survives background resume and retains warm and cold-start handling', t => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  const cleanups: Array<() => void> = [];
  t.after(() => {
    cleanups.forEach(cleanup => cleanup());
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const origins: string[] = [];
  let foreground = false;
  const groupTap = (key: string, accountUid = 'route-uid') => ({ id: 867, title: 'New group expense',
    extra: { owner: 'finsync.alert.v3', key, accountUid, groupId: 'trip', actionType: 'view_group' } });
  const cold = groupTap('cold');
  assert.equal(queueNativeNotificationAction(cold), true);
  const subscribe = (account: string | null) => {
    const unsubscribe = observeNotificationActions(account, action => { origins.push(action.actionType!); }, () => foreground);
    cleanups.push(unsubscribe);
    return unsubscribe;
  };
  const beforeAuthentication = subscribe(null);
  foreground = true;
  events.dispatchEvent(new Event(CAPACITOR_APP_RESUMED));
  assert.deepEqual(origins, []);
  beforeAuthentication();
  subscribe('route-uid');
  assert.deepEqual(origins, ['view_group']);

  foreground = false;
  const background = groupTap('background');
  assert.equal(queueNativeNotificationAction(background), true);
  assert.equal(origins.length, 1);
  foreground = true;
  events.dispatchEvent(new Event(CAPACITOR_APP_RESUMED));
  assert.equal(queueNativeNotificationAction(background), false);
  events.dispatchEvent(new Event(CAPACITOR_APP_RESUMED));
  assert.equal(origins.length, 2);
  assert.equal(queueNativeNotificationAction(groupTap('other', 'wrong-uid')), true);
  assert.equal(origins.length, 2);
  assert.equal(queueNativeNotificationAction(groupTap('warm')), true);
  assert.equal(origins.length, 3);

  assert.equal(queueNativeNotificationAction({ id: 1001, title: 'Daily Expense Check-in', extra: { type: 'daily_expense', actionType: 'add_expense' } }), true);
  assert.equal(queueNativeNotificationAction({ id: 123, title: 'Expense check-in', extra: { owner: 'finsync.alert.v3', key: 'new-checkin', actionType: 'add_expense' } }), true);
  for (const actionType of ['view_portfolio', 'view_loans', 'view_recurring', 'view_debts', 'view_budget']) {
    assert.equal(queueNativeNotificationAction({ id: 123, title: 'Reminder', extra: { owner: PAYMENT_ALARM_OWNER, key: actionType, actionType } }), true);
  }
  assert.deepEqual(origins.slice(3), ['add_expense', 'add_expense', 'view_portfolio', 'view_loans', 'view_recurring', 'view_debts', 'view_budget']);
  assert.equal(queueNativeNotificationAction({ id: 1001, title: 'Unknown', extra: { type: 'daily_expense', actionType: 'add_expense' } }), false);
});
const defaults = () => structuredClone(DEFAULT_NOTIFICATION_SETTINGS);
const empty = (): ReminderData => ({
  accounts: [], transactions: [], holdings: [], recurring: [], sips: [], loans: [], debts: [],
});
const sip = { id: 'sip1', status: 'ACTIVE', sipDate: 1, installmentAmount: 5000 } as SipSchedule;
const recurring = {
  id: 'rec1', isActive: true, type: 'expense', nextExecutionDate: '2028-02-29', amount: 10,
} as RecurringTransaction;
const loan = {
  id: 'loan1', isActive: true, loanAccountId: 'loan-account', startDate: '2028-01-01', paymentDay: 31, emiAmount: 100,
} as Loan;
const loanAccount = { id: loan.loanAccountId, balance: -1000 } as Account;

function withLocalBrowser(t: TestContext) {
  const values = new Map<string, string>();
  let requested = 0;
  let delivered = 0;
  class BrowserNotification {
    static permission: NotificationPermission = 'default';
    static async requestPermission() { requested++; return 'denied'; }
    constructor() { delivered++; }
  }
  const replacements = {
    window: new EventTarget(),
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
    Notification: BrowserNotification,
  };
  for (const [name, value] of Object.entries(replacements)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return {
    values, requested: () => requested, delivered: () => delivered,
    allow: () => { BrowserNotification.permission = 'granted'; },
  };
}

test('daily and weekly paths use local deadlines, with no native duplicate', () => {
  const data = { ...empty(), holdings: [{ quantity: 1, currentPrice: 100, averageBuyPrice: 90 } as InvestmentHolding] };
  const settings = defaults();
  settings.dailyExpenseReminder.enabled = true;
  settings.portfolioWeeklySummary.enabled = true;
  const before = now(2026, 12, 6, 18); // Sunday
  assert.equal(planActiveReminders(data, settings, before).nextAt, +now(2026, 12, 6, 19));
  const atNight = now(2026, 12, 6, 20);
  const { alerts, nextAt } = planActiveReminders(data, settings, atNight);
  assert.deepEqual(alerts.map(item => item.type), ['daily_expense', 'portfolio_weekly']);
  assert.equal(nextAt, +now(2026, 12, 7, 20));
  assert.equal(planActiveReminders(data, settings, now(2026, 12, 7, 19)).alerts.length, 0);
  settings.portfolioWeeklySummary.dayOfWeek = 1;
  assert.equal(planActiveReminders(data, settings, now(2026, 12, 7, 19)).alerts[0]?.key, alerts[1].key);
  assert.deepEqual(planPaymentAlarms(data, settings, before), []);
});

test('check-in is opt-in and is suppressed by a recorded expense', () => {
  const settings = defaults();
  const today = now(2026, 12, 3, 22);
  assert.deepEqual(planActiveReminders(empty(), settings, today).alerts, []);
  settings.dailyExpenseReminder.enabled = true;
  const data = { ...empty(), transactions: [{ date: '03/12/2026', type: 'expense' } as Transaction] };
  assert.deepEqual(planActiveReminders(data, settings, today).alerts, []);
});

test('checks on startup, data change and deadline claim the same occurrence once', t => {
  const browser = withLocalBrowser(t);
  browser.allow();
  const settings = defaults();
  settings.dailyExpenseReminder.enabled = true;
  saveNotificationSettings(settings);
  const today = now(2026, 12, 3, 22);
  for (let i = 0; i < 3; i++) evaluateOfflineReminders(empty(), today);
  assert.equal(getStoredNotifications().length, 1);
  assert.equal(browser.delivered(), 1);
});

test('legacy default-on conditional settings become opt-in and custom timing survives migration', t => {
  const { values } = withLocalBrowser(t);
  values.set('finsync_notification_settings_v1', JSON.stringify({
    dailyExpenseReminder: { enabled: true, time: '20:00' },
    portfolioWeeklySummary: { enabled: true, time: '19:00', dayOfWeek: 3 },
    recurringSipReminders: { enabled: false, advanceHours: 0 },
  }));
  const migrated = getStoredNotificationSettings();
  assert.equal(migrated.dailyExpenseReminder.enabled, false);
  assert.equal(migrated.portfolioWeeklySummary.enabled, true);
  assert.equal(migrated.portfolioWeeklySummary.dayOfWeek, 3);
  assert.deepEqual(migrated.recurringSipReminders, { enabled: false, advanceHours: 0 });
  saveNotificationSettings({ ...migrated, dailyExpenseReminder: { enabled: true, time: '20:00' } });
  assert.equal(getStoredNotificationSettings().dailyExpenseReminder.enabled, true);
});

test('monthly dates clamp to leap day and retain the anchor after crossing a month boundary', () => {
  const data = { ...empty(), accounts: [loanAccount], loans: [loan], sips: [sip] };
  const plans = planPaymentAlarms(data, defaults(), now(2028, 2, 2));
  assert.equal(toInputDate(plans.find(item => item.extra.actionType === 'view_loans')!.schedule.at), '2028-02-28');
  assert.equal(toInputDate(plans.find(item => item.extra.actionType === 'view_recurring')!.schedule.at), '2028-02-29');
  const next = planPaymentAlarms(data, defaults(), now(2028, 3, 1));
  assert.equal(toInputDate(next.find(item => item.extra.actionType === 'view_loans')!.schedule.at), '2028-03-30');
  const nonLeap = planPaymentAlarms({ ...data, loans: [{ ...loan, startDate: '2027-01-01' }] }, defaults(), now(2027, 2, 2));
  assert.equal(toInputDate(nonLeap.find(item => item.extra.actionType === 'view_loans')!.schedule.at), '2027-02-27');
});

test('preference refresh retains SIPs and changes both recurring and SIP timing', () => {
  const data = { ...empty(), sips: [sip], recurring: [recurring] };
  const settings = defaults();
  const today = now(2028, 2, 2);
  const initial = diffPaymentAlarms(planPaymentAlarms(data, settings, today), [], true);
  assert.equal(initial.schedule.length, 2);
  settings.recurringSipReminders.advanceHours = 0;
  const change = diffPaymentAlarms(planPaymentAlarms(data, settings, today), initial.schedule, true);
  assert.deepEqual(change.schedule.map(item => item.id), initial.schedule.map(item => item.id));
  assert.deepEqual(change.schedule.map(item => toInputDate(item.schedule!.at)), ['2028-02-29', '2028-03-01']);
  assert.ok(change.schedule.every(item => !item.schedule?.every && !item.schedule?.repeats && !item.isExactNotification));
});

test('completed and deleted occurrences, settled or zero debts, and recurring income produce no alarm', () => {
  const data: ReminderData = {
    ...empty(),
    accounts: [{ ...loanAccount, balance: 0 }], loans: [loan],
    recurring: [recurring, { ...recurring, id: 'incoming', type: 'income' }],
    transactions: [{ recurringId: recurring.id, recurringExecutionDate: '2028-02-29', date: '2028-02-02' } as Transaction],
    debts: [
      { id: 'zero', dueDate: '2028-03-01', currentBalance: 0, principalAmount: 100, status: 'active' } as Debt,
      { id: 'settled', dueDate: '2028-03-01', currentBalance: 100, principalAmount: 100, status: 'settled' } as Debt,
    ],
  };
  const existing = diffPaymentAlarms(planPaymentAlarms({ ...empty(), recurring: [recurring] }, defaults(), now(2028, 2, 2)), [], true);
  assert.deepEqual(planPaymentAlarms(data, defaults(), now(2028, 2, 2)), []);
  assert.deepEqual(diffPaymentAlarms([], existing.schedule, true).cancel, [{ id: existing.schedule[0].id }]);
  const nextSip = planPaymentAlarms({ ...empty(), sips: [{ ...sip, sipDate: 28, lastExecutedMonthYear: '2028-02' }] },
    defaults(), now(2028, 2, 2));
  assert.equal(toInputDate(nextSip[0].schedule.at), '2028-03-27');
});

test('owned reconciliation preserves unrelated alarms and resolves ID collisions', () => {
  const alarm = planPaymentAlarms({ ...empty(), recurring: [recurring] }, defaults(), now(2028, 2, 2))[0];
  const collision = reserveNotificationId(alarm.extra.key, new Set());
  const unrelated = { id: collision, title: 'Unrelated', extra: {} };
  const oldDaily = { id: 1001, title: 'Daily Expense Check-in', extra: { type: 'daily_expense', actionType: 'add_expense' } };
  const unmatchedLegacy = { id: 1002, title: 'Unrelated daily', extra: {} };
  const initial = diffPaymentAlarms([alarm], [unrelated, oldDaily, unmatchedLegacy], true);
  assert.notEqual(initial.schedule[0].id, collision);
  assert.deepEqual(initial.cancel, [{ id: 1001 }]);
  assert.equal(initial.schedule[0].extra.owner, PAYMENT_ALARM_OWNER);
  assert.deepEqual(diffPaymentAlarms([alarm], [unrelated, ...initial.schedule], true), { schedule: [], cancel: [] });
  assert.deepEqual(diffPaymentAlarms([alarm], [unrelated, ...initial.schedule], false).cancel, [{ id: initial.schedule[0].id }]);
});

test('budget claims consolidate breaches and prevent 80% after 100% or a repeat at the same threshold', () => {
  const month = '2026-12';
  const full = [{ id: 'total', label: 'Overall', level: 100 as const }, { id: 'food', label: 'Food', level: 100 as const }];
  const near = [{ id: 'total', label: 'Overall', level: 80 as const }];
  const initial = claimBudgetThresholds(month, full, {});
  assert.equal(initial.fresh.length, 2);
  assert.equal(initial.next['2026-12_total_80'], true);
  assert.deepEqual(claimBudgetThresholds(month, near, initial.next).fresh, []);
  assert.deepEqual(claimBudgetThresholds(month, full, initial.next).fresh, []);
  assert.equal(claimBudgetThresholds('2027-01', full, initial.next).fresh.length, 2);
});

test('budget dispatch consolidates overall and category thresholds and gates system delivery by preference', async t => {
  const browser = withLocalBrowser(t);
  browser.allow();
  const month = getCurrentMonthKey();
  const budgets = {
    [month]: { monthKey: month, totalSpendCap: 100, categoryBudgets: { groceries: 100 },
      selectedCategoryIds: ['groceries'], updatedAt: '' },
  };
  const spend = (amount: number) => [{
    type: 'expense', date: month + '-01', categoryId: 'groceries', amount,
  } as Transaction];
  await checkAndDispatchBudgetAlerts(budgets, spend(80), []);
  assert.equal(browser.delivered(), 0);
  assert.equal(getStoredNotifications().length, 1);
  const settings = defaults();
  settings.budgetLimitAlerts = { enabled: true };
  saveNotificationSettings(settings);
  await Promise.all([
    checkAndDispatchBudgetAlerts(budgets, spend(100), []),
    checkAndDispatchBudgetAlerts(budgets, spend(100), []),
  ]);
  assert.equal(browser.delivered(), 1);
  assert.equal(getStoredNotifications().length, 2);
  assert.match(getStoredNotifications()[0].message, /Overall budget reached 100%.*Other reached 100%/);
});

test('automatic dispatch keeps history without prompting and in-app notices stay quiet', async t => {
  const browser = withLocalBrowser(t);
  const notice = { key: 'budget-test', title: 'Budget limit', message: 'Budget limit reached', type: 'budget_alert' as const };
  assert.equal(await dispatchLocalNotification(notice), false);
  assert.equal(browser.requested(), 0);
  assert.equal(await requestNotificationPermission(), false);
  assert.equal(browser.requested(), 1);
  browser.allow();
  assert.equal(await dispatchLocalNotification({ ...notice, system: false }), false);
  assert.equal(browser.delivered(), 0);
  assert.equal(getStoredNotifications().length, 1);
});

test('adjustment success stays quiet and only one review per account and version is claimed', t => {
  withLocalBrowser(t);
  const notice = { accountUid: 'a', groupId: 'g', settlementId: 's', amountPaise: 100, counterpartyName: 'Member' };
  notifyAutoAdjustmentResult({ ...notice, status: 'success' });
  assert.equal(getStoredNotifications().length, 0);
  notifyAutoAdjustmentResult({ ...notice, status: 'review_required' });
  notifyAutoAdjustmentResult({ ...notice, status: 'review_required' });
  notifyAutoAdjustmentResult({ ...notice, accountUid: 'b', status: 'review_required' });
  assert.equal(getStoredNotifications().length, 2);
  assert.equal(claimNotification('restart-test', 'durable-key', 5), true);
  assert.equal(claimNotification('restart-test', 'durable-key', 5), false);
});

test('notification history stays scoped when the active account changes', t => {
  withLocalBrowser(t);
  setNotificationAccountUid('uid-a');
  saveStoredNotifications([{ id: 'a', title: 'A', message: '', type: 'budget_alert', timestamp: new Date().toISOString(), read: false }]);
  setNotificationAccountUid('uid-b');
  assert.deepEqual(getStoredNotifications(), []);
  setNotificationAccountUid('uid-a');
  assert.equal(getStoredNotifications()[0]?.id, 'a');
  setNotificationAccountUid(null);
});
