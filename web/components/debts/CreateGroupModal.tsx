import React, { useState } from 'react';
import { useSplitWeb, useRegisterWebOverlay } from '../../context/SplitWebContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import {
  X,
  ArrowLeft,
  Users,
  Check,
  UserPlus,
  Plus,
} from 'lucide-react';

interface CreateGroupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGroupCreated: (newGroupId: string) => void;
}

interface PendingDraftMember {
  id: string;
  displayName: string;
  phone?: string;
}

const PRESET_COLORS = [
  '#059669',
  '#0d9488',
  '#2563eb',
  '#7c3aed',
  '#db2777',
  '#ea580c',
];

export const CreateGroupModal: React.FC<CreateGroupModalProps> = ({
  isOpen,
  onClose,
  onGroupCreated,
}) => {
  useRegisterWebOverlay(isOpen, 'create_group_modal', 'Create Group', onClose);

  const { showToast } = useSplitWeb();
  const { createGroup, addMemberToGroup, groupUser } = useGroupExpenseContext();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [avatarColor, setAvatarColor] = useState(PRESET_COLORS[0]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [draftMembers, setDraftMembers] = useState<PendingDraftMember[]>([]);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberPhone, setNewMemberPhone] = useState('');

  const isSubmittingRef = React.useRef(false);
  const nameInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setName('');
      setDescription('');
      setDraftMembers([]);
      setAvatarColor(PRESET_COLORS[0]);
      setNewMemberName('');
      setNewMemberPhone('');
      setIsSubmitting(false);
      isSubmittingRef.current = false;
    }
  }, [isOpen]);

  const handleAddDraftMember = () => {
    const trimmed = newMemberName.trim();
    if (!trimmed) return;
    if (draftMembers.some((m) => m.displayName.toLowerCase() === trimmed.toLowerCase())) {
      showToast(`"${trimmed}" is already added`, 'info');
      return;
    }
    setDraftMembers((prev) => [
      ...prev,
      {
        id: `m_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        displayName: trimmed,
        phone: newMemberPhone.trim() || undefined,
      },
    ]);
    setNewMemberName('');
    setNewMemberPhone('');
  };

  const handleRemoveDraftMember = (id: string) => {
    setDraftMembers((prev) => prev.filter((m) => m.id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      showToast('Please enter a group name', 'error');
      nameInputRef.current?.focus();
      return;
    }
    if (isSubmittingRef.current || isSubmitting) return;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const result = await createGroup(
        name.trim(),
        description.trim() || undefined,
        avatarColor
      );

      const resObj = typeof result === 'string' ? { groupId: result, status: 'synced' } : result;

      if (resObj && resObj.groupId && draftMembers.length > 0) {
        for (const member of draftMembers) {
          await addMemberToGroup(resObj.groupId, {
            memberId: member.id,
            uid: null,
            displayName: member.displayName,
            phone: member.phone,
            role: 'member',
            status: 'pending',
            joinedAt: Date.now(),
          });
        }
      }

      setName('');
      setDescription('');
      setDraftMembers([]);
      onClose();
      if (resObj && resObj.groupId) {
        if (resObj.status === 'synced') {
          showToast('Group created and synced to cloud.', 'success');
        } else {
          showToast('Group saved locally on this device.', 'info');
        }
        onGroupCreated(resObj.groupId);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to create group', 'error');
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const selfLabel = groupUser?.displayName ? `You (${groupUser.displayName})` : 'You';

  return (
    <div className="fixed inset-0 z-60 bg-white dark:bg-slate-900 flex flex-col h-[100dvh] w-full overflow-hidden isolate animate-in slide-in-from-bottom duration-200">
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col h-full overflow-hidden">
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 pt-safe border-b border-slate-100 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center text-white font-bold"
              style={{ backgroundColor: avatarColor }}
            >
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">Create Expense Group</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Track trips, shared flats, or event expenses</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1.5 transition-colors"
            >
              {isSubmitting && <div className="w-3.5 h-3.5 rounded-full border-2 border-white border-t-transparent animate-spin" />}
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>{isSubmitting ? 'Creating...' : 'Create'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-5 pb-safe pb-36">
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                Group Name *
              </label>
              <input
                ref={nameInputRef}
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Goa Trip 2026, Flat 402, Family Dinner"
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                Description (Optional)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="e.g. Shared stay, travel, and meals"
                className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                Group Color Theme
              </label>
              <div className="flex items-center gap-2">
                {PRESET_COLORS.map((col) => (
                  <button
                    key={col}
                    type="button"
                    onClick={() => setAvatarColor(col)}
                    className={`w-7 h-7 rounded-xl transition-transform cursor-pointer flex items-center justify-center ${
                      avatarColor === col ? 'ring-2 ring-offset-2 ring-emerald-500 scale-110' : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: col }}
                    aria-label={`Select color ${col}`}
                  >
                    {avatarColor === col && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                <UserPlus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Group Members ({draftMembers.length + 1})</span>
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Others can also join later via secret link
              </span>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700/80 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddDraftMember();
                    }
                  }}
                  placeholder="Member name (e.g. Aarav)"
                  className="px-3 py-2 bg-white dark:bg-slate-900 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 focus:outline-hidden focus:border-emerald-500"
                />
                <div className="flex gap-2">
                  <input
                    type="tel"
                    value={newMemberPhone}
                    onChange={(e) => setNewMemberPhone(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddDraftMember();
                      }
                    }}
                    placeholder="Phone (optional)"
                    className="flex-1 px-3 py-2 bg-white dark:bg-slate-900 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 focus:outline-hidden focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={handleAddDraftMember}
                    disabled={!newMemberName.trim()}
                    className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                <span className="px-3 py-1.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-bold text-xs flex items-center gap-1.5 border border-emerald-500/20">
                  <Check className="w-3.5 h-3.5" />
                  <span>{selfLabel}</span>
                </span>

                {draftMembers.map((member) => (
                  <span
                    key={member.id}
                    className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <span>{member.displayName}</span>
                    {member.phone && <span className="text-[10px] text-slate-400">· {member.phone}</span>}
                    <button
                      type="button"
                      onClick={() => handleRemoveDraftMember(member.id)}
                      className="text-slate-400 hover:text-rose-500 cursor-pointer"
                      aria-label={`Remove ${member.displayName}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="sticky bottom-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md pt-3.5 pb-6 sm:pb-5 px-4 sm:px-6 -mx-4 sm:-mx-6 border-t border-slate-200/80 dark:border-slate-800 shrink-0 shadow-lg z-20 modal-bottom-actions">
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 active:scale-[0.99] transition-all cursor-pointer"
            >
              {isSubmitting && <div className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />}
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>{isSubmitting ? 'Creating...' : 'Create Group'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
