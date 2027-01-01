'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { SESSION_EXPIRED_EVENT } from '../lib/api';
import { currentPath, loginHref } from '../lib/login-redirect';
import { pendingLabel, PENDING_REQUESTS_EVENT } from '../lib/booking';
import { fetchPendingCount } from '../lib/booking-client';
import { isAdminRole, isStaffWithProcessAccess, ROLE_LABEL, useViewer } from '../lib/clinical';
import { useTermsStatus } from '../lib/legal';
import { PANEL_PATH, usePlatformAdmin } from '../lib/platform-waitlist';
import { useTrialSpace } from '../lib/environment';
import { useMenuFold } from '../lib/menu-fold';
import { PATIENT_REMINDERS_PATH } from '../lib/patient-reminders';
import Icon, { IconName } from './Icon';
import MobileAccount, { ACCOUNT_PATH } from './MobileAccount';
import MobileNav from './MobileNav';
import { BellButton, NotificationPanel, useNotificationBell } from './NotificationBell';
import BrandMark from './BrandMark';
import SessionExpiredBanner from './SessionExpiredBanner';
import { useStaffLogout } from './useLogout';
const TERMS_PENDING = 'Condiciones nuevas pendientes de aceptar: revisar y aceptar';
/** Tramo en que la barra lateral se pliega a iconos (design-system.css, 701–900 px). */
export const SIDEBAR_COLLAPSED_QUERY = '(min-width: 701px) and (max-width: 900px)';
/**
 * true mientras la barra está plegada a iconos: entonces cada enlace lleva su nombre como tooltip
 * nativo (title). Con la barra ancha no se pone, para no repetir lo que ya se lee.
 */
function useSidebarCollapsed(): boolean {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const media = typeof window !== 'undefined' ? window.matchMedia?.(SIDEBAR_COLLAPSED_QUERY) : undefined;
    if (!media) return;
    const update = () => setCollapsed(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  return collapsed;
}
// adminOnly: solo OWNER/ADMIN. processAccess: roles que entran en procesos y mensajes (no ASSISTANT).
// trialOnly: solo en el espacio de prueba (fuera, la función sigue apagada y no se ofrece).
// noAssistant: recepción no lo gestiona (el QR de alta es de cada profesional).
export type NavItem = { href: string; label: string; icon: IconName; adminOnly?: boolean; processAccess?: boolean; noAssistant?: boolean; trialOnly?: boolean; pendingBadge?: boolean };
// Grupos (spec fase 2, D1): lo diario arriba y lo administrativo abajo. Mismos apartados, rutas y
// visibilidad por rol que la lista plana anterior; solo cambia el orden.
export type NavGroup = { id: string; label: string; items: NavItem[] };
const navigationGroups: NavGroup[] = [
  {
    id: 'dia',
    label: 'Día a día',
    items: [
      { href: '/', label: 'Mi jornada', icon: 'home' },
      { href: '/agenda', label: 'Agenda', icon: 'calendar' },
      { href: '/patients', label: 'Pacientes', icon: 'users' },
      { href: '/messages', label: 'Mensajes', icon: 'message', processAccess: true },
      { href: '/notifications', label: 'Avisos', icon: 'bell' },
    ],
  },
  {
    id: 'clinica',
    label: 'Clínica',
    items: [
      { href: '/follow-up', label: 'Seguimiento', icon: 'trend' },
      { href: '/library', label: 'Biblioteca', icon: 'book' },
    ],
  },
  {
    id: 'portal',
    label: 'Portal del paciente',
    items: [
      { href: '/agenda/solicitudes', label: 'Solicitudes', icon: 'inbox', pendingBadge: true },
      { href: '/portal-signups', label: 'Altas del portal', icon: 'userPlus' },
      { href: '/settings/portal-qr', label: 'QR de alta', icon: 'qr', noAssistant: true },
    ],
  },
  {
    id: 'consulta',
    label: 'Consulta',
    items: [
      { href: '/management', label: 'Gestión', icon: 'wallet' },
      { href: '/settings/team', label: 'Equipo', icon: 'team', adminOnly: true },
      { href: PATIENT_REMINDERS_PATH, label: 'Recordatorios', icon: 'clock', adminOnly: true, trialOnly: true },
      // «Mi cuenta»: seguridad (contraseña, verificación en dos pasos) y avisos por email.
      // El pie de los emails al equipo remite a «Mi cuenta».
      { href: '/settings/security', label: 'Mi cuenta', icon: 'shield' },
      { href: '/settings/data', label: 'Datos y piloto', icon: 'database' },
    ],
  },
];
export default function Sidebar() {
  const pathname = usePathname();
  const viewer = useViewer();
  const staffLogout = useStaffLogout();
  const trial = useTrialSpace();
  const narrow = useSidebarCollapsed();
  const [folded, toggleFold] = useMenuFold();
  const collapsed = narrow || folded;
  const tip = (label: string) => (collapsed ? label : undefined);
  const workspaceName = viewer?.workspaceName || 'Tu consulta';
  // Condiciones nuevas sin aceptar: cada profesional las acepta por sí mismo y la API le bloquea
  // (428 → /terms) hasta que lo haga. Este aviso es solo un recordatorio por si llega a verse.
  const terms = useTermsStatus();
  // Panel de la lista de espera: el enlace solo existe si la API dice platformAdmin (nadie más lo ve).
  const platformAdmin = usePlatformAdmin();
  // Solicitudes de cita pendientes (solo el número, sin nombres ni fechas). Se vuelve a pedir al
  // cambiar de pantalla, cada minuto y cuando la bandeja avisa de que resolvió alguna.
  const [pending, setPending] = useState(0);
  useEffect(() => {
    if (!viewer?.role) return;
    let cancelled = false;
    const refresh = () => {
      fetchPendingCount().then((count) => { if (!cancelled) setPending(count); }).catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener(PENDING_REQUESTS_EVENT, refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(PENDING_REQUESTS_EVENT, refresh);
    };
  }, [viewer?.role, pathname]);
  // Sesión caducada al guardar (o en un refresco de fondo): no se navega para no perder lo escrito;
  // se avisa con un enlace al login en otra pestaña. Tras entrar, se vuelve aquí y se guarda.
  const [sessionExpired, setSessionExpired] = useState(false);
  const [loginLink, setLoginLink] = useState('/login');
  useEffect(() => {
    const onExpired = () => {
      setLoginLink(loginHref(currentPath()));
      setSessionExpired(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);
  // Campana de avisos (cambios de cita y demás avisos propios). Mismo estado para los dos botones
  // (barra lateral y barra superior del móvil) y un solo desplegable.
  const bell = useNotificationBell(Boolean(viewer?.role), pathname);
  const bellPanelId = 'avisos-desplegable';
  const canSee = (item: NavItem) =>
    (!item.trialOnly || trial) &&
    (!item.adminOnly || isAdminRole(viewer?.role)) &&
    (!item.processAccess || isStaffWithProcessAccess(viewer?.role)) &&
    (!item.noAssistant || (viewer?.role != null && viewer.role !== 'ASSISTANT'));
  // Un grupo sin ningún apartado visible para este rol no se pinta (ni su etiqueta).
  const groups = navigationGroups
    .map((group) => ({ ...group, items: group.items.filter(canSee) }))
    .filter((group) => group.items.length > 0);
  const displayName = [viewer?.firstName, viewer?.lastName].filter(Boolean).join(' ') || 'Profesional';
  const roleName = viewer?.role ? ROLE_LABEL[viewer.role] : 'Profesional';
  const initials = displayName.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  function isActive(href: string) {
    if (href === '/') {
      return pathname === '/';
    }
    // La bandeja de solicitudes cuelga de /agenda pero tiene su propia entrada.
    if (href === '/agenda') {
      return pathname === '/agenda' || (pathname.startsWith('/agenda/') && !pathname.startsWith('/agenda/solicitudes'));
    }
    if (href === '/settings/security') {
      return pathname.startsWith(href) || pathname.startsWith('/settings/email-notifications');
    }
    return pathname.startsWith(href);
  }
  return (
    <>
    <aside className="sidebar">
      <div className="sidebar-top">
        <Link href="/" className="sidebar-brand" aria-label={`AsePsico · ${workspaceName}. Ir a Mi jornada`} title={tip(`AsePsico · ${workspaceName}`)}>
          <BrandMark />
          <div>
            <strong>AsePsico</strong>
            <span title={workspaceName}>{workspaceName}</span>
          </div>
        </Link>
        {viewer?.role && <BellButton bell={bell} placement="sidebar" controlsId={bellPanelId} />}
      </div>
      <button type="button" className="sidebar-fold" aria-expanded={!folded} aria-controls="sidebar-menu" title={folded ? 'Desplegar menú' : undefined} onClick={toggleFold}>
        <Icon name="chevronLeft" /><span>{folded ? 'Desplegar menú' : 'Plegar menú'}</span>
      </button>
      <nav className="sidebar-nav" id="sidebar-menu" aria-label="Principal">
        {groups.map((group) => (
          // La etiqueta no es un enlace ni se enfoca: nombra el grupo para los lectores de pantalla.
          <div key={group.id} className="sidebar-group" role="group" aria-labelledby={`sidebar-grupo-${group.id}`}>
            <div className="sidebar-group-label" id={`sidebar-grupo-${group.id}`}>{group.label}</div>
            {group.items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`sidebar-link ${isActive(item.href) ? 'active' : ''}`}
                aria-current={isActive(item.href) ? 'page' : undefined}
                title={tip(item.label)}
              >
                <span className="sidebar-icon"><Icon name={item.icon} /></span>
                <span>{item.label}</span>
                {item.pendingBadge && pending > 0 && (
                  <span className="sidebar-badge" role="status" aria-label={pendingLabel(pending)}>{pending > 99 ? '99+' : pending}</span>
                )}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      {platformAdmin && (
        <nav className="sidebar-nav sidebar-admin" aria-label="Administración de AsePsico">
          <span className="sidebar-section-label">Administración</span>
          <Link
            href={PANEL_PATH}
            className={`sidebar-link ${pathname.startsWith(PANEL_PATH) ? 'active' : ''}`}
            aria-current={pathname.startsWith(PANEL_PATH) ? 'page' : undefined}
            title={tip('Lista de espera')}
          >
            <span className="sidebar-icon"><Icon name="clipboard" /></span>
            <span>Lista de espera</span>
          </Link>
        </nav>
      )}
      <div className="sidebar-bottom">
        {terms?.acceptanceRequired && (
          <p className="sidebar-terms-notice" role="note">
            <span>Tienes condiciones nuevas pendientes de aceptar. </span>
            {/* Con la barra plegada solo queda este enlace, como icono: el aviso no desaparece. */}
            <Link href="/terms" aria-label={tip(TERMS_PENDING)} title={tip(TERMS_PENDING)}><Icon name="alert" /><span>Revisar y aceptar</span></Link>
          </p>
        )}
        <div className="sidebar-profile" title={tip(`${displayName} · ${roleName}`)}>
          <div className="profile-avatar" aria-hidden="true">{initials}</div>
          <div>
            <strong>{displayName}</strong>
            <small>{roleName}</small>
          </div>
        </div>
        <button
          type="button"
          className="sidebar-link sidebar-logout"
          onClick={staffLogout.start}
          title={tip('Cerrar sesión')}
        >
          <span className="sidebar-icon"><Icon name="logout" /></span>
          <span>Cerrar sesión</span>
        </button>
      </div>
    </aside>
    {/* Móvil (700 px o menos): en vez de la barra lateral, una barra inferior y «Más»; marca, campana y tu cuenta van en esta barra superior. */}
    <div className="mobile-topbar">
      <Link href="/" className="mobile-topbar-brand">
        <BrandMark />
        <span>{viewer?.workspaceName || 'AsePsico'}</span>
      </Link>
      <div className="mobile-topbar-actions">
        {viewer?.role && <BellButton bell={bell} placement="topbar" controlsId={bellPanelId} />}
        <MobileAccount name={displayName} role={roleName} initials={initials} accountActive={isActive(ACCOUNT_PATH)} pathname={pathname} termsPending={Boolean(terms?.acceptanceRequired)} onLogout={staffLogout.start} />
      </div>
    </div>
    <MobileNav groups={groups} known={Boolean(viewer?.role)} isActive={isActive} pending={pending} onOpen={() => bell.close(false)} />
    {staffLogout.notice}
    <NotificationPanel bell={bell} id={bellPanelId} />
    {sessionExpired && <SessionExpiredBanner loginLink={loginLink} onClose={() => setSessionExpired(false)} />}
    </>
  );
}
