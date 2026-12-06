import type { ReactNode } from 'react';

interface KeyboardAwareDialogProps {
  labelledBy: string;
  backdropClassName: string;
  panelClassName: string;
  onBackdropClick?: () => void;
  children: ReactNode;
}

export function KeyboardAwareDialog({
  labelledBy,
  backdropClassName,
  panelClassName,
  onBackdropClick,
  children,
}: KeyboardAwareDialogProps) {
  return (
    <div className={`fixed inset-0 ${backdropClassName}`} onClick={onBackdropClick}>
      <div className="absolute inset-0 flex items-center justify-center keyboard-picker-viewport keyboard-aware-screen keyboard-aware-overlay">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
          className={`w-full min-h-0 flex flex-col overflow-hidden ${panelClassName}`}
          onClick={onBackdropClick ? event => event.stopPropagation() : undefined}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
