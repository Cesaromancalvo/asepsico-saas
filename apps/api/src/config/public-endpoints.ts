import type { INestApplication } from '@nestjs/common';
import { PORTAL_SIGNUP_PUBLIC_PATH } from '../portal-signup/portal-signup.config';
import { WAITLIST_PATH } from '../waitlist/waitlist.config';

/**
 * Interruptores de los endpoints públicos opcionales. Solo "true" exacto los enciende: sin la variable,
 * vacía o con cualquier otro valor, la ruta responde 404.
 *  - WAITLIST_ENABLED: lista de espera (/public/waitlist). Apagada, WAITLIST_SECRET no hace falta.
 *  - PORTAL_SIGNUP_ENABLED: alta en el portal (/public/portal-signup): solicitud por QR y también la
 *    activación de la cuenta con el código que entrega el profesional.
 */
export function waitlistEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WAITLIST_ENABLED === 'true';
}

export function portalSignupEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PORTAL_SIGNUP_ENABLED === 'true';
}

type Req = { method: string; originalUrl: string };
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
  const disabled = [
    ...(waitlistEnabled(env) ? [] : [WAITLIST_PATH]),
    ...(portalSignupEnabled(env) ? [] : [PORTAL_SIGNUP_PUBLIC_PATH]),
  ];
  for (const path of disabled) app.use(path, notFound);
  return disabled;
}
