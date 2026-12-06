import type { Transaction } from '../../types';
import { parseDate, toInputDate } from '../../utils/formatters';

export type DayWiseTrendMode = 'expense' | 'income';
export type DayWiseTrendTimeline = 'week' | 'month' | 'year' | 'all' | 'custom';

export interface DayWiseTrendPoint {
  date: string;
  label: string;
  weekday: string;
  amount: number;
  isPeak: boolean;
}

export interface DayWiseTrendAnalysis {
  dayWiseTrendData: DayWiseTrendPoint[];
  peakDay: { label: string; amount: number } | null;
}

function roundChartAmount(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Builds the rendered Day-wise Trends dataset from the already date/account-filtered period.
 * Transaction type and isBalanceAdjustment are the canonical accounting classifications.
 */
export function buildDayWiseTrendAnalysis(
  currentPeriodTransactions: readonly Transaction[],
  mode: DayWiseTrendMode,
  timeline: DayWiseTrendTimeline,
): DayWiseTrendAnalysis {
  const eligibleTransactions = currentPeriodTransactions.filter(
    (tx) => tx.type === mode && !tx.isBalanceAdjustment && Boolean(tx.date),
  );
  let maxAmount = 0;

  if (timeline === 'year' || timeline === 'all') {
    const monthBuckets = new Map<string, { label: string; amount: number }>();
    eligibleTransactions.forEach((tx) => {
      const dateKey = toInputDate(tx.date);
      const monthKey = dateKey.slice(0, 7);
      if (!monthKey) return;
      const existing = monthBuckets.get(monthKey);
      if (existing) {
        existing.amount += tx.amount;
        return;
      }
      const date = parseDate(dateKey);
      const label = timeline === 'year'
        ? date.toLocaleDateString('en-IN', { month: 'short' })
        : date.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
      monthBuckets.set(monthKey, { label, amount: tx.amount });
    });

    const dayWiseTrendData = Array.from(monthBuckets.entries())
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([monthKey, bucket]) => {
        const amount = roundChartAmount(bucket.amount);
        if (amount > maxAmount) maxAmount = amount;
        return { date: monthKey, label: bucket.label, weekday: '', amount, isPeak: false };
      });
    const peakPoint = dayWiseTrendData.find((point) => point.amount === maxAmount);
    if (peakPoint) peakPoint.isPeak = true;
    return {
      dayWiseTrendData,
      peakDay: peakPoint ? { label: peakPoint.label, amount: peakPoint.amount } : null,
    };
  }

  const dailyBuckets: Record<string, number> = {};
  eligibleTransactions.forEach((tx) => {
    const dateKey = toInputDate(tx.date);
    dailyBuckets[dateKey] = (dailyBuckets[dateKey] || 0) + tx.amount;
  });

  const dayWiseTrendData = Object.entries(dailyBuckets)
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([dateKey, rawAmount]) => {
      const amount = roundChartAmount(rawAmount);
      if (amount > maxAmount) maxAmount = amount;
      const date = parseDate(dateKey);
      return {
        date: dateKey,
        label: date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
        weekday: date.toLocaleDateString('en-IN', { weekday: 'short' }),
        amount,
        isPeak: false,
      };
    });

  const peakPoint = dayWiseTrendData.find((point) => point.amount === maxAmount);
  if (peakPoint) peakPoint.isPeak = true;
  return {
    dayWiseTrendData,
    peakDay: peakPoint ? { label: peakPoint.label, amount: peakPoint.amount } : null,
  };
}
