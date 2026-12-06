import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import {
  X,
  Camera,
  Trash2,
  User,
  Check,
  Upload,
  Crop,
  Phone,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import { ProfileAuthCard } from './ProfileAuthCard';
import { ImageCropPreviewModal } from '../common/ImageCropPreviewModal';
import { isValidIndianMobile, sanitizePhoneDigits } from '../../utils/phoneUtils';
import { getConfirmedRegisteredProfile, isRegisteredIdentityComplete, validateRegistrationInput } from '../../services/firebase/userRegistration';
import { confirmGoogleRegistration } from '../../services/firebase/authService';
import { Capacitor } from '@capacitor/core';
import { RegistrationLegalAcceptance } from './RegistrationLegalAcceptance';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

interface ProfileModalProps {
  invitationRegistration?: {
    uid: string;
    onComplete: () => void;
    onCancel: () => void;
  };
}

export const ProfileModal: React.FC<ProfileModalProps> = ({ invitationRegistration }) => {
  const {
    isProfileModalOpen,
    setIsProfileModalOpen,
    setIsProfileHubOpen,
    setIsSettingsModalOpen,
    setActiveTab,
    userProfile,
    googleUser,
    updateUserProfile,
    showToast,
  } = useApp();

  const invitationUid = invitationRegistration?.uid;
  const draftProfile = !invitationUid || userProfile.uid === invitationUid ? userProfile : undefined;
  const defaultName = invitationUid && !draftProfile && googleUser?.uid === invitationUid
    ? googleUser.displayName || '' : '';
  const [name, setName] = useState(draftProfile?.name || defaultName);
  const [mobile, setMobile] = useState(draftProfile?.mobile || '');
  const [tagline, setTagline] = useState(draftProfile?.tagline || '');
  const [avatarPreview, setAvatarPreview] = useState<string>(
    draftProfile?.avatarUrl || ''
  );
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const savingRegistration = useRef(false);
  const [isSavingRegistration, setIsSavingRegistration] = useState(false);
  const [registrationError, setRegistrationError] = useState<string | null>(null);
  const [acceptedUid, setAcceptedUid] = useState<string | null>(null);
  const isOpen = isProfileModalOpen || Boolean(invitationRegistration);
  const formId = invitationRegistration ? 'invitation-profile-form' : 'profile-form';
  const registrationUid = invitationUid || googleUser?.uid;
  const requiresAcceptance = Boolean(registrationUid && !getConfirmedRegisteredProfile(registrationUid, googleUser?.email));
  const legalAccepted = Boolean(registrationUid && acceptedUid === registrationUid);
  const draftEdited = useRef(false);
  useEffect(() => {
    setAcceptedUid(null);
    draftEdited.current = false;
  }, [isOpen, registrationUid]);

  // Interactive Cropper State
  const [isCropModalOpen, setIsCropModalOpen] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen && !draftEdited.current) {
      setName(draftProfile?.name || defaultName);
      setMobile(draftProfile?.mobile || '');
      setTagline(draftProfile?.tagline || '');
      setAvatarPreview(draftProfile?.avatarUrl || '');
    }
  }, [isOpen, registrationUid, draftProfile, defaultName]);

  const handleClose = () => {
    if (savingRegistration.current) return;
    if (invitationRegistration) invitationRegistration.onCancel();
    else setIsProfileModalOpen(false);
  };
  useRegisterOverlay(Boolean(invitationRegistration), 'invitation_profile', 'Complete Profile', handleClose);

  if (!isOpen) return null;

  /**
   * Reads selected image, downsamples large camera photos, and launches the cropper modal.
   */
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      showToast('Please upload a valid image file (PNG, JPG, WebP)', 'error');
      return;
    }

    setIsProcessingImage(true);
    showToast('Loading photo for cropping...', 'info');
    const reader = new FileReader();

    reader.onload = (event) => {
      const rawSrc = event.target?.result as string;
      const img = new Image();
      img.onload = () => {
        // Downsample camera photos to max 1024x1024 for instant 60fps cropper responsiveness
        const maxDim = 1024;
        let w = img.width;
        let h = img.height;

        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const downsampledSrc = canvas.toDataURL('image/jpeg', 0.92);
          setCropImageSrc(downsampledSrc);
        } else {
          setCropImageSrc(rawSrc);
        }

        setIsCropModalOpen(true);
        setIsProcessingImage(false);
      };

      img.onerror = () => {
        setIsProcessingImage(false);
        showToast('Error processing image', 'error');
      };

      img.src = rawSrc;
    };

    reader.onerror = () => {
      setIsProcessingImage(false);
      showToast('Error reading selected image file', 'error');
    };

    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleRemovePhoto = () => {
    setAvatarPreview('');
    showToast('Photo removed. Using initials badge', 'info');
  };

  const isSignedInWithGoogle = Boolean(googleUser?.uid);
  const isRegistrationComplete = isSignedInWithGoogle && isRegisteredIdentityComplete({
    uid: googleUser?.uid,
    email: googleUser?.email || userProfile.email,
    emailVerified: googleUser?.emailVerified,
    name: name.trim(),
    profile: { mobile: mobile.trim(), email: googleUser?.email || userProfile.email },
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRegistration.current) return;
    const trimmedName = name.trim();
    const trimmedMobile = mobile.trim();

    if (!trimmedName) {
      showToast('Please enter your name', 'error');
      return;
    }

    if (isSignedInWithGoogle) {
      const check = validateRegistrationInput({
        uid: googleUser?.uid,
        name: trimmedName,
        email: googleUser?.email || userProfile.email,
        mobile: trimmedMobile,
        emailVerified: googleUser?.emailVerified,
      });
      if (!check.valid) {
        showToast(check.error || 'Complete registration fields to continue.', 'error');
        return;
      }
    } else if (trimmedMobile && !isValidIndianMobile(trimmedMobile)) {
      showToast('Enter a valid 10-digit Indian mobile number (no +91 or 0 prefix)', 'error');
      return;
    }

    const changes = {
      name: trimmedName,
      mobile: trimmedMobile,
      tagline: tagline.trim(),
      avatarUrl: avatarPreview,
    };
    if (requiresAcceptance && !legalAccepted) {
      setRegistrationError('Agree to the Terms of Service and acknowledge the Privacy Policy to continue.');
      return;
    }
    if (registrationUid && (requiresAcceptance || invitationRegistration)) {
      savingRegistration.current = true;
      setIsSavingRegistration(true);
      setRegistrationError(null);
      try {
        const saved = await confirmGoogleRegistration(registrationUid, {
          name: trimmedName, mobile: trimmedMobile, legalAccepted,
        });
        updateUserProfile({
          ...changes, uid: saved.uid, email: saved.email, emailVerified: saved.emailVerified, registeredAt: saved.registeredAt,
        }, { silent: true, registrationConfirmed: true });
        if (invitationRegistration) {
          invitationRegistration.onComplete();
          return;
        }
      } catch (error) {
        setRegistrationError(error instanceof Error ? error.message : 'Could not complete registration. Try again when online.');
        return;
      } finally {
        savingRegistration.current = false;
        setIsSavingRegistration(false);
      }
    } else {
      updateUserProfile(changes);
    }

    setIsProfileModalOpen(false);
    setIsProfileHubOpen(false);
    setIsSettingsModalOpen(false);
    setActiveTab('home');
    showToast('Profile changes saved successfully!', 'success');
  };

  const handleAvatarClick = () => {
    if (avatarPreview) {
      setCropImageSrc(avatarPreview);
      setIsCropModalOpen(true);
    } else {
      fileInputRef.current?.click();
    }
  };

  const getInitials = (text: string) => {
    const parts = text.trim().split(/\s+/);
    if (parts.length === 0 || !parts[0]) return 'U';
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  return (
    <div className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="absolute inset-0 flex items-center justify-center keyboard-picker-viewport keyboard-aware-screen keyboard-aware-overlay">
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col min-h-0 max-h-full">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between keyboard-form-heading shrink-0 px-5 pt-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <User className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">{invitationRegistration ? 'Complete Profile' : 'Edit Profile'}</h2>
              <p className="text-xs text-slate-400">{invitationRegistration ? 'Your invitation will resume after you save.' : 'Personalize your name & profile avatar'}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              form={formId}
              disabled={isSavingRegistration}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs active:scale-95 transition-all cursor-pointer"
              title="Save Profile"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Save</span>
            </button>
            <button
              onClick={handleClose}
              disabled={isSavingRegistration}
              className="w-8 h-8 rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Form Body */}
        <form id={formId} onSubmit={handleSave} className="p-6 overflow-y-auto space-y-6 flex-1 keyboard-aware-scroll overscroll-contain px-5 py-4">
          {registrationError && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{registrationError}</p>}
          {/* Avatar Preview & Direct Device Upload */}
          <div className="flex flex-col items-center text-center">
            <div
              className="relative group cursor-pointer"
              onClick={handleAvatarClick}
              title="Tap image to crop, adjust or change photo"
            >
              {avatarPreview ? (
                <img
                  src={avatarPreview}
                  alt={name || 'Profile Avatar'}
                  className="w-24 h-24 sm:w-28 sm:h-28 rounded-full object-cover shadow-md transition-all ring-4 ring-emerald-500/30 group-hover:ring-emerald-500"
                />
              ) : (
                <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full text-white font-extrabold text-2xl sm:text-3xl flex items-center justify-center shadow-md transition-all bg-gradient-to-tr from-emerald-600 via-teal-600 to-emerald-500 ring-4 ring-emerald-500/20">
                  {getInitials(name || 'User')}
                </div>
              )}

              {/* Hover Edit Overlay Hint */}
              <div className="absolute inset-0 rounded-full bg-black/40 flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-white text-[10px] font-bold">
                <Crop className="w-5 h-5 mb-0.5 text-white" />
                <span>Tap to Edit</span>
              </div>

              {/* Upload trigger button overlay */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isProcessingImage}
                className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white shadow-lg ring-3 ring-white dark:ring-slate-900 flex items-center justify-center transition-transform hover:scale-110 active:scale-95 cursor-pointer"
                title="Upload picture from device"
              >
                <Camera className="w-4 h-4" />
              </button>
            </div>

            {/* Offscreen file input for reliable Android WebView file chooser */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="opacity-0 w-0 h-0 absolute pointer-events-none"
            />

            {/* Photo Action Buttons */}
            <div className="flex items-center gap-2 mt-4 flex-wrap justify-center">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isProcessingImage}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer border border-emerald-200 dark:border-emerald-800"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{isProcessingImage ? 'Loading...' : 'Upload New Photo'}</span>
              </button>

              {avatarPreview && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setCropImageSrc(avatarPreview);
                      setIsCropModalOpen(true);
                    }}
                    className="px-3.5 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer border border-indigo-200 dark:border-indigo-800"
                  >
                    <Crop className="w-3.5 h-3.5" />
                    <span>Crop & Adjust</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRemovePhoto}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                </>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-1.5">
              Select any photo directly from your device to preview, adjust & crop.
            </p>
          </div>

          {/* User Full Name Input */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Your Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => {
                draftEdited.current = true;
                setName(e.target.value);
              }}
              placeholder="e.g. Rohan Sharma"
              className="w-full px-4 py-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {/* 10-Digit Indian Mobile Input (No OTP / No Country Code Input) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-emerald-600" />
                <span>
                  10-Digit Indian Mobile {isSignedInWithGoogle && <span className="text-rose-500">*</span>}
                </span>
              </label>
              {isSignedInWithGoogle && (
                <span
                  className={`text-[10px] font-bold inline-flex items-center gap-1 ${
                    isRegistrationComplete
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {isRegistrationComplete ? (
                    <>
                      <ShieldCheck className="w-3 h-3" />
                      Shared Groups Ready
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3 h-3" />
                      Required for Shared Groups
                    </>
                  )}
                </span>
              )}
            </div>
            <input
              type="tel"
              inputMode="numeric"
              maxLength={10}
              required={isSignedInWithGoogle}
              value={mobile}
              onChange={(e) => {
                draftEdited.current = true;
                setMobile(sanitizePhoneDigits(e.target.value).slice(0, 10));
              }}
              placeholder="10-digit mobile e.g. 9876543210"
              className="w-full px-4 py-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm font-semibold font-mono text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <p className="text-[11px] text-slate-400">
              Entered as 10 digits without OTP or country code. Mobile numbers are unverified and may be shared with authorized group members. Personal finances and local-only groups work without sign-in.
            </p>
          </div>

          {requiresAcceptance && (
            <RegistrationLegalAcceptance
              checked={legalAccepted}
              onChange={checked => setAcceptedUid(checked ? registrationUid || null : null)}
              disabled={isSavingRegistration}
              openInNewTab={!Capacitor.isNativePlatform()}
            />
          )}

          {/* Tagline / Subtitle */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Account Label / Tagline (Optional)
            </label>
            <input
              type="text"
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder="e.g. Personal Finances, Family Vault"
              className="w-full px-4 py-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {/* Cloud Backup & Identity Account Connection */}
          {!invitationRegistration && <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Cloud Backup & Identity (Google / Email)
            </label>
            <ProfileAuthCard compact />
          </div>}

          {/* Modal Actions */}
        </form>
        <div className="flex items-center justify-end gap-3 border-t border-slate-100 dark:border-slate-800 keyboard-form-actions modal-bottom-actions px-4 py-3 text-xs">
          <button
            type="button"
            onClick={handleClose}
            disabled={isSavingRegistration}
            className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit" form={formId}
            disabled={isSavingRegistration}
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white text-xs font-bold shadow-md shadow-emerald-600/20 flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Check className="w-4 h-4" />
            <span>{isSavingRegistration ? 'Saving…' : 'Save Changes'}</span>
          </button>
        </div>
      </div>
      </div>

      {/* Reusable Image Crop & Adjustment Modal */}
      <ImageCropPreviewModal
        isOpen={isCropModalOpen}
        imageSrc={cropImageSrc}
        title="Crop & Adjust Profile Picture"
        onClose={() => setIsCropModalOpen(false)}
        onCropComplete={(croppedUrl) => {
          setAvatarPreview(croppedUrl);
          showToast('Profile photo adjusted and ready to save!', 'success');
        }}
      />
    </div>
  );
};
