import type { AccountType } from '../types';

export type AccountArtworkKind = 'bank' | 'cash' | 'credit' | 'demat';

export interface AccountArtworkSource {
  name?: string;
  type: AccountType;
  customLogoUrl?: string;
}

export interface AccountArtwork {
  src: string;
  kind: AccountArtworkKind;
  alt: string;
  isCustom?: boolean;
}

const BANK_ASSETS: Record<string, string> = {
  sbi: '/bank-logos/sbi.svg',
  'state bank of india': '/bank-logos/sbi.svg',
  pnb: '/bank-logos/pnb.svg',
  'punjab national bank': '/bank-logos/pnb.svg',
  hdfc: '/bank-logos/hdfc.svg',
  'hdfc bank': '/bank-logos/hdfc.svg',
  kotak: '/bank-logos/kotak.svg',
  'kotak mahindra bank': '/bank-logos/kotak.svg',
  icici: '/bank-logos/icici.svg',
  'icici bank': '/bank-logos/icici.svg',
  axis: '/bank-logos/axis.svg',
  'axis bank': '/bank-logos/axis.svg',
};

const CREDIT_ASSETS: Array<{ aliases: string[]; src: string }> = [
  { aliases: ['flipkart axis', 'flipkart axis card'], src: '/bank-logos/flipkart-axis.png' },
  { aliases: ['axis rupay', 'axis rupay card'], src: '/bank-logos/axis-rupay.png' },
  { aliases: ['amazon pay icici', 'amazon pay icici card', 'amazon pay icici credit card'], src: '/bank-logos/amazon-pay-icici.png' },
];

const normalizeAccountName = (name: string | undefined): string =>
  (name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ');

const matchesAlias = (name: string, alias: string): boolean =>
  name === alias || name.startsWith(`${alias} `) || name.endsWith(` ${alias}`);

export function resolveAccountArtwork(source: AccountArtworkSource): AccountArtwork | null {
  const name = normalizeAccountName(source.name);
  const alt = (source.name || (source.type === 'credit' ? 'Credit card' : 'Account')).trim();

  if (source.customLogoUrl) {
    return { src: source.customLogoUrl, kind: source.type === 'credit' ? 'credit' : source.type === 'cash' || source.type === 'wallet' ? 'cash' : source.type === 'demat' ? 'demat' : 'bank', alt, isCustom: true };
  }

  if (source.type === 'cash' || source.type === 'wallet') {
    return { src: '/bank-logos/cash.png', kind: 'cash', alt };
  }

  if (source.type === 'bank') {
    const bankAsset = Object.entries(BANK_ASSETS).find(([alias]) => matchesAlias(name, alias));
    return bankAsset ? { src: bankAsset[1], kind: 'bank', alt } : null;
  }

  if (source.type === 'credit') {
    const creditAsset = CREDIT_ASSETS.find(({ aliases }) => aliases.some(alias => matchesAlias(name, alias)));
    return { src: creditAsset?.src || '/bank-logos/customcreditcardlogo.png', kind: 'credit', alt };
  }

  if (source.type === 'demat') {
    return { src: '/bank-logos/demat.png', kind: 'demat', alt };
  }

  return null;
}
