import React, { useEffect, useState, useRef } from 'react';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import packageMetadata from '../../../package.json';
import { useApp } from '../../context/AppContext';
import {
  ArrowLeft,
  X,
  Settings,
  CheckCircle2,
  Crop,
  Upload,
  Mail,
  ExternalLink,
  Sun,
  Moon,
} from 'lucide-react';
import { ProfileAuthCard } from './ProfileAuthCard';
import { ImageCropPreviewModal } from '../common/ImageCropPreviewModal';

export const ProfileHubModal: React.FC = () => {
  const {
    isProfileHubOpen,
    setIsProfileHubOpen,
    userProfile,
    updateUserProfile,
    openSettingsTab,
    showToast,
    toggleTheme,
    isDark,
  } = useApp();

  // Cropper & Image Upload State
  const [isCropModalOpen, setIsCropModalOpen] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string>('');
  const [version, setVersion] = useState(() => Capacitor.isNativePlatform() ? '' : packageMetadata.version);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let mounted = true;
    void App.getInfo().then(info => {
      if (mounted && info.version) setVersion(info.version);
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  if (!isProfileHubOpen) return null;

  const handleClose = () => {
    setIsProfileHubOpen(false);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const rawSrc = ev.target?.result as string;
      const img = new Image();
      img.onload = () => {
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
          setCropImageSrc(canvas.toDataURL('image/jpeg', 0.92));
        } else {
          setCropImageSrc(rawSrc);
        }
        setIsCropModalOpen(true);
      };
      img.src = rawSrc;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleAvatarClick = () => {
    if (userProfile.avatarUrl) {
      setCropImageSrc(userProfile.avatarUrl);
      setIsCropModalOpen(true);
    } else {
      fileInputRef.current?.click();
    }
  };

  const getInitials = (text: string) => {
    const parts = (text || '').trim().split(/\s+/);
    if (!parts[0]) return 'ME';
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col overflow-y-auto animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-screen-title"
    >
      {/* Top Sticky App Bar */}
      <header className="sticky top-0 z-30 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 transition-colors pt-safe">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleClose}
              className="p-2 -ml-2 rounded-xl text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer flex items-center gap-1.5 group"
              aria-label="Back to Dashboard"
            >
              <ArrowLeft className="w-5 h-5 group-hover:-translate-x-0.5 transition-transform" />
              <span className="text-sm font-semibold hidden sm:inline">Back</span>
            </button>
            <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />
            <div className="min-w-0">
              <h1
                id="profile-screen-title"
                className="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-tight truncate"
              >
                Profile Hub
              </h1>
            </div>
          </div>

          <div data-tour="profile-hub-topbar-actions" className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer flex items-center justify-center shadow-2xs"
              title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle Theme"
            >
              {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-indigo-600" />}
            </button>

            <button
              type="button"
              onClick={() => {
                handleClose();
                openSettingsTab('profile');
              }}
              className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60 text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span className="hidden xs:inline">Edit in Settings</span>
            </button>

            <button
              type="button"
              onClick={handleClose}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Body */}
      <main className="max-w-2xl mx-auto w-full px-4 sm:px-6 py-6 space-y-6 flex-1 pb-safe pb-36">
        {/* ========================================================= */}
        {/* FIRST CARD: USER NAME AND PROFILE PICTURE ENLARGED        */}
        {/* ========================================================= */}
        <section
          data-tour="profile-hub-card"
          aria-label="User Profile Card"
          className="p-6 sm:p-7 rounded-3xl bg-gradient-to-br from-white via-emerald-50/30 to-teal-50/20 dark:from-slate-900 dark:via-emerald-950/20 dark:to-teal-950/10 border border-emerald-500/20 dark:border-emerald-500/30 shadow-sm relative overflow-hidden"
        >
          {/* Subtle Decorative Glow */}
          <div className="absolute top-0 right-0 -mt-10 -mr-10 w-44 h-44 rounded-full bg-emerald-500/10 dark:bg-emerald-500/5 blur-2xl pointer-events-none" />

          <div className="relative flex flex-col sm:flex-row items-center sm:items-start gap-5 text-center sm:text-left">
            {/* Enlarged Avatar - Tap to Edit / Upload New */}
            <div
              className="relative shrink-0 cursor-pointer group"
              onClick={handleAvatarClick}
              title="Tap image to crop, adjust or upload new photo"
            >
              {userProfile.avatarUrl ? (
                <img
                  src={userProfile.avatarUrl}
                  alt={userProfile.name}
                  className="w-24 h-24 sm:w-28 sm:h-28 rounded-full object-cover shadow-xl transition-all ring-4 ring-emerald-500/30 group-hover:ring-emerald-500"
                />
              ) : (
                <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full text-white font-black text-3xl sm:text-4xl flex items-center justify-center shadow-xl tracking-wider transition-all bg-gradient-to-tr from-emerald-600 via-teal-600 to-emerald-500 ring-4 ring-emerald-500/30 group-hover:ring-emerald-500">
                  {getInitials(userProfile.name)}
                </div>
              )}

              {/* Hover Edit Overlay */}
              <div className="absolute inset-0 rounded-full bg-black/50 flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-white text-[11px] font-bold">
                <Crop className="w-5 h-5 mb-0.5" />
                <span>Tap to Edit</span>
              </div>

              <div className="absolute bottom-1 right-1 w-6 h-6 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900 flex items-center justify-center text-white shadow-xs">
                <CheckCircle2 className="w-3.5 h-3.5" />
              </div>
            </div>

            {/* Offscreen file input for uploading new photo */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="opacity-0 w-0 h-0 absolute pointer-events-none"
            />

            {/* Profile Info */}
            <div className="flex-1 min-w-0 flex flex-col justify-between self-stretch">
              <div className="space-y-1.5">
                <div className="flex flex-col sm:flex-row items-center justify-center sm:justify-start gap-2">
                  <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate max-w-full">
                    {userProfile.name}
                  </h2>
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 inline-flex items-center gap-1 w-fit">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    Active Profile
                  </span>
                </div>

                <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 font-medium truncate pt-1">
                  {userProfile.tagline || 'Personal Finance Account'}
                </p>
                {userProfile.email && (
                  <p className="text-xs sm:text-sm text-slate-400 dark:text-slate-500 truncate mt-0.5">
                    {userProfile.email}
                  </p>
                )}
              </div>

              {/* Action Banner: Upload New / Edit Profile */}
              <div className="mt-4 pt-3 border-t border-emerald-500/15 dark:border-emerald-500/20 flex flex-wrap items-center justify-center sm:justify-between gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-bold transition-all cursor-pointer shadow-2xs"
                >
                  <Upload className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Upload New Photo</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    handleClose();
                    openSettingsTab('profile');
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold transition-all cursor-pointer shadow-sm active:scale-95"
                >
                  <Settings className="w-4 h-4" />
                  <span>Edit Profile</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* ========================================================= */}
        {/* SIGN IN WITH GOOGLE FOR SEAMLESS CLOUD BACKUP             */}
        {/* ========================================================= */}
        <section data-tour="profile-hub-auth" aria-label="Sign In & Cloud Backup Identity">
          <ProfileAuthCard />
        </section>

        {/* ========================================================= */}
        {/* BRAND IDENTITY CARD: FINSYNC DETAILED LOGO & TAGLINE      */}
        {/* ========================================================= */}
        <section
          aria-label="FinSync App Identity"
          className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200/90 dark:border-slate-800 shadow-sm relative overflow-hidden flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left"
        >
          <div className="flex flex-col items-center shrink-0">
            <img
              src="/assets/aistudio/app_logo.png?v=1.0.5"
              alt="FinSync Ji - Log Split Track Analyse Grow"
              className="w-20 sm:w-24 h-20 sm:h-24 rounded-2xl object-cover shadow-md shrink-0 ring-1 ring-slate-200 dark:ring-slate-800"
            />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex items-center justify-center sm:justify-start gap-2">
              <h2 className="text-lg font-black tracking-tight text-slate-900 dark:text-white">FinSync Ji</h2>
            </div>
            <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 tracking-wide">
              Log • Split • Track • Analyse • Grow
            </p>
          </div>
        </section>

        {/* ========================================================= */}
        {/* SUPPORT & SUGGESTIONS FEEDBACK LINK CARD                 */}
        {/* ========================================================= */}
        <section
          data-tour="profile-hub-feedback"
          aria-label="Support & Feedback"
          className="p-6 sm:p-7 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Mail className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                Support & Suggestions
              </h3>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-relaxed mt-0.5">
                Submit bug reports, feature requests & screenshots via our feedback form.
              </p>
            </div>
          </div>

          <a
            href="https://forms.gle/ZcBrz8Fk4tkRvrfn6"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full sm:w-auto px-5 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 text-white text-xs sm:text-sm font-bold shrink-0 transition-all flex items-center justify-center gap-2 shadow-md shadow-indigo-600/20 cursor-pointer"
          >
            <span>Submit Feedback</span>
            <ExternalLink className="w-4 h-4" />
          </a>
        </section>

        {/* App Version Info */}
        <div className="text-center pt-3 pb-6 text-xs font-semibold text-slate-400 dark:text-slate-500 tracking-wider">
          <p className="profile-hub-signature mb-1 tracking-normal">
            Designed with ❤️<br />by Abhii
          </p>
          {version && <span>Version {version}</span>}
        </div>
      </main>

      {/* Image Cropper Preview Modal */}
      <ImageCropPreviewModal
        isOpen={isCropModalOpen}
        imageSrc={cropImageSrc}
        title="Crop & Adjust Profile Picture"
        onClose={() => setIsCropModalOpen(false)}
        onCropComplete={(croppedUrl) => {
          updateUserProfile({ avatarUrl: croppedUrl });
          showToast('Profile photo updated successfully!', 'success');
        }}
      />

    </div>
  );
};
