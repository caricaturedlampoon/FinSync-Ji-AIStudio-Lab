import { useMemo } from 'react';
import { useAppData } from '../context/AppContext';
import { useOptionalGroupExpenseContext } from '../context/GroupExpenseContext';
import { deriveGroupDebtOverviews, getUnifiedDebtTotals, mergeDebtLedgerContacts } from '../utils/groupDebtSummary';
import type { DerivedGroupLedgerInput } from '../utils/groupDebtSummary';

const NO_GROUPS: DerivedGroupLedgerInput[] = [];

export function useUnifiedDebtLedger() {
  const { debts, transactions } = useAppData();
  const groupInputs = useOptionalGroupExpenseContext()?.debtGroupInputs;
  const inputs = groupInputs?.inputs ?? NO_GROUPS;
  const contacts = useMemo(() => mergeDebtLedgerContacts(debts, transactions, deriveGroupDebtOverviews(inputs, debts)),
    [debts, transactions, inputs]);
  const totals = useMemo(() => getUnifiedDebtTotals(contacts), [contacts]);
  return { inputs, contacts, ...totals };
}
