import { useState } from 'react';
import { ChevronRight, Wallet } from 'lucide-react';
import type { Account } from '../../types';
import { formatINR } from '../../utils/formatters';
import { AccountAvatar } from '../common/AccountAvatar';
import { AccountSelectFullScreenModal } from '../common/AccountSelectFullScreenModal';

interface SettlementAccountFieldProps {
  accounts: readonly Account[];
  accountId: string;
  label: string;
  disabled?: boolean;
  onChange: (accountId: string) => void;
  allowLedgerOnly?: boolean;
  allowSystemDebtAccount?: boolean;
}

export function SettlementAccountField({
  accounts, accountId, label, disabled, onChange, allowLedgerOnly, allowSystemDebtAccount,
}: SettlementAccountFieldProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const selected = accounts.find(account => account.id === accountId);
  const unavailable = Boolean(accountId && !selected);

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{label}</span>
        {allowLedgerOnly && accountId && (
          <button type="button" disabled={disabled} onClick={() => onChange('')} className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            Use Group Ledger Only
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label={selected ? `${label}, ${selected.name}` : `${label}, choose account`}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          setPickerOpen(true);
        }}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-bold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
      >
        {selected ? <AccountAvatar account={selected} size="sm" /> : <Wallet className="h-4 w-4 shrink-0 text-slate-500" />}
        <span className="min-w-0 flex-1 truncate">
          {selected?.name ?? (unavailable ? 'Account unavailable' : allowLedgerOnly ? 'Group ledger only' : 'Choose an account')}
        </span>
        {selected && <span className="shrink-0 tabular-nums">{formatINR(selected.balance)}</span>}
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
      </button>
      {unavailable && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">Choose another account to continue.</p>}
      <AccountSelectFullScreenModal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        selectedAccountId={accountId}
        title={label}
        accounts={accounts}
        allowSystemDebtAccount={allowSystemDebtAccount}
        onSelect={account => onChange(account.id)}
      />
    </div>
  );
}
