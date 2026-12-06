export type DateRange = { from: string; to: string };

export type TimelineFilter = 'all' | 'week' | 'month' | 'year' | 'custom' | `month_${number}_${number}` | `year_${number}`;

const localInputDate = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/** Converts the established timeline choices into the canonical YYYY-MM-DD range. */
export function timelineToDateRange(
  timeline: TimelineFilter,
  customFrom = '',
  customTo = '',
  now = new Date(),
): DateRange {
  if (timeline === 'custom') return { from: customFrom, to: customTo };
  if (timeline === 'all') return { from: '', to: '' };
  const end = localInputDate(now);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (timeline === 'week') start.setDate(start.getDate() - 6);
  if (timeline === 'month') start.setDate(1);
  if (timeline === 'year') {
    start.setMonth(0, 1);
  }
  if (timeline.startsWith('month_')) {
    const [, year, month] = timeline.split('_').map(Number);
    return { from: `${year}-${String(month).padStart(2, '0')}-01`, to: localInputDate(new Date(year, month, 0)) };
  }
  if (timeline.startsWith('year_')) {
    const year = Number(timeline.slice('year_'.length));
    return { from: `${year}-01-01`, to: `${year}-12-31` };
  }
  return { from: localInputDate(start), to: end };
}

export function inDateRange(date: string, range?: DateRange): boolean {
  if (!range?.from && !range?.to) return true;
  return (!range.from || date >= range.from) && (!range.to || date <= range.to);
}

export function stableSort<T>(items: readonly T[], compare: (a: T, b: T) => number): T[] {
  return items.map((item, index) => ({ item, index })).sort((a, b) => compare(a.item, b.item) || a.index - b.index).map(({ item }) => item);
}

export function sortByDateAmount<T extends { date: string; amount: number }>(items: readonly T[], order: 'newest' | 'oldest' | 'highest' | 'lowest'): T[] {
  return stableSort(items, (a, b) => {
    if (order === 'highest' || order === 'lowest') return order === 'highest' ? b.amount - a.amount : a.amount - b.amount;
    const date = b.date.localeCompare(a.date);
    return order === 'newest' ? date : -date;
  });
}

export type GroupHistoryType = 'expense' | 'settlement';
export type GroupHistorySort = 'newest' | 'oldest' | 'highest' | 'lowest';

export interface GroupHistoryItem {
  date: string;
  amount: number;
  type: GroupHistoryType;
  searchText: string;
  memberIds: readonly string[];
}

export interface GroupHistoryFilters {
  query?: string;
  from?: string;
  to?: string;
  memberId?: string;
  type?: GroupHistoryType | 'all';
  sort?: GroupHistorySort;
}

/** Pure local filtering used by both Android and website Group Expenses views. */
export function filterGroupHistory<T extends GroupHistoryItem>(items: readonly T[], filters: GroupHistoryFilters): T[] {
  const query = filters.query?.trim().toLowerCase() || '';
  const type = filters.type || 'all';
  return stableSort(items.filter(item =>
    (!query || item.searchText.toLowerCase().includes(query)) &&
    inDateRange(item.date, { from: filters.from || '', to: filters.to || '' }) &&
    (!filters.memberId || item.memberIds.includes(filters.memberId)) &&
    (type === 'all' || item.type === type)
  ), (a, b) => {
    const order = filters.sort || 'newest';
    if (order === 'highest' || order === 'lowest') return order === 'highest' ? b.amount - a.amount : a.amount - b.amount;
    const date = b.date.localeCompare(a.date);
    return order === 'newest' ? date : -date;
  });
}
