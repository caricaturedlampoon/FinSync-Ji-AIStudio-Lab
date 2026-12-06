import terms from '../../FinSync_Ji_Terms_of_Service.txt?raw';
import { LegalDocumentPage } from '../components/web/LegalDocumentPage';

export function TermsPage() {
  return <LegalDocumentPage route="terms" text={terms} />;
}
