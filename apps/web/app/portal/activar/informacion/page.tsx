import PrivacyInfo from '@/components/PrivacyInfo';
import { PREPARED_LAYER2 } from '@/lib/portal-signup-texts';

/** Información completa de la cuenta que prepara la consulta. */
export default function PreparedAccountPrivacyInfoPage() {
  return <PrivacyInfo info={PREPARED_LAYER2} />;
}
