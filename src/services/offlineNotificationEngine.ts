import { Capacitor } from '@capacitor/core';
import { LocalNotifications, type LocalNotificationSchema } from '@capacitor/local-notifications';
import type { AppNotification, NotificationSettings } from '../types';
import { CAPACITOR_APP_RESUMED, capacitorLifecycle } from './capacitorLifecycle';
import { PAYMENT_ALARM_OWNER, planActiveReminders, planPaymentAlarms, type ReminderData } from './notificationReminders';

const SETTINGS_KEY = 'finsync_notification_settings_v1';
const HISTORY_KEY = 'finsync_notification_history_v1';
const REMINDER_CLAIMS_KEY = 'finsync_conditional_reminders_v3';
const REVIEW_CLAIMS_KEY = 'finsync_noncash_notif_seen_v1';
const LEGACY_CHANNEL = 'finsync_reminders_v2';
export const NOTIFICATION_CHANNEL_ID = 'finsync_reminders_v3';
export const NOTIFICATION_SETTINGS_CHANGED = 'finsync_notification_settings_updated';
export const NOTIFICATION_ACTION = 'finsync_notification_action';

let notificationAccountUid: string | null = null;
export function setNotificationAccountUid(uid: string | null | undefined): void {
  notificationAccountUid = uid || null;
}

function historyKey(): string {
  return notificationAccountUid
    ? `${HISTORY_KEY}:${encodeURIComponent(notificationAccountUid)}`
    : `${HISTORY_KEY}:local`;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  dailyExpenseReminder: { enabled: false, time: '20:00' },
  portfolioDailyUpdate: { enabled: false, time: '08:00' },
  portfolioWeeklySummary: { enabled: false, time: '19:00', dayOfWeek: 0 },
  portfolioSignificantChange: { enabled: false, thresholdPercent: 2.5 },
  categorySpendAlerts: { enabled: false, thresholdPercent: 80, customLimits: {} },
  recurringSipReminders: { enabled: true, advanceHours: 24 },
  pendingDebtAlerts: { enabled: true, daysThreshold: 7 },
  budgetLimitAlerts: { enabled: false },
};

export function readNotificationSetting<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

export function getStoredNotificationSettings(): NotificationSettings {
  const defaults = DEFAULT_NOTIFICATION_SETTINGS;
  const stored = readNotificationSetting<Partial<NotificationSettings> & { version?: number } | null>(SETTINGS_KEY, null);
  if (!stored) return defaults;
  const daily = { ...defaults.dailyExpenseReminder, ...stored.dailyExpenseReminder };
  const weekly = { ...defaults.portfolioWeeklySummary, ...stored.portfolioWeeklySummary };
  if (stored.version !== 3) {
    // v1 wrote default-on settings during ordinary evaluation. Only a customized
    // schedule provides evidence of an earlier opt-in. Keep explicit opt-outs.
    daily.enabled = daily.enabled && daily.time !== defaults.dailyExpenseReminder.time;
    weekly.enabled = weekly.enabled && (
      weekly.time !== defaults.portfolioWeeklySummary.time || weekly.dayOfWeek !== defaults.portfolioWeeklySummary.dayOfWeek
    );
  }
  return {
    ...defaults,
    dailyExpenseReminder: daily,
    portfolioWeeklySummary: weekly,
    recurringSipReminders: { ...defaults.recurringSipReminders, ...stored.recurringSipReminders },
    pendingDebtAlerts: { ...defaults.pendingDebtAlerts, ...stored.pendingDebtAlerts },
    budgetLimitAlerts: { enabled: stored.budgetLimitAlerts?.enabled === true },
  };
}

export function saveNotificationSettings(settings: NotificationSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, version: 3 }));
  window.dispatchEvent(new Event(NOTIFICATION_SETTINGS_CHANGED));
}

export function getStoredNotifications(): AppNotification[] {
  const list = readNotificationSetting<unknown>(historyKey(), []);
  return Array.isArray(list) ? list : [];
}

export function saveStoredNotifications(list: AppNotification[]): void {
  try { localStorage.setItem(historyKey(), JSON.stringify(list.slice(0, 100))); } catch { /* optional history */ }
}

function updateHistoryEntry(key: string, changes: Partial<AppNotification>): void {
  const list = getStoredNotifications();
  const updated = list.map(item => item.id === key || item.extra?.key === key ? { ...item, ...changes } : item);
  if (updated.some((item, index) => item !== list[index])) {
    saveStoredNotifications(updated);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('finsync_notification_history_updated'));
  }
}

/** Claim before any asynchronous dispatch. A failed write must not cause repeated alerts. */
export function claimNotification(key: string, eventId: string, limit: number): boolean {
  try {
    const stored = readNotificationSetting<unknown>(key, []);
    const claims = Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
    if (claims.includes(eventId)) return false;
    localStorage.setItem(key, JSON.stringify([...claims.slice(1 - limit), eventId]));
    return true;
  } catch {
    return false;
  }
}

let initialization: Promise<void> | undefined;
export interface PendingNotificationAction {
  actionType: AppNotification['actionType'];
  accountUid?: string;
  groupId?: string;
  expenseIds?: string[];
}

let pendingAction: PendingNotificationAction | undefined;
const receivedActionKeys = new Set<string>();

export function queueNativeNotificationAction(notification: KnownNotification, now = Date.now()): boolean {
  const { extra } = notification;
  const owned = extra?.owner === PAYMENT_ALARM_OWNER || extra?.owner === 'finsync.alert.v3';
  // An already posted legacy check-in can still be tapped after an update.
  const legacyCheckIn = !extra?.owner && notification.id === 1001 && isLegacyReminder(notification);
  if (!extra || (!owned && !legacyCheckIn)) return false;
  if (typeof extra.expiresAt === 'number' && extra.expiresAt <= now) return false;
  const actionType = extra.actionType as PendingNotificationAction['actionType'];
  if (!['add_expense', 'view_portfolio', 'view_debts', 'view_recurring', 'view_analytics',
    'view_loans', 'view_budget', 'view_calendar', 'view_group'].includes(String(actionType))) return false;
  const accountUid = typeof extra.accountUid === 'string' ? extra.accountUid : undefined;
  const groupId = typeof extra.groupId === 'string' ? extra.groupId : undefined;
  if (actionType === 'view_group' && (!groupId || !accountUid)) return false;
  const key = typeof extra.key === 'string' ? extra.key : undefined;
  if (key) {
    const identity = JSON.stringify([notification.id, accountUid, key]);
    if (receivedActionKeys.has(identity)) return false;
    if (receivedActionKeys.size >= 64) receivedActionKeys.delete(receivedActionKeys.values().next().value!);
    receivedActionKeys.add(identity);
    updateHistoryEntry(key, { deliveryStatus: 'opened' });
  }
  const expenseIds = Array.isArray(extra.expenseIds)
    ? extra.expenseIds.filter((id): id is string => typeof id === 'string').slice(0, 20)
    : undefined;
  pendingAction = { actionType, accountUid, groupId, expenseIds };
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NOTIFICATION_ACTION));
  return true;
}

export function takeNotificationAction(expectedAccountUid?: string | null) {
  return takeNotificationActionDetails(expectedAccountUid)?.actionType;
}

export function takeNotificationActionDetails(expectedAccountUid?: string | null): PendingNotificationAction | undefined {
  if (pendingAction?.accountUid && !expectedAccountUid) return undefined;
  const action = pendingAction;
  pendingAction = undefined;
  if (action?.accountUid && action.accountUid !== (expectedAccountUid || null)) return undefined;
  if (action?.actionType === 'view_group' && (!action.groupId || action.accountUid !== (expectedAccountUid || null))) return undefined;
  return action;
}

export function observeNotificationActions(
  accountUid: string | null,
  onAction: (action: PendingNotificationAction) => void,
  isForeground = () => capacitorLifecycle.isForeground(),
): () => void {
  const drain = () => {
    if (!isForeground()) return;
    const action = takeNotificationActionDetails(accountUid);
    if (action) onAction(action);
  };
  window.addEventListener(NOTIFICATION_ACTION, drain);
  window.addEventListener(CAPACITOR_APP_RESUMED, drain);
  drain();
  return () => {
    window.removeEventListener(NOTIFICATION_ACTION, drain);
    window.removeEventListener(CAPACITOR_APP_RESUMED, drain);
  };
}

export function initNotificationEngine(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return Promise.resolve();
  if (!initialization) {
    initialization = LocalNotifications.addListener('localNotificationActionPerformed', async ({ notification }) => {
      if (!notification) return;
      const { extra } = notification;
      if (extra?.type === 'report_downloaded' && extra?.actionType === 'view_report' && (extra.fileUri || extra.uri || extra.blobUrl)) {
        const { fileService } = await import('./fileService');
        await fileService.openOrViewFile(extra.fileUri || extra.uri, extra.filename, extra.mimeType, extra.blobUrl);
        return;
      }
      queueNativeNotificationAction(notification);
    }).then(() => undefined).catch((error: unknown) => {
      initialization = undefined;
      console.warn('[Notifications] Could not register tap listener', error);
    });
  }
  return initialization;
}

export async function checkNotificationPermissionState(): Promise<'granted' | 'denied' | 'prompt'> {
  try {
    if (Capacitor.isNativePlatform()) {
      const { display } = await LocalNotifications.checkPermissions();
      return display === 'granted' || display === 'denied' ? display : 'prompt';
    }
    if (typeof Notification !== 'undefined') {
      return Notification.permission === 'default' ? 'prompt' : Notification.permission;
    }
  } catch { /* permission status unavailable */ }
  return 'prompt';
}

/** Only called by the explicit permission button. */
export async function requestNotificationPermission(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) return (await LocalNotifications.requestPermissions()).display === 'granted';
    if (typeof Notification !== 'undefined') return await Notification.requestPermission() === 'granted';
  } catch { /* user or OS declined */ }
  return false;
}

/** Preserve old channel opt-outs. Create the quiet replacement only once and respect its OS settings thereafter. */
async function prepareQuietChannel(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  if ((await checkNotificationPermissionState()) !== 'granted' || !(await LocalNotifications.areEnabled()).value) return false;
  const channelState = await LocalNotifications.listChannels().catch((error: unknown) => {
    if ((error as { code?: string } | null)?.code === 'UNAVAILABLE') return undefined;
    throw error;
  });
  if (!channelState) return true; // Android before notification channels
  const { channels } = channelState;
  const legacy = channels.find(channel => channel.id === LEGACY_CHANNEL);
  if (legacy?.importance === 0) return false;
  const current = channels.find(channel => channel.id === NOTIFICATION_CHANNEL_ID);
  if (current) return current.importance !== 0;
  await LocalNotifications.createChannel({
    id: NOTIFICATION_CHANNEL_ID,
    name: 'FinSync reminders',
    description: 'Payment reminders and alerts you enable in FinSync Ji',
    importance: legacy?.importance === 1 ? 1 : 2,
    visibility: 0,
    vibration: false,
    lights: false,
  });
  return true;
}

/** Preserve legacy IDs for migration matching, never for assigning new alarms. */
function legacyHash(key: string): number {
  let hash = 0;
  for (const character of key.split('')) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % 2147483640 + 1;
}

export function isLegacyReminder(notification: Pick<LocalNotificationSchema, 'id' | 'title' | 'extra'>) {
  const { id, title, extra } = notification;
  if (!extra || typeof title !== 'string') return false;
  if (id === 1001) return extra.type === 'daily_expense' && extra.actionType === 'add_expense' && title.startsWith('Daily Expense Check-in');
  if (id === 1002) return extra.type === 'portfolio_daily' && extra.actionType === 'view_portfolio' && title.startsWith('FinSync Portfolio Morning Brief');
  if (id === 1003) return extra.type === 'portfolio_weekly' && extra.actionType === 'view_portfolio' && title.startsWith('FinSync Weekly Portfolio Wrap');
  if (typeof extra.id !== 'string') return false;
  const match = (prefix: string, offset: number, heading: string) =>
    title.startsWith(heading) && id === offset + legacyHash(prefix + extra.id) % 100000;
  if (extra.type === 'pending_debt' && extra.actionType === 'view_debts') return match('debt_due_', 50000, 'Debt Due Reminder:');
  if (extra.type !== 'recurring_sip') return false;
  if (extra.actionType === 'view_loans') return match('loan_', 40000, 'Loan EMI Reminder:');
  return extra.actionType === 'view_recurring' && (
    match('rec_', 20000, 'Upcoming Payment:') || match('sip_', 30000, 'Upcoming SIP:')
  );
}

const ID_START = 1_000_000;
const ID_COUNT = 2_000_000_000;
export function reserveNotificationId(key: string, used: Set<number>): number {
  let id = ID_START + legacyHash(key) % ID_COUNT;
  while (used.has(id)) id = ID_START + (id - ID_START + 1) % ID_COUNT;
  used.add(id);
  return id;
}

type KnownNotification = Pick<LocalNotificationSchema, 'id' | 'title' | 'extra'>;
export function diffPaymentAlarms(desired: ReturnType<typeof planPaymentAlarms>, pending: KnownNotification[], enabled: boolean) {
  const used = new Set(pending.map(item => item.id));
  const owned = pending.filter(item => item.extra?.owner === PAYMENT_ALARM_OWNER);
  const byKey = new Map(owned.map(item => [item.extra.key as string, item]));
  const keep = new Set<number>();
  const schedule: LocalNotificationSchema[] = [];
  for (const alarm of enabled ? desired : []) {
    const { key, expiresAt } = alarm.extra;
    const prior = byKey.get(key);
    const id = prior?.id ?? reserveNotificationId(key, used);
    const at = alarm.schedule.at.getTime();
    keep.add(id);
    if (prior?.extra.at === at && prior.extra.expiresAt === expiresAt) continue;
    schedule.push({ ...alarm, id, channelId: NOTIFICATION_CHANNEL_ID, extra: { ...alarm.extra, at } });
  }
  return {
    schedule,
    cancel: pending.filter(item => isLegacyReminder(item) ||
      (item.extra?.owner === PAYMENT_ALARM_OWNER && !keep.has(item.id))).map(({ id }) => ({ id })),
  };
}

// Serialize schedule, cancellation and immediate posting through one owner.
let nativeWork = Promise.resolve();
function withNativeWork<T>(work: () => Promise<T>): Promise<T> {
  const next = nativeWork.then(work);
  nativeWork = next.then(() => undefined, () => undefined);
  return next;
}

export function syncAllNativeScheduledReminders(data: ReminderData, isCurrent = () => true): Promise<void> {
  if (!Capacitor.isNativePlatform()) return Promise.resolve();
  return withNativeWork(async () => {
    if (!isCurrent()) return;
    const desired = planPaymentAlarms(data, getStoredNotificationSettings(), new Date());
    const [stored, enabled] = await Promise.all([
      LocalNotifications.getPending(),
      desired.length > 0 ? prepareQuietChannel() : Promise.resolve(false),
    ]);
    if (!isCurrent()) return;
    const plan = diffPaymentAlarms(desired, stored.notifications, enabled);
    if (plan.cancel.length) await LocalNotifications.cancel({ notifications: plan.cancel });
    if (!isCurrent() || !enabled || (await checkNotificationPermissionState()) !== 'granted') return;
    // The plugin immediately fires a past 'at' value. Drop anything that became stale while awaiting the bridge.
    const ready = plan.schedule.filter(item => item.extra.at > Date.now());
    if (ready.length) await LocalNotifications.schedule({ notifications: ready });
  }).catch((error: unknown) => console.warn('[Notifications] Payment alarm refresh failed', error));
}

export async function dispatchLocalNotification(params: {
  key: string;
  title: string;
  message: string;
  type: AppNotification['type'];
  actionType?: AppNotification['actionType'];
  accountUid?: string | null;
  system?: boolean;
  canPost?: () => boolean;
  extra?: Record<string, unknown>;
}): Promise<boolean> {
  const { key, title, message, type, actionType, accountUid, system = true, canPost = () => true, extra = {} } = params;
  const historyExtra = { ...extra, key, accountUid: accountUid || undefined };
  const list = getStoredNotifications();
  if (!list.some(item => item.id === key)) {
    saveStoredNotifications([{ id: key, title, message, type, actionType, timestamp: new Date().toISOString(), read: false,
      deliveryStatus: system ? 'created' : 'in_app', extra: historyExtra }, ...list]);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('finsync_notification_history_updated'));
  }
  if (!system || !canPost()) {
    updateHistoryEntry(key, { deliveryStatus: system ? 'dispatch_failed' : 'in_app' });
    return false;
  }
  try {
    if (Capacitor.isNativePlatform()) {
      return await withNativeWork(async () => {
        if (!await prepareQuietChannel()) { updateHistoryEntry(key, { deliveryStatus: 'dispatch_failed' }); return false; }
        const { notifications } = await LocalNotifications.getAll();
        if (notifications.some(item => item.extra?.owner === 'finsync.alert.v3' && item.extra.key === key)) {
          updateHistoryEntry(key, { deliveryStatus: 'system_scheduled' });
          return true;
        }
        const id = reserveNotificationId(key, new Set(notifications.map(item => item.id)));
        if ((await checkNotificationPermissionState()) !== 'granted' || !canPost()) {
          updateHistoryEntry(key, { deliveryStatus: 'dispatch_failed' });
          return false;
        }
        await LocalNotifications.schedule({
          notifications: [{
            id, title, body: 'Open FinSync Ji to view the details.',
            channelId: NOTIFICATION_CHANNEL_ID, isExactNotification: false, silent: true,
            extra: { owner: 'finsync.alert.v3', key, actionType, accountUid: accountUid || undefined, ...extra },
          }],
        });
        updateHistoryEntry(key, { deliveryStatus: 'system_scheduled' });
        return true;
      });
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body: 'Open FinSync Ji to view the details.', tag: key, silent: true });
      updateHistoryEntry(key, { deliveryStatus: 'system_scheduled' });
      return true;
    }
  } catch (error) {
    updateHistoryEntry(key, { deliveryStatus: 'dispatch_failed' });
    console.warn('[Notifications] System alert unavailable', error);
  }
  return false;
}

export function evaluateOfflineReminders(data: ReminderData, now = new Date()): number {
  const { alerts, nextAt } = planActiveReminders(data, getStoredNotificationSettings(), now);
  for (const alert of alerts) {
    if (claimNotification(REMINDER_CLAIMS_KEY, alert.key, 60)) {
      const canPost = () => {
        const settings = getStoredNotificationSettings();
        return alert.type === 'daily_expense' ? settings.dailyExpenseReminder.enabled : settings.portfolioWeeklySummary.enabled;
      };
      void dispatchLocalNotification({ ...alert, accountUid: data.accountUid, canPost });
    }
  }
  return nextAt;
}

export interface AdjustmentReviewNotice {
  accountUid?: string;
  groupId?: string;
  settlementId: string;
  revision?: number;
  version?: string;
  counterpartyName: string;
  amountPaise: number;
  status: 'success' | 'review_required';
  reason?: string;
}

/** Called after the personal ledger write succeeds. Success stays silent. */
export function notifyAutoAdjustmentResult(params: AdjustmentReviewNotice): void {
  if (params.status !== 'review_required') return;
  const key = [params.accountUid ?? 'anonymous', params.groupId ?? 'default', params.settlementId,
    params.revision ?? params.version ?? 1, params.status].join(':');
  if (!claimNotification(REVIEW_CLAIMS_KEY, key, 500)) return;
  const reason = params.reason === 'insufficient_opposing_debt' ? 'there is not enough opposing Individual Debt'
    : params.reason === 'ambiguous_contact' ? 'the Individual Debt contact is ambiguous'
    : 'there is no matching Individual Debt contact';
  void dispatchLocalNotification({
    key: 'settlement-review:' + key, title: 'Settlement review needed',
    message: 'Review the non-cash settlement with ' + params.counterpartyName + ': ' + reason + '.',
    type: 'pending_debt', actionType: 'view_debts',
  });
}
