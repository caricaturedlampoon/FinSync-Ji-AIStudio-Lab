import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { useApp, type BackupRestoreConfirmationKind, type BackupRestoreDecision } from '../../context/AppContext';
import {
  ShieldCheck,
  Lock,
  Download,
  Upload,
  Cloud,
  RefreshCw,
  X,
  Clock,
  ArrowLeft,
  FileCheck,
  Sparkles,
  Trash2,
  HardDrive,
  AlertTriangle,
} from 'lucide-react';
import {
  listLocalSnapshots,
  deleteLocalSnapshot,
  downloadSnapshotFile,
  LocalAutoSnapshot,
} from '../../services/autoBackupEngine';
import { DriveBackupFile } from '../../services/googleDriveService';
import { fileService } from '../../services/fileService';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

export const EncryptedBackupModal: React.FC = () => {
  const {
    isBackupModalOpen,
    setIsBackupModalOpen,
    exportEncryptedBackup,
    restoreEncryptedBackup,
    createLocalSnapshotNow,
    googleUser,
    isGoogleDriveConnected,
    connectGoogleDrive,
    backupToGoogleDrive,
    listGoogleDriveBackups,
    deleteGoogleDriveBackup,
    downloadDriveBackupFile,
    restoreFromGoogleDrive,
    settings,
    updateSettings,
    showToast,
  } = useApp();

  const [downloadingDriveId, setDownloadingDriveId] = useState<string | null>(null);
  const [isBackingUpToDrive, setIsBackingUpToDrive] = useState(false);

  // Export State
  const [isExporting, setIsExporting] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');

  // Restore State
  const [restoreFile, setRestoreFile] = useState<{ name: string; content: string; size: number } | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [fallbackPasswordRequired, setFallbackPasswordRequired] = useState(false);
  const [fallbackPasswordInput, setFallbackPasswordInput] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [restoreConfirmationOpen, setRestoreConfirmationOpen] = useState(false);
  const [restoreConfirmationKind, setRestoreConfirmationKind] = useState<BackupRestoreConfirmationKind>('coordinated');
  const restoreConfirmationRef = useRef<((decision: BackupRestoreDecision) => void) | null>(null);

  const resolveRestoreConfirmation = useCallback((decision: BackupRestoreDecision) => {
    const resolve = restoreConfirmationRef.current;
    restoreConfirmationRef.current = null;
    setRestoreConfirmationOpen(false);
    resolve?.(decision);
  }, []);
  const requestRestoreConfirmation = useCallback((kind: BackupRestoreConfirmationKind) => new Promise<BackupRestoreDecision>((resolve) => {
    if (restoreConfirmationRef.current) {
      resolve(false);
      return;
    }
    restoreConfirmationRef.current = resolve;
    setRestoreConfirmationKind(kind);
    setRestoreConfirmationOpen(true);
  }), []);
  useRegisterOverlay(restoreConfirmationOpen, 'backup_restore_confirm', 'Confirm Backup Restore', () => resolveRestoreConfirmation(false));

  // File Inspection Pre-flight State
  const [fileAnalysis, setFileAnalysis] = useState<{
    status: 'idle' | 'analyzing' | 'valid' | 'requires_passcode' | 'error';
    summary?: any;
    errorMsg?: string;
  }>({ status: 'idle' });

  // Drive Backups List State
  const [driveBackups, setDriveBackups] = useState<DriveBackupFile[]>([]);
  const [isLoadingDrive, setIsLoadingDrive] = useState(false);
  const [driveListError, setDriveListError] = useState(false);

  // Local Snapshots State
  const [localSnapshots, setLocalSnapshots] = useState<LocalAutoSnapshot[]>([]);
  const [isSnapshotWorking, setIsSnapshotWorking] = useState(false);

  // Sub-toggle state for Automatic Snapshots Card
  const [snapshotMode, setSnapshotMode] = useState<'local' | 'drive'>('local');

  // Load snapshots & drive backups on open
  useEffect(() => {
    if (isBackupModalOpen) {
      loadLocalSnapshots();
      if (isGoogleDriveConnected) {
        refreshDriveList();
      }
    }
  }, [isBackupModalOpen, isGoogleDriveConnected, settings.lastAutoBackupTimestamp]);

  const loadLocalSnapshots = async () => {
    try {
      const list = await listLocalSnapshots();
      setLocalSnapshots(list);
    } catch (e) {
      console.warn('Failed to load local snapshots:', e);
    }
  };

  const refreshDriveList = async () => {
    setIsLoadingDrive(true);
    setDriveListError(false);
    try {
      const files = await listGoogleDriveBackups();
      setDriveBackups(files);
    } catch (err: any) {
      console.warn('Drive list fetch error:', err);
      setDriveListError(true);
    } finally {
      setIsLoadingDrive(false);
    }
  };

  if (!isBackupModalOpen) return null;

  // Handlers
  const handleExport = async () => {
    setIsExporting(true);
    try {
      const pass = exportPassphrase.trim() ? exportPassphrase.trim() : undefined;
      const success = await exportEncryptedBackup(pass);
      if (success) {
        setExportPassphrase('');
        loadLocalSnapshots();
      }
    } catch {
      showToast('Export failed. Please try again.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const restoreSelectedBackup = async (selected: { name: string; content: string; size: number }) => {
    setRestoreFile(selected);
    setFallbackPasswordRequired(false);
    setFallbackPasswordInput('');
    setIsRestoring(true);

    try {
      const res = await restoreEncryptedBackup(selected.content, undefined, requestRestoreConfirmation);

      if (res.success) {
        showToast(res.message || 'Data restored successfully! Application reloaded.', 'success');
        setIsBackupModalOpen(false);
        setTimeout(() => {
          window.location.reload();
        }, 500);
      } else if (res.requiresPassword) {
        setFallbackPasswordRequired(true);
        showToast('This backup is password protected. Please enter your backup password below.', 'info');
      } else {
        showToast(res.message || 'Restore failed. Check file format.', 'error');
      }
    } catch (err: any) {
      setFallbackPasswordRequired(true);
      showToast(err?.message || 'Password required to unlock backup.', 'info');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await restoreSelectedBackup({ name: file.name, content: await file.text(), size: file.size });
    e.target.value = '';
  };

  const handleChooseBackup = async () => {
    if (isRestoring) return;
    if (Capacitor.isNativePlatform()) {
      try {
        const picked = await fileService.pickAndReadTextFile({ accept: '.finsync.enc,.enc,application/octet-stream' });
        if (picked) await restoreSelectedBackup({ name: picked.filename, content: picked.content, size: new Blob([picked.content]).size });
      } catch (error: any) {
        showToast(error?.message || 'Unable to open the backup document picker.', 'error');
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreFile) {
      showToast('Please select a backup file first.', 'error');
      return;
    }

    setIsRestoring(true);
    try {
      const pass = fallbackPasswordRequired ? fallbackPasswordInput.trim() : undefined;
      const res = await restoreEncryptedBackup(restoreFile.content, pass, requestRestoreConfirmation);

      if (res.success) {
        showToast(res.message || 'Data restored successfully! Application reloaded.', 'success');
        setIsBackupModalOpen(false);
        setTimeout(() => {
          window.location.reload();
        }, 500);
      } else if (res.requiresPassword) {
        setFallbackPasswordRequired(true);
        showToast(res.message || 'Incorrect password or PIN. Please try again.', 'error');
      } else {
        showToast(res.message || 'Restore failed. Check password/file.', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Restore error. Check password.', 'error');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleCreateSnapshotNow = async () => {
    setIsSnapshotWorking(true);
    try {
      const success = await createLocalSnapshotNow('Manual Snapshot');
      if (success) {
        showToast('Local snapshot created & saved to vault!', 'success');
        loadLocalSnapshots();
      }
    } catch {
      showToast('Failed to create snapshot', 'error');
    } finally {
      setIsSnapshotWorking(false);
    }
  };

  const handleDeleteSnapshot = async (id: string) => {
    await deleteLocalSnapshot(id);
    loadLocalSnapshots();
    showToast('Snapshot removed from local device vault', 'info');
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-50 dark:bg-slate-950 flex flex-col h-[100dvh] w-full overflow-hidden animate-in fade-in duration-200 font-sans">
      {restoreConfirmationOpen && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-sm" role="presentation">
          <div role="dialog" aria-modal="true" aria-labelledby="backup-restore-confirm-title" className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start gap-3">
              <div className="grid size-10 shrink-0 place-items-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"><AlertTriangle className="size-5" aria-hidden="true" /></div>
              <div className="min-w-0 space-y-2">
                {restoreConfirmationKind === 'legacy-personal' ? (
                  <>
                    <h2 id="backup-restore-confirm-title" className="text-base font-extrabold text-slate-900 dark:text-white">Older backup detected</h2>
                    <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">This backup contains personal finance data but does not include Group Expenses data. Choose how you would like to handle your existing Group Expenses.</p>
                    <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      <li>Retaining existing Group Expenses is recommended and keeps shared history unchanged.</li>
                      <li>Reset removes only eligible unpublished local Group Expenses. Shared online groups are not changed and may sync again.</li>
                      <li>Pending or unsynchronized operations and unresolved conflicts block reset; no data is changed when reset is refused.</li>
                      <li>Your personal finance records will be replaced by the backup after you choose an option.</li>
                    </ul>
                  </>
                ) : (
                  <>
                    <h2 id="backup-restore-confirm-title" className="text-base font-extrabold text-slate-900 dark:text-white">Restore backup?</h2>
                    <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">Newer local data will be replaced.</p>
                    <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      <li>Unpublished local groups missing from this backup, including generated group records, will be removed.</li>
                      <li>Pending synchronization or unresolved conflicts will prevent restoration.</li>
                      <li>Published groups remain governed by current cloud state.</li>
                    </ul>
                  </>
                )}
              </div>
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => resolveRestoreConfirmation(false)} className="min-h-11 rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Cancel</button>
              {restoreConfirmationKind === 'legacy-personal' ? (
                <>
                  <button type="button" onClick={() => resolveRestoreConfirmation('reset')} className="min-h-11 rounded-xl border border-amber-300 px-4 py-2 text-sm font-bold text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-950/40">Reset local Group Expenses</button>
                  <button type="button" autoFocus onClick={() => resolveRestoreConfirmation('retain')} className="min-h-11 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-emerald-500">Retain existing Group Expenses</button>
                </>
              ) : (
                <button type="button" onClick={() => resolveRestoreConfirmation(true)} className="min-h-11 rounded-xl bg-amber-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-amber-500">Restore backup</button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Restoring Animation Overlay */}
      {(downloadingDriveId || isRestoring) && (
        <div
          className="fixed inset-0 z-70 flex flex-col items-center justify-center p-6 bg-slate-950/90 backdrop-blur-md text-white space-y-4 pointer-events-auto"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-16 h-16 rounded-3xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
            <Cloud className="w-8 h-8 animate-bounce" />
          </div>
          <div className="text-center space-y-1">
            <h3 className="text-lg font-bold text-white">Restoring Financial Ledger</h3>
            <p className="text-xs text-slate-300 font-mono">
              Downloading & restoring database records from Google Drive...
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <RefreshCw className="w-4 h-4 animate-spin" />
            <span>Rebuilding accounts, passbooks & portfolios...</span>
          </div>
        </div>
      )}
      {/* 1. Header (Sticky Top Bar) */}
      <header className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 pt-safe py-4 flex items-center justify-between gap-3 shadow-2xs z-20">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setIsBackupModalOpen(false)}
            className="p-2 -ml-1.5 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            aria-label="Back / Close"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
                Backup & Restore
              </h1>
              <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 shrink-0">
                AES-256
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {googleUser && (
            <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <span className="max-w-[140px] truncate font-medium">{googleUser.email}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => setIsBackupModalOpen(false)}
            className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* 2. Full-Screen Vertical Scrollable Content Area */}
      <div className="flex-1 overflow-y-auto overscroll-contain pb-safe min-h-0 bg-slate-50 dark:bg-slate-950">
        <div className="max-w-3xl mx-auto w-full px-4 sm:px-6 py-5 sm:py-6 space-y-6 pb-safe pb-28">

          {/* Info Banner Above Cards */}
          <div className="p-4 rounded-2xl bg-emerald-500/10 dark:bg-emerald-950/40 border border-emerald-500/20 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p>
                All backups are encrypted with AES-256-GCM (<span className="font-mono">.finsync.enc</span>).
              </p>
              <p className="text-[11px] text-emerald-800/90 dark:text-emerald-300/90 leading-relaxed">
                <strong>Confidentiality tip:</strong> Passwordless exports use app-level key wrapping for offline recovery across reinstalls, which is not private against someone with access to the app bundle and the backup file. Enter a Custom Encryption Password below whenever storing backups in untrusted locations.
              </p>
            </div>
          </div>

          {/* ========================================================= */}
          {/* CARD 1: LOCAL BACKUP                                     */}
          {/* ========================================================= */}
          <section className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="space-y-3 border-b border-slate-100 dark:border-slate-800 pb-3.5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Local Backup
                  </h3>
                </div>
              </div>

              <div className="space-y-2.5">
                <div>
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                    Optional Custom Encryption Password (recommended for cross-device portable backups)
                  </label>
                  <input
                    type="password"
                    value={exportPassphrase}
                    onChange={(e) => setExportPassphrase(e.target.value)}
                    placeholder="Leave blank for standard encrypted backup"
                    className="w-full sm:max-w-sm px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={isExporting}
                  className="w-full sm:w-auto px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white text-xs font-bold rounded-2xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isExporting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  <span>Export Backup File (.finsync.enc)</span>
                </button>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Saved to <span className="font-semibold text-slate-700 dark:text-slate-300">Downloads/FinSync Backups</span> outside app storage, so it stays safe even if app data is cleared.
                </p>
              </div>
            </div>

            {/* Restore from File Section */}
            <div className="space-y-3">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                Restore from Local Backup File (.finsync.enc)
              </span>

              <form onSubmit={handleRestore} className="space-y-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".finsync.enc,.enc,application/octet-stream,*/*"
                  onChange={handleFileChange}
                  className="opacity-0 w-0 h-0 absolute pointer-events-none"
                />

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <button
                    type="button"
                    onClick={handleChooseBackup}
                    className="flex-1 flex items-center justify-center gap-2 p-3 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer transition-colors truncate"
                  >
                    <FileCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="truncate">
                      {restoreFile ? restoreFile.name : 'Choose Backup File (.finsync.enc)...'}
                    </span>
                  </button>

                  {restoreFile && (
                    <span className="text-xs text-slate-400 font-mono shrink-0 text-center">
                      {(restoreFile.size / 1024).toFixed(1)} KB
                    </span>
                  )}
                </div>

                {/* Password Input if Required */}
                {fallbackPasswordRequired && (
                  <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                    <label className="text-xs font-bold text-amber-900 dark:text-amber-200 block">
                      Enter Encryption Password or PIN:
                    </label>
                    <input
                      type="password"
                      required
                      value={fallbackPasswordInput}
                      onChange={(e) => setFallbackPasswordInput(e.target.value)}
                      placeholder="Password or PIN"
                      className="w-full px-3.5 py-2 bg-white dark:bg-slate-900 border border-amber-500/40 rounded-xl text-xs font-mono text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                )}

                {/* Restore Submit Button */}
                {restoreFile && (
                  <button
                    type="submit"
                    disabled={isRestoring}
                    className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md shadow-emerald-600/20 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {isRestoring ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                    <span>Confirm Restore & Overwrite</span>
                  </button>
                )}
              </form>
            </div>
          </section>

          {/* ========================================================= */}
          {/* CARD 2: GOOGLE DRIVE BACKUP                               */}
          {/* ========================================================= */}
          <section className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="space-y-3 border-b border-slate-100 dark:border-slate-800 pb-3.5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Cloud className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Google Drive Backup
                  </h3>
                </div>
              </div>

              {!isGoogleDriveConnected ? (
                <button
                  type="button"
                  onClick={() => connectGoogleDrive()}
                  className="w-full sm:w-auto px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-2xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>Connect Google Drive</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    if (isBackingUpToDrive) return;
                    setIsBackingUpToDrive(true);
                    try {
                      await backupToGoogleDrive();
                      showToast('Backup saved to Google Drive!', 'success');
                      refreshDriveList();
                    } catch {
                      showToast('Drive backup failed', 'error');
                    } finally {
                      setIsBackingUpToDrive(false);
                    }
                  }}
                  disabled={isBackingUpToDrive}
                  className="w-full sm:w-auto px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-2xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-wait disabled:opacity-70"
                >
                  {isBackingUpToDrive ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
                  <span>{isBackingUpToDrive ? 'Backing up…' : 'Backup to Drive Now'}</span>
                </button>
              )}
            </div>

            {/* Google Drive Backups List */}
            {isGoogleDriveConnected && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Google Drive Cloud Backups ({driveBackups.length})
                  </span>
                  <button
                    type="button"
                    onClick={refreshDriveList}
                    className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingDrive ? 'animate-spin' : ''}`} />
                    <span>Refresh List</span>
                  </button>
                </div>

                {driveBackups.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-2">
                    {isLoadingDrive
                      ? 'Fetching Drive list...'
                      : driveListError
                        ? 'Cloud backup list unavailable. Last known status is preserved.'
                        : 'No cloud backups found on Google Drive.'}
                  </p>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {driveBackups.map((file) => (
                      <div
                        key={file.id}
                        className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 dark:text-white truncate">
                            {file.name}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Created: {new Date(file.createdTime).toLocaleString()}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              setDownloadingDriveId(file.id);
                              try {
                                const res = await restoreFromGoogleDrive(file.id, undefined, requestRestoreConfirmation);
                                if (res.success) {
                                  showToast(res.message || 'Successfully restored ledger from Google Drive backup!', 'success');
                                  setIsBackupModalOpen(false);
                                  setTimeout(() => {
                                    window.location.reload();
                                  }, 400);
                                } else {
                                  showToast(
                                    res.message ||
                                      (res.requiresPassword
                                        ? 'This Drive backup is password protected. Download the file and restore using your backup password.'
                                        : 'Failed to restore drive backup. Try downloading the file and restoring with your custom password if encrypted with one.'),
                                    'error',
                                  );
                                }
                              } catch (err: any) {
                                console.error('Drive restore error:', err);
                                showToast(err?.message || 'Failed to restore drive backup file', 'error');
                              } finally {
                                setDownloadingDriveId(null);
                              }
                            }}
                            disabled={downloadingDriveId === file.id}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold text-[11px] shadow-2xs hover:bg-emerald-500 cursor-pointer disabled:opacity-50"
                          >
                            {downloadingDriveId === file.id ? 'Restoring...' : 'Restore'}
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await deleteGoogleDriveBackup(file.id);
                                showToast('Deleted backup from Google Drive', 'info');
                                refreshDriveList();
                              } catch {
                                showToast('Failed to delete drive file', 'error');
                              }
                            }}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Delete Drive File"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ========================================================= */}
          {/* CARD 3: AUTOMATIC SNAPSHOTS                               */}
          {/* ========================================================= */}
          <section className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
            <div className="space-y-3 border-b border-slate-100 dark:border-slate-800 pb-3.5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Automatic Snapshots
                  </h3>
                </div>
              </div>

              <button
                type="button"
                onClick={handleCreateSnapshotNow}
                disabled={isSnapshotWorking}
                className="w-full sm:w-auto px-4 py-2.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-2xl shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isSnapshotWorking ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>Create Instant Snapshot</span>
              </button>
            </div>

            {/* Schedule Selector */}
            <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                Snapshot Schedule
              </span>
              <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold">
                {(['off', 'daily', 'weekly'] as const).map((sched) => (
                  <button
                    key={sched}
                    type="button"
                    onClick={() => updateSettings({ autoBackupSchedule: sched })}
                    className={`px-3 py-1 rounded-lg capitalize transition-all cursor-pointer ${
                      (settings.autoBackupSchedule || 'daily') === sched
                        ? 'bg-purple-600 text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {sched}
                  </button>
                ))}
              </div>
            </div>

            {/* Storage Destination Selector */}
            <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                Storage Destination
              </span>
              <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold">
                {(['both', 'local', 'google_drive'] as const).map((tgt) => (
                  <button
                    key={tgt}
                    type="button"
                    onClick={() => updateSettings({ autoBackupTarget: tgt })}
                    className={`px-2.5 py-1 rounded-lg capitalize transition-all cursor-pointer ${
                      (settings.autoBackupTarget || 'both') === tgt
                        ? 'bg-purple-600 text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tgt === 'google_drive' ? 'Drive Only' : tgt === 'both' ? 'Both' : 'Vault Only'}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
              Keeps up to 10 automatic backups on Google Drive (oldest deleted when an 11th is added) and 14 local snapshots.
            </p>

            {/* Sub-toggle Buttons: Local Snapshots vs Drive Snapshots */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSnapshotMode('local')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                  snapshotMode === 'local'
                    ? 'bg-purple-600 text-white shadow-2xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>Local Snapshots ({localSnapshots.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setSnapshotMode('drive')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                  snapshotMode === 'drive'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>Drive Snapshots ({driveBackups.length})</span>
              </button>
            </div>

            {/* Snapshot List Content */}
            {snapshotMode === 'local' ? (
              /* Local Vault Snapshots List */
              <div className="space-y-2 pt-1">
                {localSnapshots.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-2">No local snapshots created yet.</p>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {localSnapshots.map((snap) => (
                      <div
                        key={snap.id}
                        className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 dark:text-white truncate">
                            {snap.note || 'Snapshot'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {new Date(snap.timestamp).toLocaleString()} · {(snap.sizeBytes / 1024).toFixed(1)} KB
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void downloadSnapshotFile(snap.id).catch(error => {
                              showToast(error instanceof Error ? error.message : 'Could not export the snapshot.', 'error');
                            })}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-purple-600 cursor-pointer"
                            title="Download Snapshot"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteSnapshot(snap.id)}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Delete Snapshot"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              /* Drive Automated Snapshots List */
              <div className="space-y-2 pt-1">
                {!isGoogleDriveConnected ? (
                  <p className="text-xs text-slate-400 italic py-2">Connect Google Drive to view cloud snapshots.</p>
                ) : driveBackups.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-2">
                    {isLoadingDrive ? 'Fetching Drive list...' : 'No Drive snapshots found.'}
                  </p>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {driveBackups.map((file) => (
                      <div
                        key={file.id}
                        className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 dark:text-white truncate">
                            {file.name}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Created: {new Date(file.createdTime).toLocaleString()}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              setDownloadingDriveId(file.id);
                              try {
                                const res = await restoreFromGoogleDrive(file.id, undefined, requestRestoreConfirmation);
                                if (res.success) {
                                  showToast(res.message || 'Successfully restored ledger from Google Drive snapshot!', 'success');
                                  setIsBackupModalOpen(false);
                                  setTimeout(() => {
                                    window.location.reload();
                                  }, 400);
                                } else {
                                  showToast(
                                    res.message ||
                                      (res.requiresPassword
                                        ? 'This Drive snapshot is password protected. Download and restore it using your backup password.'
                                        : 'Failed to restore drive snapshot. Try downloading and restoring manually if password-locked.'),
                                    'error',
                                  );
                                }
                              } catch (err: any) {
                                showToast(err?.message || 'Failed to restore drive snapshot', 'error');
                              } finally {
                                setDownloadingDriveId(null);
                              }
                            }}
                            disabled={downloadingDriveId === file.id}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold text-[11px] shadow-2xs hover:bg-emerald-500 cursor-pointer disabled:opacity-50"
                          >
                            {downloadingDriveId === file.id ? 'Restoring...' : 'Restore'}
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              setDownloadingDriveId(file.id);
                              try {
                                await downloadDriveBackupFile(file.id, file.name);
                              } catch {
                                showToast('Failed to download drive file', 'error');
                              } finally {
                                setDownloadingDriveId(null);
                              }
                            }}
                            disabled={downloadingDriveId === file.id}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-blue-600 cursor-pointer"
                            title="Download Snapshot"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await deleteGoogleDriveBackup(file.id);
                                showToast('Deleted snapshot from Google Drive', 'info');
                                refreshDriveList();
                              } catch {
                                showToast('Failed to delete drive file', 'error');
                              }
                            }}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Delete Drive File"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

        </div>
      </div>
    </div>
  );
};
