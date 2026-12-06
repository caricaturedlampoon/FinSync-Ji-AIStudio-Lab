import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import {
  X,
  ArrowLeft,
  Users,
  Check,
  UserPlus,
  AlertTriangle,
  BookUser,
  Search,
} from 'lucide-react';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { findContactMatches, isContactPickerSupported, pickPhoneContacts } from '../../utils/contactManager';
import { normalizeIndianMobile } from '../../utils/phoneUtils';
import { discoverRegisteredMemberExact } from '../../services/firebase/memberDiscovery';

interface CreateGroupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGroupCreated: (newGroupId: string) => void;
}

const PRESET_COLORS = [
  '#059669', // emerald
  '#2563eb', // blue
  '#7c3aed', // violet
  '#db2777', // pink
  '#ea580c', // orange
  '#0891b2', // cyan
];

export const CreateGroupModal: React.FC<CreateGroupModalProps> = ({
  isOpen,
  onClose,
  onGroupCreated,
}) => {
  const keyboardFormId = React.useId();
  useRegisterOverlay(isOpen, 'create_group_modal', 'Create Group', onClose);

  const { debts, addDebtContact, showToast } = useApp();
  const { createGroup, addMemberToGroup } = useGroupExpenseContext();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [avatarColor, setAvatarColor] = useState(PRESET_COLORS[0]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Selected member IDs
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set());

  // Quick add contact drawer
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const { activeMembers } = useGroupExpenseContext();
  const [quickContactName, setQuickContactName] = useState('');
  const [quickContactPhone, setQuickContactPhone] = useState('');
  const [quickContactEmail, setQuickContactEmail] = useState('');
  const [quickContactPhoneContactId, setQuickContactPhoneContactId] = useState('');
  const [quickContactUpi, setQuickContactUpi] = useState('');
  const [quickContactSource, setQuickContactSource] = useState<'manual' | 'phone_import'>('manual');
  const [quickContactUid, setQuickContactUid] = useState<string | undefined>(undefined);
  const [createDifferentContact, setCreateDifferentContact] = useState(false);
  const [contactExtras, setContactExtras] = useState<Record<string, { email?: string; upiId?: string }>>({});
  const phonePickerSupported = React.useMemo(() => isContactPickerSupported(), []);

  const isSubmittingRef = React.useRef(false);
  const nameInputRef = React.useRef<HTMLInputElement | null>(null);

  // Reset form when modal opens
  React.useEffect(() => {
    if (isOpen) {
      setName('');
      setDescription('');
      setSelectedContactIds(new Set());
      setAvatarColor(PRESET_COLORS[0]);
      setIsQuickAddOpen(false);
      setQuickContactName('');
      setQuickContactPhone('');
      setQuickContactEmail('');
      setQuickContactPhoneContactId('');
      setCreateDifferentContact(false);
      setQuickContactUpi('');
      setContactExtras({});
      setIsSubmitting(false);
      isSubmittingRef.current = false;
    }
  }, [isOpen]);

  const selectableContacts = React.useMemo(
    () => debts.filter((d) => !d.id.startsWith('debt_group_')),
    [debts],
  );
  const quickMatches = React.useMemo(() => findContactMatches({ personName: quickContactName,
    phone: quickContactPhone, email: quickContactEmail, linkedUid: quickContactUid,
    phoneContactId: quickContactPhoneContactId }, selectableContacts),
    [quickContactName, quickContactPhone, quickContactEmail, quickContactUid, quickContactPhoneContactId, selectableContacts]);

  const normalizePhoneDigits = (p?: string) => (p ? p.replace(/[^0-9]/g, '').slice(-10) : '');

  const quickDuplicateWarning = React.useMemo(() => {
    const qName = quickContactName.trim().toLowerCase();
    const qPhone = normalizePhoneDigits(quickContactPhone);
    if (!qName && !qPhone) return null;
    const dupName = qName
      ? selectableContacts.find((d) => d.personName.trim().toLowerCase() === qName)
      : undefined;
    const dupPhone = qPhone.length >= 7
      ? selectableContacts.find((d) => {
          const dPhone = normalizePhoneDigits(d.phone);
          return dPhone.length >= 7 && dPhone === qPhone;
        })
      : undefined;
    if (dupName && dupPhone) {
      return `"${dupName.personName}" already exists with this name and phone number. You can still save if needed; assign distinct Gmail addresses if both join this group.`;
    }
    if (dupName) {
      return `A contact named "${dupName.personName}" already exists. You can still save this contact; assign distinct Gmail addresses if both join this group.`;
    }
    if (dupPhone) {
      return `This phone number is already saved under "${dupPhone.personName}". You can still save if needed.`;
    }
    return null;
  }, [quickContactName, quickContactPhone, selectableContacts]);

  const selectedDuplicateWarning = React.useMemo(() => {
    const selected = selectableContacts.filter((c) => selectedContactIds.has(c.id));
    if (selected.length < 2) return null;
    const seenNames = new Map<string, string>();
    const dupNames: string[] = [];
    for (const c of selected) {
      const key = c.personName.trim().toLowerCase();
      if (seenNames.has(key)) {
        dupNames.push(c.personName.trim());
      } else {
        seenNames.set(key, c.personName);
      }
    }
    if (dupNames.length > 0) {
      return `Multiple selected contacts share the same name (${[...new Set(dupNames)].join(', ')}). Ensure they have distinct emails or distinguishable names.`;
    }
    return null;
  }, [selectableContacts, selectedContactIds]);

  const toggleContact = (id: string) => {
    setSelectedContactIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exactDiscoveryHint = React.useMemo(() => {
    const q = (quickContactEmail || quickContactPhone).trim();
    if (!q) return null;
    const res = discoverRegisteredMemberExact({
      query: q,
      verifiedEmailHint: quickContactEmail || undefined,
      contacts: selectableContacts,
      members: activeMembers || [],
    });
    if (res.status === 'matched') {
      return res.candidate;
    }
    return null;
  }, [quickContactEmail, quickContactPhone, selectableContacts, activeMembers]);

  const handleImportPhoneContact = async () => {
    try {
      const item = (await pickPhoneContacts({ multiple: false }))[0];
      if (!item) return;
      setQuickContactName(item.name || '');
      setQuickContactPhone(item.mobile || item.rawPhone || '');
      setQuickContactEmail(item.email || '');
      setQuickContactPhoneContactId(item.contactId || '');
      setQuickContactSource('phone_import');
      showToast(`Loaded "${item.name}" from phone contacts`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Phone contact picker is unavailable on this device.', 'info');
    }
  };


  const handleQuickAddContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickContactName.trim()) return;
    if (quickMatches.length > 0 && !createDifferentContact &&
      !quickMatches.some(match => match.reasons.includes('uid') || match.reasons.includes('device'))) {
      showToast('Select an existing contact or confirm this is a different person.', 'info');
      return;
    }
    const normalizedEmail = quickContactEmail.trim().toLowerCase();
    if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      showToast('Enter a valid Gmail address or leave Email blank.', 'error');
      return;
    }
    if (normalizedEmail) {
      const duplicate = Object.entries(contactExtras).some(
        ([id, meta]) => selectedContactIds.has(id) && meta.email?.toLowerCase() === normalizedEmail,
      );
      if (duplicate) {
        showToast(`Email ${normalizedEmail} is already assigned to another selected member.`, 'error');
        return;
      }
    }

    const cleanPhone = normalizeIndianMobile(quickContactPhone);
    if (quickContactPhone.trim() && !cleanPhone) {
      showToast('Enter a valid 10-digit Indian mobile number or leave Mobile blank.', 'error');
      return;
    }
    let newDebtId: string;
    try {
      newDebtId = addDebtContact({
        personName: quickContactName.trim(),
        phone: cleanPhone || undefined,
        email: normalizedEmail || undefined,
        linkedUid: quickContactUid,
        contactSource: quickContactSource,
        phoneContactId: quickContactPhoneContactId || undefined,
        notes: cleanPhone ? `Phone: ${cleanPhone}` : undefined,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to add this contact.', 'error');
      return;
    }

    if (normalizedEmail || quickContactUpi.trim()) {
      setContactExtras((prev) => ({
        ...prev,
        [newDebtId]: {
          ...(normalizedEmail ? { email: normalizedEmail } : {}),
          ...(quickContactUpi.trim() ? { upiId: quickContactUpi.trim() } : {}),
        },
      }));
    }

    setSelectedContactIds((prev) => new Set(prev).add(newDebtId));
    setQuickContactName('');
    setQuickContactPhone('');
    setQuickContactEmail('');
    setQuickContactPhoneContactId('');
    setQuickContactUpi('');
    setQuickContactUid(undefined);
    setQuickContactSource('manual');
    setCreateDifferentContact(false);
    setIsQuickAddOpen(false);
    showToast(`Added and selected "${quickContactName.trim()}"`, 'success');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      showToast('Please enter a group name', 'error');
      if (nameInputRef.current) {
        nameInputRef.current.focus();
      }
      return;
    }
    if (isSubmittingRef.current || isSubmitting) return;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      console.log('[FinSync:Debug] CreateGroupModal: handleSubmit starting');
      const result = await createGroup(
        name.trim(),
        description.trim() || undefined,
        avatarColor
      );
      console.log('[FinSync:Debug] CreateGroupModal: createGroup result:', result);

      const resObj = typeof result === 'string' ? { groupId: result, status: 'synced' } : result;

      if (resObj && resObj.groupId && selectedContactIds.size > 0) {
        for (const contactId of selectedContactIds) {
          const contact = selectableContacts.find((d) => d.id === contactId);
          if (!contact) continue;
          const extras = contactExtras[contactId];
          await addMemberToGroup(resObj.groupId, {
            memberId: 'm_' + crypto.randomUUID(),
            uid: null,
            displayName: contact.personName,
            email: extras?.email || contact.email,
            phone: contact.phone,
            upiId: extras?.upiId,
            role: 'member',
            status: 'pending',
            joinedAt: Date.now(),
          }, contact.id);
        }
      }

      setName('');
      setDescription('');
      setSelectedContactIds(new Set());
      onClose();
      if (resObj && resObj.groupId) {
        if (resObj.status === 'synced') {
          showToast('Group created and synced to cloud successfully!', 'success');
        } else {
          const errCode = 'errorCode' in resObj ? resObj.errorCode : undefined;
          showToast(`Group saved locally (Pending cloud sync: ${errCode || 'Offline'})`, 'info');
        }
        onGroupCreated(resObj.groupId);
      }
    } catch (err: any) {
      console.error('[CreateGroupModal] Error creating group:', err);
      showToast(err?.message || 'Failed to create group', 'error');
    } finally {
      console.log('[FinSync:Debug] CreateGroupModal: handleSubmit finally block reached, resetting isSubmitting');
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-60 bg-white dark:bg-slate-900 flex flex-col h-[100dvh] w-full overflow-hidden isolate animate-in slide-in-from-bottom duration-200 keyboard-aware-screen">
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col h-full overflow-hidden">
        {/* Fullscreen Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 pt-safe border-b border-slate-100 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0 keyboard-form-heading">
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
              <p className="text-xs text-slate-500">Track trips, shared flat, or event expenses</p>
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

        {/* Form Body */}
        <form id={keyboardFormId} onSubmit={handleSubmit} className="flex-1 overflow-y-auto overscroll-contain keyboard-aware-scroll p-4 sm:p-6 space-y-4">
          <div data-tour="create-group-basics" className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
              Group Name *
            </label>
            <input
              ref={nameInputRef}
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Goa Trip 2026, Flat 402, Birthday Party"
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
              Description (Optional)
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Vacation expenses, beach shacks & watersports"
              className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
            />
          </div>

          {/* Theme Color Picker */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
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
                >
                  {avatarColor === col && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                </button>
              ))}
            </div>
          </div>

          </div>

          {/* Member Selection from Contacts */}
          <div data-tour="create-group-members">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Select Group Members ({selectedContactIds.size + 1})
              </label>
              <button
                type="button"
                onClick={() => setIsQuickAddOpen(!isQuickAddOpen)}
                className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Quick Add Contact</span>
              </button>
            </div>

            {/* Quick Add Contact Form */}
            {isQuickAddOpen && (
              <div className="p-3 mb-3 bg-slate-100 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-800 dark:text-slate-200">New Contact</p>
                  <div className="flex items-center gap-2.5">
                    {(quickContactEmail.trim() || quickContactPhone.trim()) && (
                      <button
                        type="button"
                        onClick={() => {
                          const q = (quickContactEmail || quickContactPhone).trim();
                          const res = discoverRegisteredMemberExact({
                            query: q,
                            verifiedEmailHint: quickContactEmail.trim() || undefined,
                            contacts: selectableContacts,
                            members: activeMembers || [],
                          });
                          if (res.status === 'matched') {
                            setQuickContactName(res.candidate.displayName);
                            if (res.candidate.mobile) setQuickContactPhone(res.candidate.mobile);
                            if (res.candidate.email) setQuickContactEmail(res.candidate.email);
                            if (res.candidate.uid) setQuickContactUid(res.candidate.uid);
                            showToast(
                              `Matched ${res.candidate.displayName}${res.candidate.email ? ` (${res.candidate.email})` : ''}`,
                              'success',
                            );
                          } else {
                            showToast(res.message, 'info');
                          }
                        }}
                        className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Search className="w-3.5 h-3.5" />
                        <span>Lookup Match</span>
                      </button>
                    )}
                    {phonePickerSupported && (
                      <button
                        type="button"
                        onClick={() => void handleImportPhoneContact()}
                        className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <BookUser className="w-3.5 h-3.5" />
                        <span>Import Phone</span>
                      </button>
                    )}
                  </div>
                </div>
                {!phonePickerSupported && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Phone Contact Picker is unavailable on this device — enter contact details manually below.
                  </p>
                )}
                {exactDiscoveryHint && (
                  <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-between gap-2 text-[11px] text-emerald-800 dark:text-emerald-300">
                    <span>
                      Known {exactDiscoveryHint.hasConfirmedUid ? 'registered member' : 'contact'}:{' '}
                      <strong>{exactDiscoveryHint.displayName}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickContactName(exactDiscoveryHint.displayName);
                        if (exactDiscoveryHint.mobile) setQuickContactPhone(exactDiscoveryHint.mobile);
                        if (exactDiscoveryHint.email) setQuickContactEmail(exactDiscoveryHint.email);
                        if (exactDiscoveryHint.uid) setQuickContactUid(exactDiscoveryHint.uid);
                      }}
                      className="font-bold underline shrink-0 cursor-pointer"
                    >
                      Use Details
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={quickContactName}
                    onChange={(e) => setQuickContactName(e.target.value)}
                    placeholder="Contact Name *"
                    className="px-3 py-1.5 bg-white dark:bg-slate-900 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
                  />
                  <input
                    type="email"
                    value={quickContactEmail}
                    onChange={(e) => setQuickContactEmail(e.target.value)}
                    placeholder="Gmail Address (Optional)"
                    className="px-3 py-1.5 bg-white dark:bg-slate-900 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
                  />
                  <input
                    type="tel"
                    value={quickContactPhone}
                    onChange={(e) => setQuickContactPhone(e.target.value)}
                    placeholder="Phone (for WhatsApp)"
                    className="px-3 py-1.5 bg-white dark:bg-slate-900 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
                  />
                  <input
                    type="text"
                    value={quickContactUpi}
                    onChange={(e) => setQuickContactUpi(e.target.value)}
                    placeholder="UPI ID (Optional)"
                    className="px-3 py-1.5 bg-white dark:bg-slate-900 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
                  />
                </div>
                {quickContactName.trim() && selectableContacts
                  .filter(contact => !selectedContactIds.has(contact.id) &&
                    contact.personName.toLowerCase().includes(quickContactName.trim().toLowerCase()))
                  .slice(0, 5).map(contact => (
                    <button key={contact.id} type="button" onClick={() => {
                      toggleContact(contact.id);
                      setIsQuickAddOpen(false);
                    }} className="block text-left text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      Select existing contact: {contact.personName}
                    </button>
                  ))}
                {quickDuplicateWarning && (
                  <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                    <span>{quickDuplicateWarning}</span>
                  </div>
                )}
                {quickMatches.length > 0 && <div className="space-y-1 text-xs">
                  {quickMatches.slice(0, 5).map(match => <button key={match.contact.id} type="button"
                    onClick={() => { setSelectedContactIds(prev => new Set(prev).add(match.contact.id)); setIsQuickAddOpen(false); }}
                    className="block text-left font-semibold text-emerald-700 dark:text-emerald-300">
                    Use {match.contact.personName} · {match.contact.phone || match.contact.email || match.reasons.join(', ')}
                  </button>)}
                  <label className="flex gap-2 items-center text-amber-700 dark:text-amber-300">
                    <input type="checkbox" checked={createDifferentContact} onChange={e => setCreateDifferentContact(e.target.checked)} />
                    Create new contact — different person
                  </label>
                </div>}
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setIsQuickAddOpen(false)}
                    className="px-2.5 py-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleQuickAddContact}
                    className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl"
                  >
                    Save Contact
                  </button>
                </div>
              </div>
            )}

            {selectedDuplicateWarning && (
              <div className="p-2.5 mb-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                <span>{selectedDuplicateWarning}</span>
              </div>
            )}

            {/* Always-included user chip */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="px-3 py-1.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-bold text-xs flex items-center gap-1.5 border border-emerald-500/20">
                <Check className="w-3.5 h-3.5" />
                <span>You (Me)</span>
              </span>

              {selectableContacts.map((contact) => {
                const isSelected = selectedContactIds.has(contact.id);
                const isRegistered = Boolean(contact.linkedUid && contact.linkedUid !== 'user_me');
                return (
                  <button
                    key={contact.id}
                    type="button"
                    onClick={() => toggleContact(contact.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 border ${
                      isSelected
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                    <span>{contact.personName}</span>
                    <span
                      className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md ${
                        isSelected
                          ? 'bg-white/20 text-white'
                          : isRegistered
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {isRegistered ? 'Registered' : 'Local'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sticky Safe Bottom Action Footer */}
        </form>
        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-4 sm:px-6 border-t border-slate-200/80 dark:border-slate-800 shrink-0 shadow-lg z-20 modal-bottom-actions keyboard-form-actions py-3 text-xs">
          <button
            type="submit" form={keyboardFormId}
            data-tour="create-group-submit"
            disabled={isSubmitting}
            className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 active:scale-[0.99] transition-all cursor-pointer"
          >
            {isSubmitting && <div className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            <Check className="w-4 h-4 stroke-[2.5]" />
            <span>{isSubmitting ? 'Creating...' : 'Create Group'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
