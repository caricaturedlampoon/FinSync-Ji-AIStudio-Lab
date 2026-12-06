import { useId } from 'react';
import { EXPECTED_PRODUCTION_WEBSITE } from '../../services/firebase/firebaseEnvironment';

export const LEGAL_LINKS = {
  privacy: EXPECTED_PRODUCTION_WEBSITE + '/privacy',
  terms: EXPECTED_PRODUCTION_WEBSITE + '/terms',
  accountDeletion: EXPECTED_PRODUCTION_WEBSITE + '/delete-account',
  support: 'mailto:caricaturedlampoon@gmail.com',
};

const linkClass = 'font-semibold text-emerald-700 underline dark:text-emerald-400';

export function RegistrationLegalAcceptance({
  checked, onChange, disabled, openInNewTab = true,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  openInNewTab?: boolean;
}) {
  const labelId = useId();
  const linkTarget = openInNewTab ? '_blank' : undefined;
  return (
    <div className="flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300">
      <input type="checkbox" aria-labelledby={labelId} required checked={checked} disabled={disabled}
        onChange={event => onChange(event.target.checked)} className="mt-0.5 size-4 shrink-0 accent-emerald-600" />
      <span id={labelId}>
        I agree to the <a href={LEGAL_LINKS.terms} target={linkTarget} rel="noopener noreferrer" className={linkClass}>Terms of Service</a>
        {' and acknowledge the '}<a href={LEGAL_LINKS.privacy} target={linkTarget} rel="noopener noreferrer" className={linkClass}>Privacy Policy</a>.
      </span>
    </div>
  );
}
