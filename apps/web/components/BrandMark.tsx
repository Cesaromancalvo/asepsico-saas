/**
 * Símbolo de AsePsico (la espiral), el mismo archivo que usa la web pública
 * (apps/landing/public/img/logo-96.png). Decorativo: el nombre «AsePsico» va siempre al lado en
 * texto o en el aria-label del enlace, por eso alt="".
 */
export default function BrandMark() {
  return <img className="brand-mark" src="/img/logo-96.png" width={40} height={40} alt="" />;
}
