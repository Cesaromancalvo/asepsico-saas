import PrivacyInfo from '@/components/PrivacyInfo';
import { LAYER2 } from '@/lib/portal-signup-texts';

/** Información completa del alta por QR. */
export default function SignupPrivacyInfoPage() {
  return <PrivacyInfo info={LAYER2} />;
}
