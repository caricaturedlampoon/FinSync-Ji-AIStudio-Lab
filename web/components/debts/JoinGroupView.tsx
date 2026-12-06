/** Opens a constant Secret Link / Joining Code or a legacy slot invitation to join a group. */

import React, { useEffect, useState } from 'react';
import {
  Users,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ArrowRight,
  UserCheck,
  Sparkles,
  Phone,
  KeyRound,
  Link2,
} from 'lucide-react';
import {
  loadJoinTarget,
  redeemConstantJoinCredential,
  redeemInvitation,
  extractJoinCredential,
  formatJoiningCode,
  type JoinTargetPreview,
} from '@src/services/firebase/invitationService';
import { getCurrentUID, onGroupAuthStateChanged, sharedRegistrationBlockReason, GroupAuthUser } from '@src/services/firebase/authService';
import { getRegistrationBlockReason } from '@src/services/firebase/userRegistration';
import { hashNormalizedEmail, selectEmailMatchedConstantJoinSlot, selectInvitationSlot } from '@src/services/firebase/sharedInvitationClaim';
import { GroupInvitation, GroupMember, SharedInvitationClaim } from '@src/types/groupExpense';
import { useRegisterWebOverlay } from '../../context/SplitWebContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { signInWithGoogle } from '../../services/firebase/browserGoogleAuth';
import { RegistrationForm } from '../profile/RegistrationForm';

interface JoinGroupViewProps {
  initialToken?: string;
  onSuccess: (groupId: string) => void;
  onCancel: () => void;
}

export const JoinGroupView: React.FC<JoinGroupViewProps> = ({
  initialToken,
  onSuccess,
  onCancel,
}) => {
  const { registrationBlockReason } = useGroupExpenseContext();
  const [credentialKey, setCredentialKey] = useState<string | null>(() => {
    if (!initialToken) return null;
    return extractJoinCredential(initialToken)?.key ?? initialToken.trim();
  });
  const [inputCredential, setInputCredential] = useState(initialToken ?? '');
  const [verificationAttempt, setVerificationAttempt] = useState(0);

  useEffect(() => {
    if (!initialToken) return;
    setInputCredential(initialToken);
    setCredentialKey(extractJoinCredential(initialToken)?.key ?? initialToken.trim());
  }, [initialToken]);

  const [joinTarget, setJoinTarget] = useState<JoinTargetPreview | null>(null);
  const [invitation, setInvitation] = useState<GroupInvitation | null>(null);
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>('');
  const [constantSelectedSlotId, setConstantSelectedSlotId] = useState<string>('__new__');
  const [constantAutoMatchedName, setConstantAutoMatchedName] = useState<string | null>(null);
  const [currentUserEmailHash, setCurrentUserEmailHash] = useState<string>('');
  const [showManualConstantPicker, setShowManualConstantPicker] = useState(false);
  const [currentUser, setCurrentUser] = useState<GroupAuthUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [registrationUid, setRegistrationUid] = useState<string | null>(null);
  const registering = Boolean(registrationUid && registrationUid === currentUser?.uid);
  const registrationReason = credentialKey && currentUser ? registrationBlockReason ?? sharedRegistrationBlockReason(currentUser) : null;
  const [loading, setLoading] = useState(false);
  const [claimStatus, setClaimStatus] = useState<SharedInvitationClaim['status']>();
  const [claiming, setClaiming] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const isVerifying = loading || Boolean(credentialKey &&
    (!isAuthReady || (currentUser && !registrationReason && !joinTarget && !error)));

  useRegisterWebOverlay(!registering, 'join_group_modal', 'Join Group', onCancel);

  useEffect(() => {
    const unsubscribe = onGroupAuthStateChanged(user => {
      setCurrentUser(previous => previous?.uid === user?.uid ? previous : user);
      setIsAuthReady(true);
    });
    return unsubscribe ?? undefined;
  }, []);

  useEffect(() => {
    if (!credentialKey || !currentUser || registrationReason || registering) {
      setLoading(false);
      return;
    }

    let mounted = true;
    setLoading(true);
    setJoinTarget(null);
    setInvitation(null);
    setClaimStatus(undefined);
    setConstantSelectedSlotId('__new__');
    setConstantAutoMatchedName(null);
    setCurrentUserEmailHash('');
    setShowManualConstantPicker(false);
    setError(null);

    loadJoinTarget(credentialKey, currentUser.uid)
      .then(async target => {
        if (!mounted || getCurrentUID() !== currentUser.uid) return;
        if (target.mode === 'active_member') {
          onSuccess(target.groupId);
          return;
        }
        const emailHash = target.mode === 'constant' ? await hashNormalizedEmail(currentUser.email) : '';
        if (!mounted || getCurrentUID() !== currentUser.uid) return;
        setJoinTarget(target);
        setCurrentUserEmailHash(emailHash);
        if (target.mode === 'constant') {
          const slots = target.credential.pendingSlots ?? {};
          const entries = Object.entries(slots);
          const autoId = selectEmailMatchedConstantJoinSlot(
            slots,
            target.credential.pendingSlotEmailHashes,
            emailHash,
          );
          if (autoId) {
            setConstantSelectedSlotId(autoId);
            setConstantAutoMatchedName(slots[autoId]);
            setShowManualConstantPicker(false);
          } else {
            setConstantSelectedSlotId('__new__');
            setConstantAutoMatchedName(null);
            setShowManualConstantPicker(entries.length > 0);
          }
        } else if (target.mode === 'slot_invitation') {
          setInvitation(target.invitation);
          setClaimStatus(target.claim?.status);
          setSelectedMemberId(
            target.claim?.memberId ?? selectInvitationSlot(target.invitation.slots!, currentUser.displayName)
          );
          setGroupMembers(
            Object.entries(target.invitation.slots!).map(([memberId, displayName]) => ({
              memberId,
              displayName,
              uid: null,
              status: 'pending',
              role: 'member',
              joinedAt: 0,
            }))
          );
        }
      })
      .catch((err: Error) => {
        if (mounted) setError(err.message);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [credentialKey, currentUser, onSuccess, registering, registrationReason, verificationAttempt]);

  const handleVerifyShareCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractJoinCredential(inputCredential);
    if (!extracted) {
      setError('Please enter a valid group secret link or joining code.');
      return;
    }
    setError(null);
    setCredentialKey(extracted.key);
    setVerificationAttempt(attempt => attempt + 1);
    if (currentUser) return;
    setLoading(true);
    try {
      setCurrentUser(await signInWithGoogle({ joinCredential: extracted.key }));
    } catch (error) {
      if (!(error as { isRedirecting?: boolean }).isRedirecting) {
        setError(error instanceof Error ? error.message : 'Google sign-in did not complete.');
      }
      setLoading(false);
    }
  };

  const handleSignInOnly = async () => {
    setError(null);
    setLoading(true);
    try {
      setCurrentUser(await signInWithGoogle({ joinCredential: credentialKey ?? undefined }));
    } catch (error) {
      if (!(error as { isRedirecting?: boolean }).isRedirecting) {
        setError(error instanceof Error ? error.message : 'Google sign-in did not complete.');
      }
      setLoading(false);
    }
  };

  const handleJoinConstantGroup = async () => {
    if (!joinTarget || joinTarget.mode !== 'constant' || !currentUser) return;
    const blockReason = getRegistrationBlockReason({
      uid: currentUser.uid,
      email: currentUser.email,
      emailVerified: currentUser.emailVerified,
      name: currentUser.displayName,
    });
    if (blockReason) {
      setError(blockReason);
      return;
    }
    if (!constantSelectedSlotId) {
      setError('Select your verified email-matched member slot or choose "Join as a New Member".');
      return;
    }
    setClaiming(true);
    setError(null);
    try {
      const slotChoice =
        constantSelectedSlotId && constantSelectedSlotId !== '__new__' ? constantSelectedSlotId : undefined;
      const result = await redeemConstantJoinCredential(joinTarget.credentialKey, currentUser, slotChoice);
      if (getCurrentUID() === currentUser.uid) onSuccess(result.groupId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join group. Please try again.');
    } finally {
      setClaiming(false);
    }
  };

  const handleClaimMembership = async () => {
    if (!credentialKey || !invitation || !currentUser) return;
    const blockReason = getRegistrationBlockReason({
      uid: currentUser.uid,
      email: currentUser.email,
      emailVerified: currentUser.emailVerified,
      name: currentUser.displayName,
    });
    if (blockReason) {
      setError(blockReason);
      return;
    }
    setClaiming(true);
    setError(null);
    try {
      const result = await redeemInvitation(credentialKey, currentUser, selectedMemberId);
      if (getCurrentUID() === currentUser.uid) onSuccess(result.groupId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join group. Please try again.');
    } finally {
      setClaiming(false);
    }
  };

  const constantCredential = joinTarget?.mode === 'constant' ? joinTarget : null;
  const constantPendingEntries = Object.entries(constantCredential?.credential.pendingSlots ?? {});
  const groupName = constantCredential?.credential.groupName ?? invitation?.groupName;

  if (registering && currentUser) {
    return <RegistrationForm key={currentUser.uid} user={currentUser}
      onCancel={() => setRegistrationUid(null)}
      onComplete={() => {
        setRegistrationUid(null);
        setVerificationAttempt(attempt => attempt + 1);
      }}
    />;
  }

  return (
    <div className="fixed inset-0 z-[999] bg-slate-950/80 dark:bg-slate-950/90 backdrop-blur-xl flex flex-col items-center justify-center px-4 sm:px-6 pt-[calc(1rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] overflow-y-auto">
      <div className="w-full max-w-md max-h-[min(92vh,calc(100dvh-2rem-var(--safe-area-top,0px)-var(--safe-area-bottom,0px)))] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl relative">
        {/* Top Accent Graphic */}
        <div className="absolute top-0 inset-x-0 h-1.5 bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-500" />

        {/* Header Icon */}
        <div className="w-16 h-16 rounded-3xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-6 shadow-inner">
          <Users className="w-8 h-8" />
        </div>

        {/* Loading State */}
        {isVerifying && (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <Loader2 className="w-8 h-8 text-emerald-500 animate-spin mb-3" />
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Verifying access credentials...</p>
          </div>
        )}

        {!isVerifying && registrationReason && currentUser && (
          <div className="space-y-4 text-center">
            <h1 className="text-xl font-black text-slate-900 dark:text-white">Complete Profile to Join</h1>
            <p className="text-xs text-slate-600 dark:text-slate-300">{registrationReason}</p>
            <button type="button" onClick={() => setRegistrationUid(currentUser.uid)}
              className="w-full rounded-2xl bg-emerald-600 py-3.5 text-xs font-bold text-white">
              Complete Profile
            </button>
            <button type="button" onClick={onCancel} className="w-full py-2 text-xs font-semibold text-slate-500">
              Cancel
            </button>
          </div>
        )}

        {/* Initial link opened when user hasn't signed in yet */}
        {!isVerifying && !groupName && credentialKey && !currentUser && (
          <div className="space-y-4">
            <div className="text-center space-y-1">
              <h1 className="text-xl font-black text-slate-900 dark:text-white">Sign In to Join Group</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sign in with Google to verify the secret link or joining code and open the group.
              </p>
            </div>
            {error && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            <button
              type="button"
              onClick={handleSignInOnly}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-900/30 flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <span>Join on Web (Sign In with Google)</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-center">
              <a
                href="https://play.google.com/store/apps/details?id=com.finsync.app"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
              >
                <span>Prefer Android? Install on Google Play</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="w-full py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Credential input (Secret Link OR Joining Code) */}
        {!isVerifying && !registrationReason && !groupName && (!credentialKey || currentUser) && (
          <form onSubmit={handleVerifyShareCredential} className="space-y-4">
            <div className="text-center space-y-1 mb-4">
              <h1 className="text-xl font-black text-slate-900 dark:text-white">Join Group</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Paste the secret link or enter the joining code shared by any group member.
              </p>
            </div>

            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
                Secret Link or Joining Code
              </label>
              <input
                type="text"
                required
                value={inputCredential}
                onChange={(e) => setInputCredential(e.target.value)}
                placeholder="https://.../join?token=... or K7M9-P2QR"
                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-2xl text-xs font-semibold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
              />
            </div>

            {error && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-900/30 flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <span>{currentUser ? 'Verify & Continue' : 'Sign In & Verify'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onCancel}
              className="w-full py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </form>
        )}

        {/* Constant Secret Link / Joining Code Preview & Instant Join */}
        {!isVerifying && !registrationReason && constantCredential && groupName && (
          <div className="space-y-6">
            <div className="text-center space-y-1.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-400">
                {constantCredential.credentialType === 'code' ? (
                  <KeyRound className="w-3.5 h-3.5" />
                ) : (
                  <Link2 className="w-3.5 h-3.5" />
                )}
                <span>
                  {constantCredential.credentialType === 'code'
                    ? `Joining Code · ${formatJoiningCode(constantCredential.credentialKey)}`
                    : 'Verified Secret Link'}
                </span>
              </span>
              <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight pt-1">
                {groupName}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Ready to join with your verified Google account.
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {error && (
              <button type="button" disabled={claiming} onClick={() => setVerificationAttempt(attempt => attempt + 1)}
                className="text-xs font-semibold text-emerald-700 underline dark:text-emerald-400">
                Verify invitation again
              </button>
            )}

            {currentUser && (
              <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div className="text-left">
                    <p className="text-xs font-bold text-slate-900 dark:text-white">{currentUser.displayName}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{currentUser.email}</p>
                  </div>
                </div>
                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">
                  Verified
                </span>
              </div>
            )}

            {constantAutoMatchedName && !showManualConstantPicker && (
              <div className="p-3.5 rounded-2xl bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/60 space-y-2 text-left">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-teal-900 dark:text-teal-200">
                      Matched to existing member &ldquo;{constantAutoMatchedName}&rdquo;
                    </p>
                    <p className="text-[11px] text-teal-700 dark:text-teal-400 mt-0.5">
                      Your account will link to this member slot so prior expenses and balances carry over cleanly.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowManualConstantPicker(true)}
                  className="text-[11px] font-bold text-teal-700 dark:text-teal-300 underline hover:opacity-80 cursor-pointer"
                >
                  Not {constantAutoMatchedName}? Choose another member or join as new
                </button>
              </div>
            )}

            {constantPendingEntries.length > 0 && (!constantAutoMatchedName || showManualConstantPicker) && (
              <div className="space-y-2 text-left">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 block">
                  Who are you in {groupName}?
                </label>
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {constantPendingEntries.map(([slotId, slotName]) => {
                    const slotHash = constantCredential?.credential.pendingSlotEmailHashes?.[slotId];
                    const isEmailMatched = Boolean(slotHash && currentUserEmailHash && slotHash === currentUserEmailHash);
                    const isBlockedNameOnly = !slotHash;
                    const isBlockedOtherEmail = Boolean(slotHash && slotHash !== currentUserEmailHash);
                    const isDisabled = !isEmailMatched;
                    const isSelected = constantSelectedSlotId === slotId && isEmailMatched;
                    return (
                      <button
                        key={slotId}
                        type="button"
                        disabled={isDisabled}
                        onClick={() => {
                          if (isDisabled) return;
                          setConstantSelectedSlotId(slotId);
                          setError(null);
                        }}
                        className={`w-full p-3 rounded-2xl border transition-all flex items-center justify-between text-left ${
                          isDisabled
                            ? 'opacity-60 bg-slate-100 dark:bg-slate-800/30 border-slate-200 dark:border-slate-800 cursor-not-allowed text-slate-500 dark:text-slate-400'
                            : isSelected
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 text-slate-900 dark:text-white shadow-sm cursor-pointer'
                            : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                            isSelected ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                          }`}>
                            {slotName[0]?.toUpperCase() || 'M'}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{slotName}</p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400">
                              {isEmailMatched
                                ? 'Matched to your verified Gmail — link balances'
                                : isBlockedOtherEmail
                                ? 'Reserved for another Gmail address'
                                : 'Name-only slot — ask group creator to assign your Gmail first'}
                            </p>
                          </div>
                        </div>
                        <div className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                          isSelected ? 'border-emerald-600 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-600'
                        }`}>
                          {isSelected && <CheckCircle2 className="w-3.5 h-3.5" />}
                        </div>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => {
                      setConstantSelectedSlotId('__new__');
                      setError(null);
                    }}
                    className={`w-full p-3 rounded-2xl border transition-all flex items-center justify-between text-left cursor-pointer ${
                      constantSelectedSlotId === '__new__'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 text-slate-900 dark:text-white shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                        constantSelectedSlotId === '__new__' ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                      }`}>
                        +
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          Join as a New Member ({currentUser?.displayName || 'You'})
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          I&apos;m not in the list above
                        </p>
                      </div>
                    </div>
                    <div className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                      constantSelectedSlotId === '__new__' ? 'border-emerald-600 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-600'
                    }`}>
                      {constantSelectedSlotId === '__new__' && <CheckCircle2 className="w-3.5 h-3.5" />}
                    </div>
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handleJoinConstantGroup}
              disabled={claiming || (constantPendingEntries.length > 0 && !constantSelectedSlotId)}
              className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 active:scale-[0.98] text-white font-bold text-base shadow-lg shadow-emerald-900/30 flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
            >
              {claiming ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Joining Group...</span>
                </>
              ) : (
                <>
                  <UserCheck className="w-5 h-5" />
                  <span>Join {groupName}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onCancel}
              className="w-full py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Group and member selection for a legacy slot invitation */}
        {!isVerifying && !registrationReason && !constantCredential && groupName && (
          <div className="space-y-6">
            <div className="text-center space-y-1">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-400">
                <Sparkles className="w-3.5 h-3.5" /> Secure Join
              </span>
              <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight pt-1">
                {groupName}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {invitation && `Invited by ${invitation.createdByName}`}
              </p>
            </div>

            {/* Member Ambiguity Resolution */}
            <div className="space-y-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 block">
                Select your member slot
              </label>
              <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                {groupMembers.map((member) => {
                  const isSelected = selectedMemberId === member.memberId;
                  const isAlreadyClaimed = Boolean(member.uid && member.status === 'active');

                  return (
                    <div
                      key={member.memberId}
                      onClick={() => !isAlreadyClaimed && !claimStatus && setSelectedMemberId(member.memberId)}
                      className={`p-3 rounded-2xl border transition-all flex items-center justify-between cursor-pointer ${
                        isAlreadyClaimed
                          ? 'opacity-50 bg-slate-100 dark:bg-slate-800/30 border-slate-200 dark:border-slate-800 cursor-not-allowed'
                          : isSelected
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 text-slate-900 dark:text-white shadow-md'
                          : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm ${
                          isSelected ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                        }`}>
                          {member.displayName[0]?.toUpperCase() || 'M'}
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                            <span>{member.displayName}</span>
                            {isAlreadyClaimed && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">Claimed</span>
                            )}
                          </p>
                          {member.phone && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono flex items-center gap-1 mt-0.5">
                              <Phone className="w-3 h-3" /> {member.phone}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                        isSelected ? 'border-emerald-600 bg-emerald-500 text-white' : 'border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800'
                      }`}>
                        {isSelected && <CheckCircle2 className="w-3.5 h-3.5" />}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Error Message */}
            {error && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Authenticated User Status */}
            {currentUser ? (
              <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div className="text-left">
                    <p className="text-xs font-bold text-slate-900 dark:text-white">{currentUser.displayName}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{currentUser.email}</p>
                  </div>
                </div>
                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">FinSync Ji ID</span>
              </div>
            ) : (
              <div className="p-3.5 rounded-2xl bg-slate-100 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/40 flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Google Sign-In required to securely claim your group membership.</span>
              </div>
            )}

            {invitation && (
              <p className="text-xs text-slate-500 dark:text-slate-400" role="status">
                {claimStatus === 'rejected'
                  ? 'This membership request was previously declined.'
                  : claimStatus === 'completed'
                  ? 'Membership is confirmed. Continue to open the group.'
                  : 'Authorized Google accounts can join this selected member slot immediately.'}
              </p>
            )}

            {/* Claim / Join Button */}
            <button
              onClick={handleClaimMembership}
              disabled={claiming || !selectedMemberId || claimStatus === 'rejected'}
              className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 active:scale-[0.98] text-white font-bold text-base shadow-lg shadow-emerald-900/30 flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
            >
              {claiming ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Joining Group...</span>
                </>
              ) : currentUser ? (
                <>
                  <UserCheck className="w-5 h-5" />
                  <span>{claimStatus === 'completed' ? 'Continue to group' : `Accept & Join ${groupName}`}</span>
                </>
              ) : (
                <>
                  <svg className="w-5 h-5 bg-white rounded-full p-0.5" viewBox="0 0 24 24">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                  </svg>
                  <span>Sign In with Google to Join</span>
                  <ArrowRight className="w-4 h-4 ml-1" />
                </>
              )}
            </button>

            <button
              onClick={onCancel}
              className="w-full py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
