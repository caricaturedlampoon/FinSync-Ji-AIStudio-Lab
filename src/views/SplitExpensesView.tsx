import React from 'react';
import { GroupSplitView } from '../components/debts/GroupSplitView';

/**
 * SplitExpensesView - Shared Group Expenses, Bills & Settlements
 */
export const SplitExpensesView: React.FC = () => {
  return <GroupSplitView isModal={false} />;
};
