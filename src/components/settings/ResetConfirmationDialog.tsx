import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { requestAndroidAppReset } from '../../services/androidAppReset';
import { authenticateDeviceBiometrics } from '../../services/biometricAuthService';
import type { AppSettings } from '../../types';
import { verifyPin } from '../../utils/pinHash';
import { KeyboardAwareDialog } from '../common/KeyboardAwareDialog';

interface ResetConfirmationDialogProps {
  settings: Pick<AppSettings, 'isAppLockEnabled' | 'appLockPin' | 'useBiometricsIfAvailable'>;
  onCancel: () => void;
}

export function ResetConfirmationDialog({ settings, onCancel }: ResetConfirmationDialogProps) {
  const [stage, setStage] = useState<'warning' | 'confirm' | 'verify'>('warning');
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [isVerifyingBiometrics, setIsVerifyingBiometrics] = useState(false);
  const resetInProgress = useRef(false);
  const biometricAttempt = useRef<object | null>(null);

  useEffect(() => () => { biometricAttempt.current = null; }, []);

  const cancel = () => {
    if (resetInProgress.current) return;
    biometricAttempt.current = null;
    onCancel();
  };

  useRegisterOverlay(true, 'android_reset_confirmation', 'Reset to Zero', cancel, () => !resetInProgress.current);

  const requestReset = async () => {
    if (resetInProgress.current) return;
    resetInProgress.current = true;
    setIsResetting(true);
    setError('');
    setInput('');
    try {
      await requestAndroidAppReset();
      // The OS may stop the process before the bridge can respond.
    } catch (failure) {
      resetInProgress.current = false;
      setIsResetting(false);
      setStage('confirm');
      setError(failure instanceof Error ? failure.message : 'Android could not start the reset. Try again.');
    }
  };

  const confirm = () => {
    if (resetInProgress.current) return;
    if (stage === 'warning') {
      setStage('confirm');
    } else if (stage === 'confirm' && input === 'RESET') {
      if (settings.isAppLockEnabled) {
        setInput('');
        setError('');
        setStage('verify');
      } else {
        void requestReset();
      }
    } else if (stage === 'verify' && !biometricAttempt.current) {
      if (input.length === 4 && settings.appLockPin && verifyPin(input, settings.appLockPin)) {
        void requestReset();
      } else {
        setInput('');
        setError('Incorrect FinSync PIN. Please try again.');
      }
    }
  };

  const verifyBiometrics = async () => {
    if (resetInProgress.current || biometricAttempt.current) return;
    const attempt = {};
    biometricAttempt.current = attempt;
    setIsVerifyingBiometrics(true);
    setError('');
    try {
      const result = await authenticateDeviceBiometrics();
      if (biometricAttempt.current !== attempt) return;
      if (result.success) {
        await requestReset();
      } else {
        setError(result.error || 'Verification did not succeed. Enter your FinSync PIN or cancel.');
      }
    } catch {
      if (biometricAttempt.current === attempt) {
        setError('Verification failed. Enter your FinSync PIN or cancel.');
      }
    } finally {
      if (biometricAttempt.current === attempt) {
        biometricAttempt.current = null;
        setIsVerifyingBiometrics(false);
      }
    }
  };

  const title = stage === 'warning' ? 'Reset to Zero?' : stage === 'confirm' ? 'Confirm permanent reset' : 'Verify App Lock';
  const action = stage === 'warning' ? 'Continue' : stage === 'confirm' ? 'Reset to Zero' : 'Verify PIN';
  const canConfirm = stage === 'warning' || (stage === 'confirm' ? input === 'RESET' : input.length === 4);

  return (
    <KeyboardAwareDialog
      labelledBy="reset-confirmation-title"
      backdropClassName="z-60 bg-black/70 backdrop-blur-sm animate-in fade-in"
      panelClassName="max-w-sm max-h-full rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl"
    >
      <div className="keyboard-aware-scroll overflow-y-auto overscroll-contain px-6 pt-6 pb-2 space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>

        <div className="text-center">
          <h3 id="reset-confirmation-title" className="text-base font-bold text-slate-900 dark:text-white">{title}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
            {stage === 'warning'
              ? 'All data stored within FinSync Ji on this device, including unsynchronized changes and backups kept inside the app, will be permanently erased. Shared online groups, Google Drive backups and exported backup files are kept.'
              : stage === 'confirm'
                ? 'You cannot undo this reset without a compatible backup. Android will close FinSync Ji. Open it again to start setup.'
                : 'Verify App Lock to erase the app’s data.'}
          </p>
        </div>

        {stage !== 'warning' && !isResetting && (
          <div className="bg-slate-50 dark:bg-slate-800/60 p-3 rounded-2xl text-xs space-y-1.5">
            <label htmlFor="reset-confirmation-input" className="text-slate-500 dark:text-slate-400 block font-medium">
              {stage === 'confirm' ? <>Type <strong>RESET</strong> to continue.</> : 'FinSync PIN'}
            </label>
            <input
              key={stage}
              id="reset-confirmation-input"
              type={stage === 'confirm' ? 'text' : 'password'}
              inputMode={stage === 'verify' ? 'numeric' : undefined}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={input}
              onChange={event => setInput(stage === 'confirm' ? event.target.value : event.target.value.replace(/\D/g, '').slice(0, 4))}
              disabled={isVerifyingBiometrics}
              placeholder={stage === 'confirm' ? 'RESET' : '4-digit PIN'}
              className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-center tracking-widest text-sm focus:ring-2 focus:ring-rose-500 outline-none"
              autoFocus
            />
            {stage === 'verify' && settings.useBiometricsIfAvailable !== false && (
              <button type="button" disabled={isVerifyingBiometrics} onClick={() => void verifyBiometrics()}
                className="w-full rounded-xl px-3 py-2 font-semibold text-emerald-700 dark:text-emerald-400">
                {isVerifyingBiometrics ? 'Verifying…' : 'Use biometrics or device lock'}
              </button>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-center text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        {isResetting && <p role="status" className="text-center text-xs">Waiting for Android to close FinSync Ji…</p>}
      </div>

      <div className="grid grid-cols-2 gap-2 px-6 pt-3 pb-6 shrink-0">
        <button
          type="button"
          disabled={isResetting}
          onClick={cancel}
          className="py-2.5 px-4 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 transition-colors disabled:opacity-40"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!canConfirm || isResetting || isVerifyingBiometrics}
          onClick={confirm}
          className="py-2.5 px-4 rounded-xl text-xs font-bold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed shadow-md shadow-rose-600/20 transition-all"
        >
          {isResetting ? 'Resetting…' : action}
        </button>
      </div>
    </KeyboardAwareDialog>
  );
}
