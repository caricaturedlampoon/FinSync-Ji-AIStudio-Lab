import policy from '../../FinSync_Ji_Privacy_Policy.txt?raw';
import { LegalDocumentPage } from '../components/web/LegalDocumentPage';

export function PrivacyPage() {
  return <LegalDocumentPage route="privacy" text={policy} />;
}
