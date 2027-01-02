import localFont from 'next/font/local';
import './globals.css';
import './design-system.css';
import './exceptional-access.css';
import './portal-signup.css';
import './platform-waitlist.css';
import './selector-fecha.css';
import './staff-notifications.css';
import './mobile-nav.css';
import './pmf-m1-m2.css';
import './citas-periodicas.css';
import './mi-jornada.css';
import DemoBanner from '@/components/DemoBanner';
import ScrollToTop from '@/components/ScrollToTop';
import SessionGuard from '@/components/SessionGuard';

// Poppins autoalojada (SIL OFL 1.1, ver public/fonts/OFL.txt) con next/font/local: Next copia los
// woff2 a /_next/static/media, los precarga y genera un respaldo métrico ajustado (sin salto al cargar).
// Sin peticiones a terceros y compatible con `output: 'export'`. Expone la variable --font-sans,
// que lee el token --font de globals.css.
const poppins = localFont({
  src: [
    { path: '../public/fonts/poppins-regular-latin.woff2', weight: '400', style: 'normal' },
    { path: '../public/fonts/poppins-medium-latin.woff2', weight: '500', style: 'normal' },
    { path: '../public/fonts/poppins-semibold-latin.woff2', weight: '600', style: 'normal' },
    { path: '../public/fonts/poppins-bold-latin.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-sans',
  display: 'swap',
  adjustFontFallback: 'Arial',
});

export const metadata = {
  title: 'AsePsico',
  description: 'Estamos construyendo AsePsico, un software para psicólogos y consultas de psicología.',
  // referrer: además de la cabecera Referrer-Policy de Render (defensa en profundidad: el id va en la query).
  referrer: 'no-referrer' as const,
  // Segunda capa además de X-Robots-Tag de Render: la app no se indexa; la web pública es asepsico.es.
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es" className={poppins.variable}>
      <body>
        <SessionGuard />
        <ScrollToTop />
        {/* Aviso fijo del piloto demo: en todas las pantallas, antes del contenido. */}
        <DemoBanner />
        {children}
      </body>
    </html>
  );
}
