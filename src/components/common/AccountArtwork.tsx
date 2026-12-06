import React from 'react';
import { resolveAccountArtwork } from '../../utils/accountArtwork';
import type { AccountArtworkSource } from '../../utils/accountArtwork';

interface AccountArtworkProps extends AccountArtworkSource {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  onError?: () => void;
}

const SQUARE_SIZES = {
  xs: 'w-6 h-6',
  sm: 'w-8 h-8',
  md: 'w-10 h-10',
  lg: 'w-12 h-12',
  xl: 'w-14 h-14',
};

const CARD_SIZES = {
  xs: 'w-9 h-6',
  sm: 'w-11 h-7',
  md: 'w-14 h-9',
  lg: 'w-16 h-10',
  xl: 'w-20 h-12',
};

export const AccountArtwork: React.FC<AccountArtworkProps> = ({
  name,
  type,
  customLogoUrl,
  size = 'md',
  className = '',
  onError,
}) => {
  const artwork = resolveAccountArtwork({ name, type, customLogoUrl });
  if (!artwork) return null;

  const isCredit = artwork.kind === 'credit';
  return (
    <span
      className={`${isCredit ? CARD_SIZES[size] : SQUARE_SIZES[size]} shrink-0 overflow-hidden rounded-xl border border-slate-200/80 bg-white dark:border-slate-700/80 dark:bg-slate-800 flex items-center justify-center ${className}`}
      title={artwork.alt}
    >
      <img
        src={artwork.src}
        alt={artwork.alt}
        onError={onError}
        className={`max-w-full max-h-full ${isCredit || !artwork.isCustom ? 'object-contain' : 'object-cover'} ${isCredit ? 'p-0.5' : 'p-1'}`}
      />
    </span>
  );
};
