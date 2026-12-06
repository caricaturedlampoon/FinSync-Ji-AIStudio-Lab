import type { LocalNotificationSchema } from '@capacitor/local-notifications';
import type { Account, AppNotification, Debt, InvestmentHolding, Loan, NotificationSettings, RecurringTransaction, SipSchedule, Transaction } from '../types';
import { formatINR, parseLocalCalendarDate, toInputDate } from '../utils/formatters';
import { createPaymentDateString } from '../utils/loanAmortizationEngine';

export const PAYMENT_ALARM_OWNER = 'finsync.payment-reminder.v3';

export interface ReminderData {
  accountUid?: string | null;
  accounts: Account[];
  transactions: Transaction[];
  holdings: InvestmentHolding[];
  recurring: RecurringTransaction[];
  sips: SipSchedule[];
  loans: Loan[];
  debts: Debt[];
}

export interface ReminderAlert {
  key: string;
  type: AppNotification['type'];
  title: string;
  message: string;
  actionType?: AppNotification['actionType'];
  accountUid?: string | null;
}

type PaymentAlarm = Omit<LocalNotificationSchema, 'id' | 'channelId'> & {
  schedule: { at: Date; allowWhileIdle: true };
  extra: { owner: string; key: string; expiresAt: number; actionType: AppNotification['actionType']; accountUid?: string };
};

function paymentTime(date: string, hour: number, minute: number, daysBefore: number) {
  const result = parseLocalCalendarDate(date) ?? new Date(NaN);
  result.setDate(result.getDate() - daysBefore);
  result.setHours(hour, minute, 0, 0);
  return result;
}

function nextMonthlyDate(
  now: Date, day: number, hour: number, daysBefore: number, canRemind: (date: string) => boolean,
) {
  if (!Number.isInteger(day) || day < 1 || day > 31) return undefined;
  // Always advance the due month, never an already shifted reminder date.
  for (const offset of [0, 1]) {
    const due = createPaymentDateString(now.getFullYear(), now.getMonth() + offset, day);
    if (paymentTime(due, hour, 0, daysBefore) > now && canRemind(due)) return due;
  }
  return undefined;
}

export function planPaymentAlarms(data: ReminderData, settings: NotificationSettings, now: Date): PaymentAlarm[] {
  const alarms: PaymentAlarm[] = [];
  const add = (kind: string, id: string, due: string, title: string, hour: number, minute: number,
    daysBefore: number, actionType: AppNotification['actionType']) => {
    const date = /^\d{2}\/\d{2}\/\d{4}$/.test(due) ? toInputDate(due) : due;
    const at = paymentTime(date, hour, minute, daysBefore);
    if (!(at > now)) return;
    const expiresAt = paymentTime(date, 0, 0, -1).getTime();
    alarms.push({
      title, body: 'Open FinSync Ji to check the payment details.',
      schedule: { at, allowWhileIdle: true }, isExactNotification: false, silent: true,
      extra: { owner: PAYMENT_ALARM_OWNER, key: JSON.stringify([kind, id, date]), expiresAt, actionType,
        accountUid: data.accountUid || undefined },
    });
  };

  if (settings.recurringSipReminders.enabled) {
    const daysBefore = settings.recurringSipReminders.advanceHours === 0 ? 0 : 1;
    for (const rec of data.recurring) {
      if (!rec.isActive || rec.type === 'income' || !rec.nextExecutionDate || !(rec.amount > 0)) continue;
      const due = toInputDate(rec.nextExecutionDate);
      const paid = rec.lastExecutedDate === due || data.transactions.some(tx =>
        tx.recurringId === rec.id && toInputDate(tx.recurringExecutionDate ?? tx.date) === due);
      if (!paid) add('rec', rec.id, rec.nextExecutionDate, 'Upcoming recurring payment', 9, 0, daysBefore, 'view_recurring');
    }

    for (const sip of data.sips) {
      if (sip.status !== 'ACTIVE' || !(sip.installmentAmount > 0)) continue;
      const lastMonth = sip.lastExecutedMonthYear ?? (sip.lastExecutedDate ? toInputDate(sip.lastExecutedDate).slice(0, 7) : '');
      const due = nextMonthlyDate(now, sip.sipDate, 9, daysBefore, date => date.slice(0, 7) > lastMonth);
      if (due) add('sip', sip.id, due, 'Upcoming SIP', 9, 0, daysBefore, 'view_recurring');
    }
  }

  for (const loan of data.loans) {
    const account = data.accounts.find(item => item.id === loan.loanAccountId);
    if (!loan.isActive || !(loan.emiAmount > 0) || !account || !(account.balance < 0)) continue;
    const due = nextMonthlyDate(now, loan.paymentDay, 10, 1, date =>
      date.slice(0, 7) >= toInputDate(loan.startDate).slice(0, 7) &&
      !data.transactions.some(tx => tx.loanId === loan.id && tx.tags?.includes('emi') &&
        ((tx.type === 'transfer' && tx.toAccountId === loan.loanAccountId) ||
          (tx.type === 'expense' && tx.tags.includes('interest'))) &&
        toInputDate(tx.date).slice(0, 7) === date.slice(0, 7)));
    if (due) add('loan', loan.id, due, 'Upcoming loan EMI', 10, 0, 1, 'view_loans');
  }

  if (settings.pendingDebtAlerts.enabled) {
    for (const debt of data.debts) {
      if (!debt.dueDate || debt.status === 'settled' || debt.isArchived ||
          !Math.abs(debt.currentBalance ?? debt.principalAmount)) continue;
      add('debt', debt.id, debt.dueDate, 'Upcoming debt due date', 10, 30, 1, 'view_debts');
    }
  }
  return alarms;
}

function reminderTime(now: Date, time: string) {
  const [hour, minute] = time.split(':').map(Number);
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  return at;
}

function startOfReminderWeek(date: Date): string {
  const start = new Date(date);
  start.setDate(start.getDate() - start.getDay());
  return toInputDate(start);
}

/** The app owns the conditional reminders. Nothing with these keys is armed as a native alarm. */
export function planActiveReminders(data: ReminderData, settings: NotificationSettings, now: Date) {
  const alerts: ReminderAlert[] = [];
  const today = toInputDate(now);
  const nextChecks: Date[] = [];
  if (settings.dailyExpenseReminder.enabled) {
    const at = reminderTime(now, settings.dailyExpenseReminder.time);
    if (at <= now) {
      if (settings.dailyExpenseReminder.lastSentDate !== today && !data.transactions.some(tx =>
        tx.type === 'expense' && toInputDate(tx.date) === today)) {
        alerts.push({
          key: `daily_expense:${today}`, type: 'daily_expense', title: 'Expense check-in',
          message: 'No expenses have been recorded today.', actionType: 'add_expense',
        });
      }
      at.setDate(at.getDate() + 1);
    }
    nextChecks.push(at);
  }
  const weekly = settings.portfolioWeeklySummary;
  if (weekly.enabled && data.holdings.length > 0) {
    const at = reminderTime(now, weekly.time);
    at.setDate(at.getDate() + (weekly.dayOfWeek - now.getDay() + 7) % 7);
    if (at <= now) {
      const week = startOfReminderWeek(now);
      const previouslySent = weekly.lastSentDate && weekly.lastSentDate >= week && weekly.lastSentDate <= today;
      if (!previouslySent) {
        const invested = data.holdings.reduce((sum, h) => sum + h.quantity * h.averageBuyPrice, 0);
        const value = data.holdings.reduce((sum, h) => sum + h.quantity * (h.currentPrice || h.averageBuyPrice), 0);
        alerts.push({
          key: `portfolio_weekly:${week}`, type: 'portfolio_weekly', title: 'Weekly portfolio summary',
          message: `Invested: ${formatINR(invested)}. Current value: ${formatINR(value)}.`, actionType: 'view_portfolio',
        });
      }
      at.setDate(at.getDate() + 7);
    }
    nextChecks.push(at);
  }
  const nextAt = Math.min(...nextChecks.map(date => date.getTime()).filter(Number.isFinite));
  return { alerts, nextAt };
}
