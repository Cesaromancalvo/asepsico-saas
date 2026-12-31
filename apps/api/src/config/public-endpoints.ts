import type { INestApplication } from '@nestjs/common';
import { PORTAL_SIGNUP_PUBLIC_PATH } from '../portal-signup/portal-signup.config';
import { WAITLIST_PATH } from '../waitlist/waitlist.config';

/**
 * Interruptores de los endpoints públicos opcionales. Solo "true" exacto los enciende: sin la variable,
 * vacía o con cualquier otro valor, la ruta responde 404.
 *  - WAITLIST_ENABLED: lista de espera (/public/waitlist). Apagada, WAITLIST_SECRET no hace falta.
 *  - PORTAL_SIGNUP_ENABLED: solicitud de alta con el QR del profesional (/public/portal-signup/requests).
 *  - PORTAL_ACTIVATION_ENABLED: activar la cuenta del portal con el código que entrega el profesional
 *    (/public/portal-signup/activation-info y /activate). No depende del anterior: la cuenta también se
 *    puede preparar en la consulta, sin QR.
 */
export function waitlistEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WAITLIST_ENABLED === 'true';
}

export function portalSignupEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PORTAL_SIGNUP_ENABLED === 'true';
}

export function portalActivationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PORTAL_ACTIVATION_ENABLED === 'true';
}

const ACTIVATION_ROUTES = ['/activation-info', '/activate'];

type Req = { method: string; originalUrl: string; path: string };
type Res = { status(code: number): { json(body: unknown): void } };

/** Mismo cuerpo que da Nest a una ruta que no existe. */
function notFound(req: Req, res: Res): void {
  res.status(404).json({ message: `Cannot ${req.method} ${req.originalUrl}`, error: 'Not Found', statusCode: 404 });
}

/**
 * Corta las rutas apagadas, con cualquier método. Hay que llamarla ANTES de enableCors y de los parsers:
 * la petición no llega a CORS, validación, límite por IP ni servicios. Devuelve las rutas apagadas.
 */
export function applyPublicEndpointSwitches(app: Pick<INestApplication, 'use'>, env: NodeJS.ProcessEnv = process.env): string[] {
  const disabled: string[] = [];
  if (!waitlistEnabled(env)) {
    app.use(WAITLIST_PATH, notFound);
    disabled.push(WAITLIST_PATH);
  }
  if (!portalActivationEnabled(env)) {
    for (const route of ACTIVATION_ROUTES) {
      app.use(`${PORTAL_SIGNUP_PUBLIC_PATH}${route}`, notFound);
      disabled.push(`${PORTAL_SIGNUP_PUBLIC_PATH}${route}`);
    }
  }
  if (!portalSignupEnabled(env)) {
    // Todo lo que cuelgue del prefijo y no sea la activación queda cerrado, también una ruta futura.
    app.use(PORTAL_SIGNUP_PUBLIC_PATH, (req: Req, res: Res, next: () => void) => {
      const route = req.path.toLowerCase().replace(/\/$/, '');
      if (ACTIVATION_ROUTES.includes(route)) next();
      else notFound(req, res);
    });
    disabled.push(`${PORTAL_SIGNUP_PUBLIC_PATH}/requests`);
  }
  return disabled;
}
