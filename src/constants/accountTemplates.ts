import type { AccountType } from '../types';

export type SuggestedAccountGroup = 'bank' | 'cash' | 'credit';

export interface SuggestedAccountTemplate {
  id: string;
  group: SuggestedAccountGroup;
  name: string;
  type: Extract<Exclude<AccountType, 'demat' | 'debt'>, 'bank' | 'cash' | 'credit'>;
  icon: string;
  color: string;
  defaultLimit?: number;
}

export const SUGGESTED_ACCOUNT_TEMPLATES: SuggestedAccountTemplate[] = [
  { id: 'sbi', group: 'bank', name: 'SBI Bank', type: 'bank', icon: 'Landmark', color: '#0ea5e9' },
  { id: 'hdfc', group: 'bank', name: 'HDFC Bank', type: 'bank', icon: 'Landmark', color: '#1d4ed8' },
  { id: 'icici', group: 'bank', name: 'ICICI Bank', type: 'bank', icon: 'Landmark', color: '#ea580c' },
  { id: 'axis', group: 'bank', name: 'Axis Bank', type: 'bank', icon: 'Landmark', color: '#e11d48' },
  { id: 'kotak', group: 'bank', name: 'Kotak Mahindra Bank', type: 'bank', icon: 'Landmark', color: '#dc2626' },
  { id: 'pnb', group: 'bank', name: 'Punjab National Bank', type: 'bank', icon: 'Landmark', color: '#b91c1c' },
  { id: 'amazon_pay_icici', group: 'credit', name: 'Amazon Pay ICICI Credit Card', type: 'credit', icon: 'CreditCard', color: '#b91c1c' },
  { id: 'flipkart_axis', group: 'credit', name: 'Flipkart Axis Credit Card', type: 'credit', icon: 'CreditCard', color: '#be123c', defaultLimit: 100000 },
  { id: 'axis_rupay', group: 'credit', name: 'Axis RuPay Credit Card', type: 'credit', icon: 'CreditCard', color: '#e11d48' },
  { id: 'generic_credit', group: 'credit', name: 'Other Credit Card', type: 'credit', icon: 'CreditCard', color: '#7c3aed' },
  { id: 'custom_credit', group: 'credit', name: 'Custom Credit Card', type: 'credit', icon: 'CreditCard', color: '#4338ca' },
  { id: 'cash', group: 'cash', name: 'Cash Wallet', type: 'cash', icon: 'Wallet', color: '#059669' },
];

export const getSuggestedAccountTemplate = (id: string) =>
  SUGGESTED_ACCOUNT_TEMPLATES.find((template) => template.id === id);
