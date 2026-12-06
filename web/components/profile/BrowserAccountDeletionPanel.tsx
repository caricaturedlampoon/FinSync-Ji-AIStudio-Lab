import { useEffect, useRef, useState, type FormEvent } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { loadAccountDeletionJournal, type AccountDeletionEligibility } from '@src/services/firebase/accountLifecycle';
import { getFirebaseAuth } from '@src/services/firebase/firebaseConfig';
import { formatPaiseINR } from '@src/types/groupExpense';
import { useSplitWeb } from '../../context/SplitWebContext';
import { navigateTo } from '../../utils/webRoutes';
import {
  browserDeletionErrorMessage, deleteBrowserAccount, previewBrowserAccountDeletion, signInForBrowserDeletion,
  verifyBrowserDeletionAccount, type BrowserDeletionAccount,
} from '../../services/firebase/browserAccountDeletion';
import { browserCanCoordinateAccountDeletion } from '../../services/firebase/browserAccountDeletionLock';

const button = 'rounded-xl bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-600 disabled:opacity-50';

export default function BrowserAccountDeletionPanel() {
  const [auth] = useState(getFirebaseAuth);
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [account, setAccount] = useState<BrowserDeletionAccount | null>(null);
  const [eligibility, setEligibility] = useState<AccountDeletionEligibility | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const actionRunning = useRef(false);
  const canCoordinate = browserCanCoordinateAccountDeletion();
  const { showToast } = useSplitWeb();

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, current => {
      setReady(true);
      setUser(current);
      if (actionRunning.current) return;
      setAccount(null);
      setEligibility(null);
      setConfirmation('');
    });
  }, [auth]);

  async function run(label: string, action: () => Promise<void>) {
    if (actionRunning.current || !auth) return;
    actionRunning.current = true;
    setError('');
    setBusy(label);
    try {
      await action();
    } catch (reason) {
      setError(browserDeletionErrorMessage(reason));
      if (auth.currentUser !== user) {
        setUser(auth.currentUser);
        setAccount(null);
        setEligibility(null);
        setConfirmation('');
      }
    } finally {
      actionRunning.current = false;
      setBusy('');
    }
  }

  async function verify() {
    if (!auth) return;
    await run('Checking your FinSync Ji account…', async () => {
      const session = auth.currentUser;
      const verified = session ? await verifyBrowserDeletionAccount(auth, session) : await signInForBrowserDeletion(auth);
      setUser(verified.user);
      setAccount(verified);
      setEligibility(await previewBrowserAccountDeletion(auth, verified));
    });
  }

  const journal = account ? loadAccountDeletionJournal(account.user.uid) : null;
  const resumingCleanup = journal?.stage === 'firestore_cleaned' || journal?.stage === 'local_cleaned';
  const canSubmit = Boolean(eligibility?.eligible || resumingCleanup);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!auth || !account || !canSubmit || confirmation.trim() !== 'DELETE' || !canCoordinate) return;
    await run('Waiting for Google verification and account cleanup…', async () => {
      const result = await deleteBrowserAccount(auth, account, confirmation);
      if (result.stage === 'completed') {
        showToast('Your FinSync Ji account was deleted.', 'success');
        navigateTo('/', true);
      }
    });
  }

  const unavailable = !auth || !canCoordinate;
  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-700">
      {unavailable && (
        <p role="status">{!auth
          ? 'Online account deletion requires a configured Firebase connection. Use email assistance below if needed.'
          : 'Direct deletion requires a browser that supports cross-tab locking on a secure connection. You can also request email assistance below.'}</p>
      )}
      {!unavailable && !ready && <p role="status">Checking whether you are signed in…</p>}
      {!unavailable && ready && !account && (
        <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void verify()}>
          {user ? 'Check account eligibility' : 'Sign in with Google to continue'}
        </button>
      )}
      {!unavailable && ready && user && (
        <div className="space-y-2">
          <p className="break-all">Signed in as <strong>{user.email}</strong></p>
          <button
            type="button" className="font-semibold underline disabled:opacity-50" disabled={Boolean(busy)}
            onClick={() => void run('Signing out…', async () => {
              await signOut(auth!);
              setUser(null);
              setAccount(null);
              setEligibility(null);
              setConfirmation('');
            })}
          >
            Sign out to change Google account
          </button>
        </div>
      )}
      {account && auth && (
        <form className="space-y-3" onSubmit={submit}>
          {journal && <p>Account deletion started previously. Confirm and verify the same Google account to resume.</p>}
          {eligibility?.eligible && <p>No blockers in your local records. FinSync Ji verifies cloud memberships and checks eligibility again before deleting account data.</p>}
          {eligibility && !canSubmit && (
            <div className="space-y-2">
              <p className="font-semibold">Resolve these issues and check again.</p>
              <ul className="list-disc space-y-1 pl-5">
                {eligibility.blockingReasons.map((reason, index) => <li key={index}>{reason}</li>)}
                {eligibility.unsettledGroups.map(group => (
                  <li key={group.groupId}>
                    {group.groupName}: {group.selfNetPaise > 0 ? 'you are owed' : 'you owe'} {formatPaiseINR(Math.abs(group.selfNetPaise))}
                  </li>
                ))}
              </ul>
              <p>Pending changes: {eligibility.pendingOutboxCount}. Rejected changes: {eligibility.failedOutboxCount}. Unresolved conflicts: {eligibility.unresolvedConflictsCount}.</p>
              <a href="/split" className="font-semibold underline">Open Split Expenses to resolve issues</a>
            </div>
          )}
          <button
            type="button" className="block font-semibold underline disabled:opacity-50" disabled={Boolean(busy)}
            onClick={() => void run('Checking eligibility…', async () => {
              setEligibility(null);
              setEligibility(await previewBrowserAccountDeletion(auth, account));
            })}
          >Check eligibility again</button>
          {canSubmit && (
            <>
              <label className="grid max-w-xs gap-1 font-semibold">
                Type DELETE to confirm
                <input
                  autoComplete="off" spellCheck={false} value={confirmation} disabled={Boolean(busy)}
                  onChange={event => setConfirmation(event.target.value)}
                  className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 dark:border-slate-600"
                />
              </label>
              <button type="submit" disabled={Boolean(busy) || confirmation.trim() !== 'DELETE'}
                className="rounded-xl bg-rose-700 px-4 py-2 font-semibold text-white hover:bg-rose-600 disabled:opacity-50">
                {journal ? 'Resume Account Deletion' : 'Verify Google account and delete'}
              </button>
            </>
          )}
        </form>
      )}
      {busy && <p role="status">{busy}</p>}
      {error && (
        <div role="alert" className="space-y-1 text-rose-700 dark:text-rose-400">
          <p>{error}</p>
          {account && !resumingCleanup && <p><a href="/split" className="underline">Check balances and synchronization in Split Expenses</a></p>}
        </div>
      )}
    </div>
  );
}
