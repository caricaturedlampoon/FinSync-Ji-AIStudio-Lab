import { useRef, useState, type FormEvent } from 'react';
import { RegistrationLegalAcceptance } from '@src/components/profile/RegistrationLegalAcceptance';
import { confirmGoogleRegistration, type GroupAuthUser } from '@src/services/firebase/authService';
import { getConfirmedRegisteredProfile, loadRegisteredProfileCache } from '@src/services/firebase/userRegistration';
import { useRegisterWebOverlay } from '../../context/SplitWebContext';
import { withBrowserProfileWrite } from '../../services/firebase/browserAccountDeletionLock';

export function RegistrationForm({ user, onCancel, onComplete }: {
  user: GroupAuthUser; onCancel: () => void; onComplete: () => void;
}) {
  const profile = loadRegisteredProfileCache(user.uid);
  const [name, setName] = useState(profile?.name || user.displayName);
  const [mobile, setMobile] = useState(profile?.mobile || '');
  const [legalAccepted, setLegalAccepted] = useState(false);
  const alreadyRegistered = Boolean(getConfirmedRegisteredProfile(user.uid, user.email));
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useRegisterWebOverlay(true, 'web_profile_registration', 'Group Expenses profile', onCancel);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || (!alreadyRegistered && !legalAccepted)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await withBrowserProfileWrite(user.uid, () =>
        confirmGoogleRegistration(user.uid, { name, mobile, legalAccepted }));
      onComplete();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save your profile.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[1000] grid place-items-center overflow-y-auto bg-slate-950/80 p-4" role="dialog" aria-modal="true" aria-label="Group Expenses profile">
      <form onSubmit={submit} className="grid w-full max-w-md gap-4 rounded-3xl bg-white p-6 shadow-xl dark:bg-slate-900">
        <h2 className="text-xl font-bold">Group Expenses profile</h2>
        <p className="break-all text-sm">{user.email}</p>
        <label className="grid gap-1 text-sm font-semibold">Name
          <input value={name} onChange={event => setName(event.target.value)} autoComplete="name" required className="rounded-xl border border-slate-300 bg-transparent p-2.5" />
        </label>
        <label className="grid gap-1 text-sm font-semibold">10-digit Indian mobile number
          <input value={mobile} onChange={event => setMobile(event.target.value)} autoComplete="tel-national" inputMode="numeric" maxLength={10} required className="rounded-xl border border-slate-300 bg-transparent p-2.5" />
        </label>
        {!alreadyRegistered && <RegistrationLegalAcceptance checked={legalAccepted} onChange={setLegalAccepted} disabled={busy} />}
        {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
        <div className="flex justify-end gap-3">
          <button type="button" disabled={busy} onClick={onCancel} className="rounded-xl px-3 py-2 text-sm">Cancel</button>
          <button disabled={busy || (!alreadyRegistered && !legalAccepted)} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Saving…" : "Save profile"}</button>
        </div>
      </form>
    </div>
  );
}
