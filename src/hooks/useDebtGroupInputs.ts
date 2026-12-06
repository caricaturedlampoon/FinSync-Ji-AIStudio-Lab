import { useEffect, useRef, useState } from 'react';
import { getGlobalGroupRepository } from '../groupExpenseRepository/indexedDbRepository';
import { readGroupAccountingPages } from '../utils/groupAccountingProjection';
import type { DerivedGroupLedgerInput } from '../utils/groupDebtSummary';
import { createLatestRefresh, getGroupViewerMember, groupToUi, readGroupExpenseUi } from './groupExpenseUiRepository';

const EMPTY: DerivedGroupLedgerInput[] = [];

export function useDebtGroupInputs(uid: string, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<{ uid: string; inputs: DerivedGroupLedgerInput[] }>();
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (!enabled) return;
    const repo = getGlobalGroupRepository();
    const accountKey = uid === 'user_me' ? 'local:user_me' : `account:${uid}`;
    const loader = createLatestRefresh(async () => {
      const results: DerivedGroupLedgerInput[] = [];
      for (const row of await readGroupAccountingPages(page => repo.listGroups(page))) {
        const group = groupToUi(row);
        if (group.isDeleted || group.isTerminal || (group.deletionStatus && group.deletionStatus !== 'active')) continue;
        const view = await readGroupExpenseUi(repo, group.id, { accountKey });
        if (!view.group || view.group.isTerminal) continue;
        const self = getGroupViewerMember(view.group, view.members, uid);
        if (!self || view.group.departedMemberUIDs?.includes(uid) || view.group.cloudDeletedMemberUIDs?.includes(uid)) continue;
        results.push({ group: view.group, members: view.members, expenses: view.expenses, settlements: view.settlements, selfMemberId: self.memberId });
      }
      return results;
    }, inputs => setSnapshot({ uid, inputs }), error => console.warn('[Debt group balances]', error));
    refresh.current = loader.schedule;
    const unsubscribe = repo.subscribeAll(change => {
      if (['group', 'member', 'expense', 'settlement'].includes(change.entityKind)) loader.schedule();
    });
    loader.schedule();
    return () => { unsubscribe(); loader.stop(); refresh.current = () => {}; };
  }, [uid, enabled]);
  return { inputs: enabled && snapshot?.uid === uid ? snapshot.inputs : EMPTY, refresh };
}
