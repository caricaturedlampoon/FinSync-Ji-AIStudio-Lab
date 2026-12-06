import React, { useState, useEffect } from 'react';
import { useAppActions, useAppData } from '../../context/AppContext';
import {
  NotificationSettings,
  AppNotification,
} from '../../types';
import {
  getStoredNotificationSettings,
  saveNotificationSettings,
  getStoredNotifications,
  saveStoredNotifications,
  requestNotificationPermission,
  checkNotificationPermissionState,
  dispatchLocalNotification,
  NOTIFICATION_SETTINGS_CHANGED,
} from '../../services/offlineNotificationEngine';
import {
  getGroupExpenseNotificationPreferences,
  setGroupExpenseNotificationsEnabled,
  queueGroupNotificationNavigation,
} from '../../services/groupExpenseNotifications';
import { fileService } from '../../services/fileService';
import { formatDateTimeHHMM } from '../../utils/formatters';
import {
  Bell,
  X,
  Clock,
  Settings,
  Trash2,
  ChevronRight,
} from 'lucide-react';

const preferenceInput = 'rounded-lg border border-slate-300 bg-white px-2 py-1 text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white';

function PreferenceToggle({ label, checked, onChange }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm font-bold text-slate-900 dark:text-white">
      {label}
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)}
        className="h-5 w-5 shrink-0 accent-emerald-700" />
    </label>
  );
}

interface NotificationManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const NotificationManagerModal: React.FC<NotificationManagerModalProps> = ({
  isOpen,
  onClose,
}) => {
  const { googleUser } = useAppData();
  const {
    openTransactionModal,
    setActiveTab,
    setIsDebtsModalOpen,
    setIsRecurringModalOpen,
    setIsLoansModalOpen,
    showToast,
    clearModalOpenedFromTools,
    setIsExtendedToolsOpen,
    openBudgetModal,
    openCalendarModal,
  } = useAppActions();

  const [activeTab, setActiveTabLocal] = useState<'settings' | 'history'>('settings');
  const [settings, setSettingsLocal] = useState<NotificationSettings>(getStoredNotificationSettings);
  const [notifications, setNotifications] = useState<AppNotification[]>(getStoredNotifications);
  const [permissionState, setPermissionState] = useState<'granted' | 'denied' | 'prompt'>('prompt');
  const [groupExpenseNotificationsEnabled, setGroupExpenseNotificationsEnabledLocal] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    setSettingsLocal(getStoredNotificationSettings());
    setNotifications(getStoredNotifications());
    setGroupExpenseNotificationsEnabledLocal(getGroupExpenseNotificationPreferences(googleUser?.uid).enabled);
    const refresh = () => { void checkNotificationPermissionState().then(setPermissionState); };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [isOpen, googleUser?.uid]);

  // Listen for real-time notification events to update in-app notification history
  useEffect(() => {
    const handleNew = () => {
      try {
        setNotifications(getStoredNotifications());
      } catch {}
    };
    window.addEventListener('finsync_notification_history_updated', handleNew);
    return () => {
      window.removeEventListener('finsync_notification_history_updated', handleNew);
    };
  }, []);

  const handleUpdateSettings = (newSettings: NotificationSettings) => {
    try {
      saveNotificationSettings(newSettings);
      setSettingsLocal(newSettings);
    } catch {
      showToast('Error saving settings', 'error');
    }
  };

  const updatePreference = <K extends keyof NotificationSettings,>(
    key: K, changes: Partial<NonNullable<NotificationSettings[K]>>,
  ) => handleUpdateSettings({ ...settings, [key]: { ...settings[key], ...changes } });

  const handleRequestPermission = async () => {
    try {
      const granted = await requestNotificationPermission();
      const state = await checkNotificationPermissionState();
      setPermissionState(state);
      if (granted) {
        window.dispatchEvent(new Event(NOTIFICATION_SETTINGS_CHANGED));
        showToast('System notifications enabled successfully!', 'success');
      } else {
        showToast('System notifications are off. In-app alerts are still available.', 'info');
      }
    } catch {
      showToast('System notifications are off. In-app alerts are still available.', 'info');
    }
  };

  const handleTestNotification = async () => {
    const sent = await dispatchLocalNotification({
      key: 'notification-manager-test',
      title: 'FinSync notification test',
      message: 'This is a local FinSync test alert.',
      type: 'budget_alert',
      actionType: 'view_budget',
    });
    showToast(sent ? 'Test notification scheduled.' : 'Test notification was not scheduled.', sent ? 'success' : 'info');
    setNotifications(getStoredNotifications());
  };

  const handleMarkAllRead = () => {
    const updated = notifications.map((n) => ({ ...n, read: true }));
    setNotifications(updated);
    saveStoredNotifications(updated);
    showToast('All notifications marked as read', 'info');
  };

  const handleClearHistory = () => {
    setNotifications([]);
    saveStoredNotifications([]);
    showToast('Notification log cleared', 'info');
  };

  const handleActionClick = (item: AppNotification) => {
    if (!item.read) {
      const updated = notifications.map(current => current.id === item.id ? { ...current, read: true } : current);
      setNotifications(updated);
      saveStoredNotifications(updated);
    }
    clearModalOpenedFromTools();
    setIsExtendedToolsOpen(false);
    onClose();
    if (item.actionType === 'view_report' || item.type === 'report_downloaded') {
      const extra = item.extra;
      fileService.openOrViewFile(extra?.fileUri, extra?.filename, extra?.mimeType, extra?.blobUrl);
      return;
    }
    const actionType = item.actionType;
    if (actionType === 'add_expense') {
      openTransactionModal('expense');
    } else if (actionType === 'view_portfolio') {
      setActiveTab('investments');
    } else if (actionType === 'view_debts') {
      setIsDebtsModalOpen(true);
    } else if (actionType === 'view_recurring') {
      setIsRecurringModalOpen(true);
    } else if (actionType === 'view_loans') {
      setIsLoansModalOpen(true);
    } else if (actionType === 'view_analytics') {
      setActiveTab('analytics');
    } else if (actionType === 'view_budget' || item.type === 'budget_alert') {
      openBudgetModal();
    } else if (actionType === 'view_calendar') {
      openCalendarModal();
    } else if (actionType === 'view_group' && item.extra?.groupId && googleUser?.uid) {
      queueGroupNotificationNavigation(googleUser.uid, item.extra.groupId, Array.isArray(item.extra.expenseIds) ? item.extra.expenseIds : []);
      setActiveTab('split_expenses');
    }
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div
      className={`fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col w-full h-full overflow-hidden animate-in fade-in duration-200 ${
        isOpen ? '' : 'hidden pointer-events-none'
      }`}
      aria-hidden={!isOpen || undefined}
    >
      {/* Top App Bar with safe area padding */}
      <header className="px-4 sm:px-6 pt-safe pb-3.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between shrink-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-2xs">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Bell className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                Local Notification Engine
              </h1>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                100% Offline
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Scheduled reminders, portfolio alerts & spending triggers without cloud servers
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          title="Close Notifications"
        >
          <X className="w-5 h-5" />
        </button>
      </header>

      {/* Tab Switcher */}
      <div className="flex border-b border-slate-200/80 dark:border-slate-800 px-4 sm:px-6 shrink-0 bg-white dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setActiveTabLocal('settings')}
          className={`py-3 px-4 text-xs font-bold border-b-2 flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'settings'
              ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
          }`}
        >
          <Settings className="w-4 h-4" />
          <span>Reminder Settings & Toggles</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTabLocal('history')}
          className={`py-3 px-4 text-xs font-bold border-b-2 flex items-center gap-2 transition-all cursor-pointer ${
            activeTab === 'history'
              ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>Alert Tray & Log</span>
          {unreadCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-rose-500 text-white leading-none">
              {unreadCount}
            </span>
          )}
        </button>
      </div>

      {/* Body Content */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
        <div className="max-w-4xl mx-auto space-y-5">
          {activeTab === 'settings' ? (
             <div className="space-y-4">
              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                 <div className="flex flex-wrap items-center justify-between gap-2">
                   <h2 className="text-sm font-bold text-slate-900 dark:text-white">Local notifications</h2>
                   <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">Push: not used</span>
                 </div>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  {permissionState === 'granted'
                     ? 'Android permission is enabled for the quiet FinSync reminders channel.'
                    : permissionState === 'denied'
                       ? 'Android permission is blocked. Enable FinSync notifications in device settings.'
                       : 'Choose reminders below, then enable their on-device alerts when ready.'}
                </p>
                {permissionState === 'prompt' && (
                  <button type="button" className="mt-3 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white"
                    onClick={handleRequestPermission}>
                     Enable local notifications
                  </button>
                )}
                 <div className="mt-3 flex flex-wrap items-center gap-2">
                   <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Permission: {permissionState}</span>
                   <button type="button" className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                     onClick={handleTestNotification}>
                     Send test notification
                   </button>
                 </div>
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <PreferenceToggle label="Group expense notifications" checked={groupExpenseNotificationsEnabled}
                  onChange={enabled => {
                    if (!googleUser?.uid) {
                      showToast('Sign in to configure group expense notifications', 'info');
                      return;
                    }
                    setGroupExpenseNotificationsEnabled(googleUser?.uid, enabled);
                    setGroupExpenseNotificationsEnabledLocal(enabled);
                  }} />
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Quiet on-device alerts when another member adds a new expense. Group notifications are never push notifications.
                </p>
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <PreferenceToggle label="Daily expense check-in" checked={settings.dailyExpenseReminder.enabled}
                  onChange={enabled => updatePreference('dailyExpenseReminder', { enabled })} />
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Checks for unlogged expenses while FinSync is open.
                </p>
                {settings.dailyExpenseReminder.enabled && (
                  <label className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    Reminder time
                    <input type="time" value={settings.dailyExpenseReminder.time} className={preferenceInput}
                      onChange={event => event.target.value && updatePreference('dailyExpenseReminder', { time: event.target.value })} />
                  </label>
                )}
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <PreferenceToggle label="Weekly portfolio summary" checked={settings.portfolioWeeklySummary.enabled}
                  onChange={enabled => updatePreference('portfolioWeeklySummary', { enabled })} />
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Uses the holdings on your device while FinSync is open.
                </p>
                {settings.portfolioWeeklySummary.enabled && (
                  <div className="mt-3 flex flex-wrap gap-3 text-xs">
                    <label className="flex flex-wrap items-center gap-2">
                      Day
                      <select className={preferenceInput} value={settings.portfolioWeeklySummary.dayOfWeek}
                        onChange={event => updatePreference('portfolioWeeklySummary', { dayOfWeek: Number(event.target.value) })}>
                        {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => (
                          <option key={day} value={index}>{day}</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-wrap items-center gap-2">
                      Time
                      <input type="time" value={settings.portfolioWeeklySummary.time} className={preferenceInput}
                        onChange={event => event.target.value && updatePreference('portfolioWeeklySummary', { time: event.target.value })} />
                    </label>
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <PreferenceToggle label="Recurring payments and SIPs" checked={settings.recurringSipReminders.enabled}
                  onChange={enabled => updatePreference('recurringSipReminders', { enabled })} />
                {settings.recurringSipReminders.enabled && (
                  <label className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    Remind me at 9 am
                    <select className={preferenceInput} value={settings.recurringSipReminders.advanceHours === 0 ? 0 : 24}
                      onChange={event => updatePreference('recurringSipReminders', { advanceHours: Number(event.target.value) })}>
                      <option value={24}>The day before</option>
                      <option value={0}>On the due date</option>
                    </select>
                  </label>
                )}
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                  Loan EMI reminders are scheduled the day before an unpaid payment.
                </p>
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <PreferenceToggle label="Debt due dates" checked={settings.pendingDebtAlerts.enabled}
                  onChange={enabled => updatePreference('pendingDebtAlerts', { enabled })} />
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Remind me the day before an explicit due date when a balance is still outstanding.
                </p>
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <PreferenceToggle label="Budget limit alerts" checked={settings.budgetLimitAlerts?.enabled === true}
                  onChange={enabled => handleUpdateSettings({ ...settings, budgetLimitAlerts: { enabled } })} />
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Send a quiet notification when a budget reaches its monthly limit. Warnings at 80% appear in History.
                </p>
              </section>
            </div>
          ) : (
            /* History & Alert Tray */
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-1">
                <span className="text-xs font-bold text-slate-500">
                  {notifications.length} Total Alerts in Device Memory
                </span>
                <div className="flex items-center gap-2">
                  {notifications.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleMarkAllRead}
                        className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        Mark All Read
                      </button>
                      <span className="text-slate-300 dark:text-slate-700">•</span>
                      <button
                        type="button"
                        onClick={handleClearHistory}
                        className="text-xs font-semibold text-rose-500 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Clear Log</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {notifications.length === 0 ? (
                <div className="p-12 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 space-y-2">
                  <Bell className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                    No Notifications Triggered Yet
                  </p>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto">
                    Budget warnings, check-ins and other alerts created in FinSync will appear here.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {notifications.map((item) => (
                    <div
                      key={item.id}
                      className={`p-3.5 rounded-2xl border transition-all ${
                        item.read
                          ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                          : 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/60 shadow-xs'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-900 dark:text-white">
                              {item.title}
                            </span>
                            {!item.read && (
                              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            )}
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                            {item.message}
                          </p>
                          <span className="text-[10px] text-slate-400 mt-1.5 block">
                             {formatDateTimeHHMM(item.timestamp)}
                             {' · '}
                             {item.deliveryStatus === 'opened' ? 'Opened' :
                               item.deliveryStatus === 'system_scheduled' ? 'System scheduled' :
                               item.deliveryStatus === 'dispatch_failed' ? 'Dispatch failed' :
                               item.deliveryStatus === 'in_app' ? 'In-app' : 'Local record'}
                          </span>
                        </div>

                        {item.actionType && (
                          <button
                            type="button"
                            onClick={() => handleActionClick(item)}
                            className="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0 flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            <span>{item.actionType === 'view_report' ? 'View' : 'Open'}</span>
                            <ChevronRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Full Screen Footer with safe area */}
      <footer className="px-4 sm:px-6 pt-3 pb-safe border-t border-slate-200/80 dark:border-slate-800 flex justify-end shrink-0 bg-white dark:bg-slate-900">
        <button
          type="button"
          onClick={onClose}
          className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-bold cursor-pointer transition-colors active:scale-95 shadow-sm"
        >
          Done
        </button>
      </footer>
    </div>
  );
};
