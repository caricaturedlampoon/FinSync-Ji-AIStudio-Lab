import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import {
  X,
  Crop,
  ZoomIn,
  ZoomOut,
  RotateCw,
  CheckCircle2,
  Move,
  RotateCcw,
  Upload,
} from 'lucide-react';

interface ImageCropPreviewModalProps {
  isOpen: boolean;
  imageSrc: string;
  title?: string;
  outputSize?: number;
  previewShape?: 'circle' | 'square';
  onClose: () => void;
  onCropComplete: (croppedDataUrl: string) => void;
  onCropError?: () => void;
}

export const ImageCropPreviewModal: React.FC<ImageCropPreviewModalProps> = ({
  isOpen,
  imageSrc,
  title = 'Crop & Adjust Photo',
  outputSize,
  previewShape = 'circle',
  onClose,
  onCropComplete,
  onCropError,
}) => {
  const [activeSrc, setActiveSrc] = useState<string>(imageSrc);
  const [scale, setScale] = useState<number>(1);
  const [rotation, setRotation] = useState<number>(0);
  const [offsetX, setOffsetX] = useState<number>(0);
  const [offsetY, setOffsetY] = useState<number>(0);

  // Dragging & 2-finger pinch-to-zoom state
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isPinching, setIsPinching] = useState<boolean>(false);
  const startCoordsRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const initialOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const initialPinchDistRef = useRef<number>(0);
  const initialScaleRef = useRef<number>(1);
  const modalFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveSrc(imageSrc);
      setScale(1);
      setRotation(0);
      setOffsetX(0);
      setOffsetY(0);
    }
  }, [isOpen, imageSrc]);

  useRegisterOverlay(isOpen && Boolean(activeSrc), 'image_crop_preview_modal', title, onClose);

  if (!isOpen || !activeSrc) return null;

  const handleModalFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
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
          setActiveSrc(canvas.toDataURL('image/jpeg', 0.92));
        } else {
          setActiveSrc(rawSrc);
        }
        setScale(1);
        setRotation(0);
        setOffsetX(0);
        setOffsetY(0);
      };
      img.src = rawSrc;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const getDistance = (t1: React.Touch, t2: React.Touch): number => {
    const dx = t1.clientX - t2.clientX;
    const dy = t1.clientY - t2.clientY;
    return Math.hypot(dx, dy);
  };

  // Mouse Drag Panning Handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    setIsDragging(true);
    startCoordsRef.current = { x: e.clientX, y: e.clientY };
    initialOffsetRef.current = { x: offsetX, y: offsetY };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    const dx = e.clientX - startCoordsRef.current.x;
    const dy = e.clientY - startCoordsRef.current.y;
    setOffsetX(initialOffsetRef.current.x + dx);
    setOffsetY(initialOffsetRef.current.y + dy);
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  // 2-Finger Touch Pinch-to-Zoom & Drag Panning Handlers
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      setIsPinching(false);
      setIsDragging(true);
      startCoordsRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      initialOffsetRef.current = { x: offsetX, y: offsetY };
    } else if (e.touches.length === 2) {
      setIsDragging(false);
      setIsPinching(true);
      const dist = getDistance(e.touches[0], e.touches[1]);
      initialPinchDistRef.current = dist;
      initialScaleRef.current = scale;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 1 && isDragging) {
      const dx = e.touches[0].clientX - startCoordsRef.current.x;
      const dy = e.touches[0].clientY - startCoordsRef.current.y;
      setOffsetX(initialOffsetRef.current.x + dx);
      setOffsetY(initialOffsetRef.current.y + dy);
    } else if (e.touches.length === 2 && isPinching && initialPinchDistRef.current > 0) {
      const currentDist = getDistance(e.touches[0], e.touches[1]);
      const ratio = currentDist / initialPinchDistRef.current;
      const newScale = Math.min(4.0, Math.max(0.5, initialScaleRef.current * ratio));
      setScale(Math.round(newScale * 100) / 100);
    }
  };

  const handleTouchEnd = () => {
    setIsDragging(false);
    setIsPinching(false);
  };

  // Mouse wheel zoom for desktop
  const handleWheel = (e: React.WheelEvent) => {
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    const newScale = Math.min(4.0, Math.max(0.5, scale + delta));
    setScale(Math.round(newScale * 100) / 100);
  };

  /**
   * Render cropped photo matching screen preview 1:1 pixel-for-pixel with zero shift or zoom discrepancy.
   */
  const handleApplyCrop = () => {
    const img = new Image();
    img.onerror = () => onCropError?.();
    img.onload = () => {
      // Preview container CSS size is 192px (w-48 h-48)
      const previewSize = 192;
      const dpr = outputSize ? outputSize / previewSize : window.devicePixelRatio || 1;
      const exportSize = outputSize ?? Math.round(previewSize * dpr);

      const canvas = document.createElement('canvas');
      canvas.width = exportSize;
      canvas.height = exportSize;
      const ctx = canvas.getContext('2d');

      if (!ctx) {
        onCropComplete(activeSrc);
        onClose();
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Fill background
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, exportSize, exportSize);

      ctx.save();

      // Replicate exact CSS transform matrix: translate -> scale -> rotate
      ctx.translate(exportSize / 2, exportSize / 2);
      ctx.translate(offsetX * dpr, offsetY * dpr);
      ctx.scale(scale, scale);
      ctx.rotate((rotation * Math.PI) / 180);

      // Replicate objectFit: 'contain' base dimensions inside preview box
      const baseScale = Math.min(previewSize / img.width, previewSize / img.height);
      const drawW = img.width * baseScale * dpr;
      const drawH = img.height * baseScale * dpr;

      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      const croppedUrl = canvas.toDataURL('image/jpeg', 0.92);
      onCropComplete(croppedUrl);
      onClose();
    };
    img.src = activeSrc;
  };

  const handleReset = () => {
    setScale(1);
    setRotation(0);
    setOffsetX(0);
    setOffsetY(0);
  };

  return createPortal(
    <div className="fixed inset-0 z-[999] flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col p-6 space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Crop className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Interactive Panning & Preview Window */}
        <div className="flex flex-col items-center justify-center py-2">
          <div
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onWheel={handleWheel}
            className={`relative w-48 h-48 overflow-hidden ring-4 ring-emerald-500 shadow-2xl bg-slate-950 flex items-center justify-center cursor-grab active:cursor-grabbing select-none ${previewShape === 'square' ? 'rounded-2xl' : 'rounded-full'}`}
            title="Click or touch and drag to adjust position, 2-finger pinch to zoom"
          >
            <img
              src={activeSrc}
              alt="Crop Preview"
              className="max-w-none transition-transform duration-75 pointer-events-none"
              style={{
                transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale}) rotate(${rotation}deg)`,
                maxHeight: '100%',
                maxWidth: '100%',
                objectFit: 'contain',
              }}
            />
            {/* Drag Hint Overlay */}
            <div className="absolute inset-0 bg-black/10 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity pointer-events-none">
              <div className="px-2.5 py-1 rounded-full bg-black/60 text-white text-[10px] font-bold flex items-center gap-1 backdrop-blur-xs">
                <Move className="w-3 h-3" /> Drag & Pinch to Zoom
              </div>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 mt-3 font-medium flex items-center gap-1">
            <Move className="w-3 h-3 text-emerald-500" /> 1-Finger drag to position • 2-Finger pinch to zoom
          </p>
        </div>

        {/* Adjustments Panel */}
        <div className="space-y-3 bg-slate-50 dark:bg-slate-800/50 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
          {/* Hidden File Input for Changing Photo inside Cropper */}
          <input
            ref={modalFileInputRef}
            type="file"
            accept="image/*"
            onChange={handleModalFileChange}
            className="opacity-0 w-0 h-0 absolute pointer-events-none"
          />

          {/* Rotate, Change & Reset Buttons */}
          <div className="flex items-center justify-between gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => modalFileInputRef.current?.click()}
              className="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-bold flex items-center gap-1 cursor-pointer hover:bg-emerald-100"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Change</span>
            </button>
            <button
              type="button"
              onClick={() => setRotation((prev) => (prev + 90) % 360)}
              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 shadow-xs border border-slate-200 dark:border-slate-600 flex items-center gap-1 cursor-pointer hover:bg-slate-100"
            >
              <RotateCw className="w-3.5 h-3.5" /> Rotate 90°
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
          </div>
        </div>

        {/* Modal Footer Actions */}
        <div className="flex items-center justify-end gap-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApplyCrop}
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-xs font-bold shadow-md flex items-center gap-1.5 cursor-pointer transition-all"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>Crop & Use Photo</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
