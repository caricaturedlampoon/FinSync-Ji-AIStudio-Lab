import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Edit3, Calendar as CalendarIcon, X } from 'lucide-react';
import { useRegisterWebOverlay } from '../../context/SplitWebContext';

interface MaterialDatePickerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (date: Date, formattedString: string) => void;
  initialDate?: Date | string;
  title?: string;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const MONTH_NAMES_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

const DAY_NAMES_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export const formatToM3Date = (d: Date): string => {
  const day = String(d.getDate()).padStart(2, '0');
  const month = MONTH_NAMES_SHORT[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
};

export const parseInputOrDate = (val?: Date | string): Date => {
  if (!val) return new Date();
  if (val instanceof Date && !isNaN(val.getTime())) return val;
  if (typeof val === 'string') {
    // If YYYY-MM-DD
    const parts = val.split('-');
    if (parts.length === 3) {
      const parsed = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
      if (!isNaN(parsed.getTime())) return parsed;
    }
    const standard = new Date(val);
    if (!isNaN(standard.getTime())) return standard;
  }
  return new Date();
};

export const MaterialDatePickerDialog: React.FC<MaterialDatePickerDialogProps> = ({
  isOpen,
  onClose,
  onSelect,
  initialDate,
}) => {
  const parsedInitial = useMemo(() => parseInputOrDate(initialDate), [initialDate]);
  const [selectedDate, setSelectedDate] = useState<Date>(() => parsedInitial);
  const [viewYear, setViewYear] = useState<number>(() => parsedInitial.getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(() => parsedInitial.getMonth());
  const [isYearPicker, setIsYearPicker] = useState<boolean>(false);
  const [manualInputMode, setManualInputMode] = useState<boolean>(false);
  const [manualDateText, setManualDateText] = useState<string>('');
  const [slideDirection, setSlideDirection] = useState<'left' | 'right' | null>(null);

  // Touch swipe state for month switching
  const touchStartRef = React.useRef<{ x: number; y: number; time: number } | null>(null);
  const activeYearRef = React.useRef<HTMLButtonElement | null>(null);

  // Auto-scroll active year into view when year picker opens
  React.useEffect(() => {
    if (isYearPicker && activeYearRef.current) {
      activeYearRef.current.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }, [isYearPicker]);

  useRegisterWebOverlay(isOpen, 'material_date_picker', 'Date Picker Dialog', onClose);

  // Sync state if initialDate changes or opens
  React.useEffect(() => {
    if (isOpen) {
      const base = parseInputOrDate(initialDate);
      setSelectedDate(base);
      setViewYear(base.getFullYear());
      setViewMonth(base.getMonth());
      setIsYearPicker(false);
      setManualInputMode(false);
      setManualDateText(formatToM3Date(base));
      setSlideDirection(null);
    }
  }, [isOpen, initialDate]);

  // Calendar math
  const daysInMonth = useMemo(() => {
    return new Date(viewYear, viewMonth + 1, 0).getDate();
  }, [viewYear, viewMonth]);

  const firstDayOfWeek = useMemo(() => {
    return new Date(viewYear, viewMonth, 1).getDay();
  }, [viewYear, viewMonth]);

  const prevMonthDays = useMemo(() => {
    return new Date(viewYear, viewMonth, 0).getDate();
  }, [viewYear, viewMonth]);

  const handlePrevMonth = () => {
    setSlideDirection('right');
    setTimeout(() => setSlideDirection(null), 180);
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    setSlideDirection('left');
    setTimeout(() => setSlideDirection(null), 180);
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (isYearPicker || manualInputMode) return;
    const touch = e.touches[0];
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
    };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || isYearPicker || manualInputMode) return;
    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - touchStartRef.current.x;
    const deltaY = touch.clientY - touchStartRef.current.y;
    const elapsed = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;

    // Minimum swipe distance of 40px, mostly horizontal, within 600ms
    if (Math.abs(deltaX) > 40 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2 && elapsed < 600) {
      if (deltaX > 0) {
        // Swiped right -> go to previous month
        handlePrevMonth();
      } else {
        // Swiped left -> go to next month
        handleNextMonth();
      }
    }
  };

  const handleDaySelect = (day: number) => {
    const newDate = new Date(viewYear, viewMonth, day);
    setSelectedDate(newDate);
    setManualDateText(formatToM3Date(newDate));
  };

  const handleYearSelect = (year: number) => {
    setViewYear(year);
    setIsYearPicker(false);
  };

  const handleConfirm = () => {
    if (manualInputMode) {
      const parsed = new Date(manualDateText);
      if (!isNaN(parsed.getTime())) {
        onSelect(parsed, formatToM3Date(parsed));
        onClose();
        return;
      }
    }
    onSelect(selectedDate, formatToM3Date(selectedDate));
    onClose();
  };

  // Header display string e.g. "Sun, 25 Oct 2026"
  const headerPreview = selectedDate.toLocaleDateString('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  // Generate years for year selector (1980 to 2050)
  const years = useMemo(() => {
    const startYear = 1980;
    const endYear = 2050;
    return Array.from({ length: endYear - startYear + 1 }, (_, i) => startYear + i);
  }, []);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[350] flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 animate-in fade-in duration-150 isolate overscroll-contain touch-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[340px] h-[456px] bg-slate-900 border border-slate-800 text-slate-100 rounded-3xl shadow-2xl overflow-hidden flex flex-col justify-between"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Title & Date Preview */}
        <div className="p-5 pb-4 border-b border-slate-800 bg-slate-900 shrink-0">
          <div className="flex items-center justify-between text-[11px] font-bold tracking-widest text-slate-400 uppercase">
            <span>SELECT DATE</span>
            <button
              type="button"
              onClick={() => setManualInputMode(!manualInputMode)}
              className="p-1 text-slate-400 hover:text-amber-400 transition-colors"
              title={manualInputMode ? 'Switch to Calendar' : 'Manual text input'}
            >
              {manualInputMode ? <CalendarIcon className="w-4 h-4" /> : <Edit3 className="w-4 h-4" />}
            </button>
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-white flex items-center justify-between">
            <span>{headerPreview}</span>
          </div>
        </div>

        {/* Content: Manual text mode OR Calendar grid */}
        {manualInputMode ? (
          <div className="p-6 space-y-3 h-[286px] flex flex-col justify-start">
            <label className="text-xs font-semibold text-slate-400">Date (e.g. 25 Oct 2026 or YYYY-MM-DD)</label>
            <input
              type="text"
              value={manualDateText}
              onChange={(e) => setManualDateText(e.target.value)}
              placeholder="e.g. 25 Oct 2026"
              className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-sm font-bold text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              autoFocus
            />
            <p className="text-[11px] text-slate-500">
              Format: Day Month Year (e.g. 25 Oct 2026)
            </p>
          </div>
        ) : (
          <div
            className="p-4 flex-1 flex flex-col justify-between select-none touch-pan-y h-[286px] overflow-hidden"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {/* Month/Year Navigation */}
            <div className="flex items-center justify-between px-1 mb-1 shrink-0">
              <button
                type="button"
                onClick={() => setIsYearPicker(!isYearPicker)}
                className="text-sm font-bold text-slate-200 hover:text-amber-400 flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-slate-800/80 transition-colors cursor-pointer"
              >
                <span>{MONTH_NAMES[viewMonth]} {viewYear}</span>
                <ChevronRight className={`w-3.5 h-3.5 transition-transform ${isYearPicker ? 'rotate-90' : ''}`} />
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handlePrevMonth}
                  className="p-1.5 rounded-full hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer active:scale-90"
                  title="Previous month (or swipe right)"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleNextMonth}
                  className="p-1.5 rounded-full hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer active:scale-90"
                  title="Next month (or swipe left)"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Year Picker Grid */}
            {isYearPicker ? (
              <div className="grid grid-cols-3 gap-2 py-2 h-[240px] overflow-y-auto">
                {years.map((y) => (
                  <button
                    key={y}
                    ref={y === viewYear ? activeYearRef : null}
                    type="button"
                    onClick={() => handleYearSelect(y)}
                    className={`py-2 text-xs font-bold rounded-xl transition-all cursor-pointer ${
                      y === viewYear
                        ? 'bg-amber-500 text-white shadow-xs'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {y}
                  </button>
                ))}
              </div>
            ) : (
              <div className={`transition-all duration-150 h-[240px] flex flex-col justify-between ${slideDirection === 'left' ? 'animate-in slide-in-from-right-4' : slideDirection === 'right' ? 'animate-in slide-in-from-left-4' : ''}`}>
                {/* Days of Week Header */}
                <div className="grid grid-cols-7 text-center mb-1 shrink-0">
                  {DAY_NAMES_SHORT.map((dayName, idx) => (
                    <div key={idx} className="text-[11px] font-semibold text-slate-500 py-0.5">
                      {dayName}
                    </div>
                  ))}
                </div>

                {/* Days Grid - Standardized exactly 6-week layout (42 cells) with fixed row height to eliminate any jumpiness */}
                <div
                  className="grid grid-cols-7 gap-y-1 text-center h-[216px] content-start"
                  style={{ gridTemplateRows: 'repeat(6, 32px)' }}
                >
                  {/* Previous month trailing days */}
                  {Array.from({ length: firstDayOfWeek }).map((_, idx) => {
                    const prevDayNum = prevMonthDays - firstDayOfWeek + idx + 1;
                    return (
                      <button
                        key={`prev-${idx}`}
                        type="button"
                        onClick={() => {
                          const prevM = viewMonth === 0 ? 11 : viewMonth - 1;
                          const prevY = viewMonth === 0 ? viewYear - 1 : viewYear;
                          const newDate = new Date(prevY, prevM, prevDayNum);
                          handlePrevMonth();
                          setSelectedDate(newDate);
                          setManualDateText(formatToM3Date(newDate));
                        }}
                        className="w-8 h-8 mx-auto rounded-full flex items-center justify-center text-xs text-slate-600 hover:text-slate-400 hover:bg-slate-800/40 select-none opacity-40 transition-colors cursor-pointer"
                      >
                        {prevDayNum}
                      </button>
                    );
                  })}

                  {/* Current month days */}
                  {Array.from({ length: daysInMonth }).map((_, idx) => {
                    const dayNum = idx + 1;
                    const isSelected =
                      selectedDate.getDate() === dayNum &&
                      selectedDate.getMonth() === viewMonth &&
                      selectedDate.getFullYear() === viewYear;
                    const isToday =
                      new Date().getDate() === dayNum &&
                      new Date().getMonth() === viewMonth &&
                      new Date().getFullYear() === viewYear;

                    return (
                      <button
                        key={dayNum}
                        type="button"
                        onClick={() => handleDaySelect(dayNum)}
                        className={`w-8 h-8 mx-auto rounded-full flex items-center justify-center text-xs font-semibold transition-all cursor-pointer relative ${
                          isSelected
                            ? 'bg-amber-500 text-white font-bold shadow-md shadow-amber-500/20'
                            : isToday
                            ? 'border border-amber-500 text-amber-400 hover:bg-slate-800'
                            : 'text-slate-200 hover:bg-slate-800'
                        }`}
                      >
                        {dayNum}
                      </button>
                    );
                  })}

                  {/* Next month leading days to guarantee fixed 42-cell (6 weeks) height */}
                  {Array.from({
                    length: Math.max(0, 42 - (firstDayOfWeek + daysInMonth)),
                  }).map((_, idx) => {
                    const nextDayNum = idx + 1;
                    return (
                      <button
                        key={`next-${idx}`}
                        type="button"
                        onClick={() => {
                          const nextM = viewMonth === 11 ? 0 : viewMonth + 1;
                          const nextY = viewMonth === 11 ? viewYear + 1 : viewYear;
                          const newDate = new Date(nextY, nextM, nextDayNum);
                          handleNextMonth();
                          setSelectedDate(newDate);
                          setManualDateText(formatToM3Date(newDate));
                        }}
                        className="w-8 h-8 mx-auto rounded-full flex items-center justify-center text-xs text-slate-600 hover:text-slate-400 hover:bg-slate-800/40 select-none opacity-40 transition-colors cursor-pointer"
                      >
                        {nextDayNum}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Bottom Actions: TODAY quick-select, CANCEL and OK */}
        <div className="px-5 py-3 border-t border-slate-800/80 bg-slate-900/60 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 text-[10px] text-slate-500 font-medium">
            <span className="hidden xs:inline">Swipe ◄ ► for months</span>
            <button
              type="button"
              onClick={() => {
                const today = new Date();
                setSelectedDate(today);
                setViewYear(today.getFullYear());
                setViewMonth(today.getMonth());
                setManualDateText(formatToM3Date(today));
              }}
              className="text-[11px] font-bold text-amber-400 hover:text-amber-300 px-2 py-1 rounded-lg hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              Today
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-bold text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-colors uppercase cursor-pointer"
            >
              CANCEL
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="px-5 py-2 text-xs font-bold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-xl shadow-md shadow-amber-500/20 transition-all uppercase cursor-pointer active:scale-95"
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
