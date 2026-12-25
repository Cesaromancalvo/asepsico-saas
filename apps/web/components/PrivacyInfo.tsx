import NoticeText from './NoticeText';
import { DRAFT_NOTICE, INFO_VERSION_LABEL, LAYER2 } from '@/lib/portal-signup-texts';

/** Capa 2 de la información art. 13 (página propia, pública y sin datos). */
export default function PrivacyInfo({ info }: { info: typeof LAYER2 }) {
  return (
    <main className="portal-login ps-public ps-legal">
      <section aria-labelledby="info-title">
        <span className="eyebrow">Portal de pacientes</span>
        <p className="ps-draft" role="note">{DRAFT_NOTICE}</p>
        <h1 id="info-title" className="ps-public-title">{info.title}</h1>
        <dl className="ps-legal-list">
          {info.rows.map((row) => (
            <div key={row.term}><dt>{row.term}</dt><dd><NoticeText text={row.text} /></dd></div>
          ))}
        </dl>
        <small>Versión {INFO_VERSION_LABEL}</small>
      </section>
    </main>
  );
}
