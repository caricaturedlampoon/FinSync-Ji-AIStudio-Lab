import React from 'react';
import { IndividualDebtsView } from '../components/debts/IndividualDebtsView';

/**
 * DebtsLedgerView - Individual Debts and Group Expenses by contact
 */
export const DebtsLedgerView: React.FC = () => {
  return <IndividualDebtsView isModal={false} />;
};
