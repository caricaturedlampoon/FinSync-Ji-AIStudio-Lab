import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ImagePlus, Loader2, Users, X } from 'lucide-react';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { GROUP_LOGO_SIZE, readGroupLogo } from '../../utils/groupLogo';
import { ImageCropPreviewModal } from '../common/ImageCropPreviewModal';

interface EditGroupModalProps {
  name: string;
  logoDataUrl?: string | null;
  onClose: () => void;
  onSave: (changes: { name?: string; logoDataUrl?: string | null }) => Promise<void>;
}

export function EditGroupModal({ name, logoDataUrl, onClose, onSave }: EditGroupModalProps) {
  const keyboardFormId = useId();
  const [original] = useState(() => ({ name, logo: logoDataUrl ?? null }));
  const [draftName, setDraftName] = useState(name);
  const [logo, setLogo] = useState(original.logo);
  const [cropSource, setCropSource] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const nameId = useId();

  const close = () => { if (!saving) onClose(); };
  useRegisterOverlay(true, 'edit_group_modal', 'Edit Group', close);

  useEffect(() => {
    if (cropSource.startsWith('blob:')) return () => URL.revokeObjectURL(cropSource);
  }, [cropSource]);

  const trimmedName = draftName.trim();
  const changed = trimmedName !== original.name || logo !== original.logo;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmedName || !changed || saving || cropSource) return;
    setSaving(true);
    setError('');
    try {
      await onSave({
        ...(trimmedName !== original.name ? { name: trimmedName } : {}),
        ...(logo !== original.logo ? { logoDataUrl: logo } : {}),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the group.');
      setSaving(false);
    }
  };

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-xs"
        onClick={close}
      >
        <div className="absolute inset-0 flex items-center justify-center keyboard-picker-viewport keyboard-aware-screen keyboard-aware-overlay">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="w-full max-w-sm rounded-2xl bg-white shadow-xl dark:bg-slate-900 flex flex-col min-h-0 max-h-full overflow-hidden"
          onClick={event => event.stopPropagation()}
        >
          <div className="mb-4 flex items-center justify-between keyboard-form-heading shrink-0 px-5 pt-4">
            <h2 id={titleId} className="font-bold text-slate-900 dark:text-white">Edit Group</h2>
            <button type="button" aria-label="Close" disabled={saving} onClick={close} className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
              <X className="h-5 w-5" />
            </button>
          </div>
          <form id={keyboardFormId} onSubmit={save} className="space-y-4 keyboard-aware-scroll overflow-y-auto overscroll-contain px-5 py-4">
            <div className="flex items-center gap-3">
              <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-2xl bg-emerald-600 text-white">
                {logo ? <img src={logo} alt="Group logo preview" className="h-full w-full object-cover" /> : <Users className="h-6 w-6" />}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => fileInput.current?.click()}
                  className="flex min-h-10 items-center gap-1.5 rounded-xl bg-slate-100 px-3 text-xs font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                >
                  <ImagePlus className="h-4 w-4" />
                  {logo ? 'Change Logo' : 'Choose Logo'}
                </button>
                {logo && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => { setLogo(null); setError(''); }}
                    className="min-h-10 px-2 text-xs font-semibold text-slate-600 dark:text-slate-300"
                  >
                    Remove Logo
                  </button>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    setError('');
                    setCropSource(URL.createObjectURL(file));
                  }}
                />
              </div>
            </div>
            <div>
              <label htmlFor={nameId} className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">Group name</label>
              <input
                id={nameId}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                value={draftName}
                maxLength={200}
                required
                disabled={saving}
                onChange={event => setDraftName(event.target.value)}
              />
            </div>
            {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
          </form>
          <div className="keyboard-form-actions modal-bottom-actions px-4 pt-3"><button
            type="submit" form={keyboardFormId}
            disabled={!trimmedName || !changed || saving || Boolean(cropSource)}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-bold text-white disabled:opacity-45"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? 'Saving…' : 'Save Changes'}
          </button></div>
        </div>
        </div>
      </div>
      {cropSource && (
        <ImageCropPreviewModal
          isOpen
          imageSrc={cropSource}
          title="Crop Group Logo"
          outputSize={GROUP_LOGO_SIZE}
          previewShape="square"
          onClose={() => setCropSource('')}
          onCropError={() => {
            setError('Could not open this image. Choose another image.');
            setCropSource('');
          }}
          onCropComplete={cropped => {
            const nextLogo = readGroupLogo(cropped);
            if (nextLogo) setLogo(nextLogo);
            else setError('Could not save this crop. Choose another image.');
          }}
        />
      )}
    </>,
    document.body,
  );
}
