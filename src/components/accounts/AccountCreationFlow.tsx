import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CreditCard, Landmark, Plus, Wallet, X } from 'lucide-react';
import { AccountModal } from './AccountModal';
import { AccountAvatar } from '../common/AccountAvatar';
import { SUGGESTED_ACCOUNT_TEMPLATES, SuggestedAccountTemplate } from '../../constants/accountTemplates';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

type FlowStage = 'choice' | 'suggested' | 'editor';

interface AccountCreationFlowProps {
  isOpen: boolean;
  onClose: () => void;
}

const templateDraft = (template: SuggestedAccountTemplate) => ({
  name: template.name,
  type: template.type,
  icon: template.icon,
  color: template.color,
  initialBalance: 0,
  ...(template.defaultLimit ? { creditLimit: template.defaultLimit } : {}),
});

export const AccountCreationFlow: React.FC<AccountCreationFlowProps> = ({ isOpen, onClose }) => {
  const [stage, setStage] = useState<FlowStage>('choice');
  const [editorReturnStage, setEditorReturnStage] = useState<'choice' | 'suggested'>('choice');
  const [draft, setDraft] = useState<Partial<import('../../types').Account>>();

  useEffect(() => {
    if (isOpen) setStage('choice');
  }, [isOpen]);

  useRegisterOverlay(
    isOpen && stage !== 'editor',
    'account_creation_flow',
    stage === 'suggested' ? 'Suggested Accounts' : 'Add Account',
    () => {
      if (stage === 'suggested') setStage('choice');
      else onClose();
    },
  );

  if (!isOpen) return null;

  const openEditor = (nextDraft: Partial<import('../../types').Account>, returnStage: 'choice' | 'suggested') => {
    setDraft(nextDraft);
    setEditorReturnStage(returnStage);
    setStage('editor');
  };

  const iconForGroup = (group: SuggestedAccountTemplate['group']) =>
    group === 'bank' ? Landmark : group === 'credit' ? CreditCard : Wallet;

  return (
    <>
      {stage === 'choice' && createPortal(
        <div className="fixed inset-0 z-[280] bg-slate-50 dark:bg-slate-950 flex flex-col overscroll-contain">
          <header className="flex items-center justify-between px-4 sm:px-8 py-3.5 pt-safe border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 shrink-0">
            <div className="flex items-center gap-3">
              <button type="button" onClick={onClose} className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Back">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">Add Account</h2>
            </div>
            <button type="button" onClick={onClose} className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close">
              <X className="w-5 h-5" />
            </button>
          </header>
          <main className="flex-1 overflow-y-auto px-4 py-8 sm:px-8">
            <div className="max-w-xl mx-auto space-y-4">
              <div>
                <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">How do you want to add it?</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Choose a starting point. You can edit every supported field before saving.</p>
              </div>
              <button type="button" onClick={() => openEditor({}, 'choice')} className="w-full p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-left hover:border-emerald-500/60 transition-colors">
                <span className="flex items-center gap-3">
                  <span className="w-11 h-11 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center"><Plus className="w-5 h-5" /></span>
                  <span><strong className="block text-sm text-slate-900 dark:text-white">Add Custom Account</strong><span className="block text-xs text-slate-500 mt-1">Start with a blank account form.</span></span>
                </span>
              </button>
              <button type="button" onClick={() => setStage('suggested')} className="w-full p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-left hover:border-blue-500/60 transition-colors">
                <span className="flex items-center gap-3">
                  <span className="w-11 h-11 rounded-xl bg-blue-500/10 text-blue-600 flex items-center justify-center"><Landmark className="w-5 h-5" /></span>
                  <span><strong className="block text-sm text-slate-900 dark:text-white">Add Suggested Account</strong><span className="block text-xs text-slate-500 mt-1">Pick a common bank or credit-card template.</span></span>
                </span>
              </button>
            </div>
          </main>
        </div>,
        document.body,
      )}

      {stage === 'suggested' && createPortal(
        <div className="fixed inset-0 z-[280] bg-slate-50 dark:bg-slate-950 flex flex-col overscroll-contain">
          <header className="flex items-center justify-between px-4 sm:px-8 py-3.5 pt-safe border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 shrink-0">
            <div className="flex items-center gap-3"><button type="button" onClick={() => setStage('choice')} className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Back"><ArrowLeft className="w-5 h-5" /></button><h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">Suggested Accounts</h2></div>
            <button type="button" onClick={onClose} className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close"><X className="w-5 h-5" /></button>
          </header>
          <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
            <div className="max-w-2xl mx-auto space-y-6">
              {(['bank', 'credit'] as const).map((group) => {
                const templates = SUGGESTED_ACCOUNT_TEMPLATES.filter((template) => template.group === group);
                const GroupIcon = iconForGroup(group);
                return <section key={group} className="space-y-2"><h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-slate-500"><GroupIcon className="w-4 h-4" />{group === 'bank' ? 'Banks' : 'Credit Cards'}</h3><div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{templates.map((template) => <button key={template.id} type="button" onClick={() => openEditor(templateDraft(template), 'suggested')} className="flex items-center gap-3 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-left hover:border-emerald-500/60 transition-colors"><AccountAvatar name={template.name} type={template.type} icon={template.icon} color={template.color} size="md" /><span className="min-w-0"><strong className="block text-sm text-slate-900 dark:text-white truncate">{template.name}</strong><span className="text-[11px] text-slate-500">Prefilled editable form</span></span></button>)}</div></section>;
              })}
            </div>
          </main>
        </div>,
        document.body,
      )}

      <AccountModal
        isOpen={stage === 'editor'}
        initialDraft={draft}
        onClose={() => setStage(editorReturnStage)}
        onSaved={() => {
          setStage('choice');
          setDraft(undefined);
          onClose();
        }}
      />
    </>
  );
};
