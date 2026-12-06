export function expenseSyncCursorKey(groupId: string): string {
  return `finsync_group_exp_boundary_${groupId}`;
}

export function resetExpenseSyncCursor(groupId: string): void {
  try {
    globalThis.localStorage?.removeItem(expenseSyncCursorKey(groupId));
  } catch { /* Storage can be unavailable. */ }
}
