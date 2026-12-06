import React from 'react';
import { useApp } from '../../context/AppContext';
import { IndividualDebtsView } from './IndividualDebtsView';

/**
 * DebtsModal - Full-screen modal presentation of Individual Debts.
 */
export const DebtsModal: React.FC = () => {
  const { isDebtsModalOpen, setIsDebtsModalOpen } = useApp();

  if (!isDebtsModalOpen) return null;

  return (
    <IndividualDebtsView
      isModal={true}
      onClose={() => setIsDebtsModalOpen(false)}
    />
  );
};
