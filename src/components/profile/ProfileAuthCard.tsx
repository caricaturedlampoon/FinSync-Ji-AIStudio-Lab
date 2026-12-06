import React, { useEffect, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import {
  AlertTriangle,
  Cloud,
  ShieldCheck,
  RefreshCw,
  LogOut,
} from 'lucide-react';
import { GoogleAccountIdentity, GoogleSignInButton } from './GoogleSignInPresentation';
import { isRegisteredIdentityComplete } from '../../services/firebase/userRegistration';
import {
  CLOUD_BACKUP_STATUS_UPDATED,
  formatAvailableCloudBackup,
  getCloudBackupStatus,
} from '../../services/cloudBackupStatus';

interface ProfileAuthCardProps {
  onSuccess?: () => void;
  compact?: boolean;
}

export const ProfileAuthCard: React.FC<ProfileAuthCardProps> = ({ onSuccess, compact = false }) => {
  const {
    googleUser,
    userProfile,
    loginWithGoogle,
    logoutAccount,
    backupToGoogleDrive,
    openBackupModal,
    setIsProfileModalOpen,
    showToast,
  } = useApp();

  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [backupDisplay, setBackupDisplay] = useState(() => ({ uid: googleUser?.uid, status: getCloudBackupStatus(googleUser?.uid) }));

  useEffect(() => {
    const uid = googleUser?.uid ?? null;
    const refresh = (event?: Event) => {
      const detail = (event as CustomEvent<{ uid?: string }> | undefined)?.detail;
      if (detail?.uid && detail.uid !== uid) return;
      setBackupDisplay({ uid: googleUser?.uid, status: getCloudBackupStatus(uid) });
    };
    refresh();
    window.addEventListener(CLOUD_BACKUP_STATUS_UPDATED, refresh);
    return () => window.removeEventListener(CLOUD_BACKUP_STATUS_UPDATED, refresh);
  }, [googleUser?.uid]);

  useRegisterOverlay(isSigningIn, 'profile_auth_blocking', 'Connecting Google Account', () => {
    // Absorb hardware back press while blocking sign-in overlay is active
  });

  const isConnected = Boolean(googleUser && (googleUser.email || userProfile.email));
  const activeEmail = googleUser?.email || userProfile.email || '';
  const activeDisplayName = googleUser?.displayName || userProfile.name || 'User';
  const isRegistrationComplete = Boolean(
    googleUser?.uid &&
      isRegisteredIdentityComplete({
        uid: googleUser.uid,
        email: activeEmail,
        emailVerified: googleUser.emailVerified,
        name: userProfile?.name || activeDisplayName,
        profile: userProfile,
      }),
  );

  const handleGoogleSignIn = async () => {
    setIsSigningIn(true);
    try {
      const user = await loginWithGoogle();
      if (user) {
        if (onSuccess) onSuccess();
      }
    } catch (error: any) {
      const message = error?.message || 'Google Sign-In could not be completed.';
      showToast(error?.isCancelled || /cancel/i.test(message) ? 'Google Sign-In cancelled.' : message, error?.isCancelled || /cancel/i.test(message) ? 'info' : 'error');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleCloudBackupNow = async () => {
    setIsBackingUp(true);
    try {
      await backupToGoogleDrive();
    } catch {
      openBackupModal('drive');
    } finally {
      setIsBackingUp(false);
    }
  };

  return (
    <div
      className={`rounded-3xl border transition-all overflow-hidden ${
        isConnected
          ? 'bg-gradient-to-br from-emerald-500/10 via-teal-500/5 to-slate-900/10 dark:from-emerald-950/30 dark:via-slate-900 dark:to-teal-950/20 border-emerald-500/30 shadow-sm'
          : 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-800 shadow-xs'
      } ${compact ? 'p-4 sm:p-5' : 'p-5 sm:p-6'}`}
    >
      {/* Connecting to Google Overlay Animation */}
      {isSigningIn && (
        <div
          className="fixed inset-0 z-70 flex flex-col items-center justify-center p-6 bg-slate-950/85 backdrop-blur-md text-white space-y-4 pointer-events-auto"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-16 h-16 rounded-3xl bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 animate-pulse">
            <Cloud className="w-8 h-8 animate-bounce" />
          </div>
          <div className="text-center space-y-1">
            <h3 className="text-lg font-bold">Connecting to Google Account</h3>
            <p className="text-xs text-slate-400">Please complete the sign-in prompt on your device...</p>
          </div>
          <div className="flex items-center gap-2 text-xs font-mono text-indigo-400">
            <RefreshCw className="w-4 h-4 animate-spin" />
            <span>Authenticating Google Profile...</span>
          </div>
        </div>
      )}
      {/* Connected Account State */}
      {isConnected ? (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
            <GoogleAccountIdentity displayName={activeDisplayName} email={activeEmail} />

            <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
              <button
                type="button"
                onClick={handleCloudBackupNow}
                disabled={isBackingUp}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                title="Trigger immediate encrypted cloud backup"
              >
                {isBackingUp ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Cloud className="w-3.5 h-3.5" />
                )}
                <span>{isBackingUp ? 'Syncing...' : 'Backup Now'}</span>
              </button>

              <button
                type="button"
                onClick={logoutAccount}
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 active:scale-95 text-white text-xs font-bold transition-all shadow-md shadow-rose-600/20 flex items-center gap-1.5 cursor-pointer"
                title="Log out or switch account"
                aria-label="Log out or switch account"
              >
                <LogOut className="w-4 h-4" />
                <span>Log Out</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <Cloud className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-semibold">Latest available cloud backup:</span>
            <span className="tabular-nums">
              {backupDisplay.uid === googleUser?.uid
                ? formatAvailableCloudBackup(backupDisplay.status)
                : 'No cloud backup available'}
            </span>
          </div>

          {googleUser?.uid && !isRegistrationComplete && (
            <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]">
              <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Shared groups require your full name and a valid 10-digit Indian mobile number (unverified, no OTP; may be shared with authorized group members).
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsProfileModalOpen(true)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold shrink-0 cursor-pointer"
              >
                Complete Registration
              </button>
            </div>
          )}

          <div className="pt-3 border-t border-emerald-500/15 dark:border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Backups are end-to-end AES-256 encrypted to your identity ({activeEmail})</span>
            </span>
            <button
              type="button"
              onClick={() => openBackupModal('drive')}
              className="font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
            >
              Manage Cloud Vault & Snapshots →
            </button>
          </div>
        </div>
      ) : (
        /* Sign In with Google Only State */
        <div className="space-y-4">
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                Sign In to FinSync Ji with Google
              </h3>
            </div>
          </div>

          {/* Action Row */}
          <div className="space-y-2.5 pt-1">
            <GoogleSignInButton onClick={handleGoogleSignIn} isLoading={isSigningIn} />
          </div>
        </div>
      )}
    </div>
  );
};
