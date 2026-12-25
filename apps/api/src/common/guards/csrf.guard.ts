import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { CSRF_COOKIE, PORTAL_CSRF_COOKIE } from '../../auth/cookie.util';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Como la sesión ahora vive en cookies httpOnly, un sitio malicioso podría hacer que el
 * navegador del usuario envíe peticiones autenticadas sin querer (CSRF). Este guard exige
 * que el cliente reenvíe, como header, el valor de una cookie no-httpOnly (csrf_token):
 * solo JavaScript que corre en el propio origen puede leer esa cookie, así que un sitio
 * externo no puede adivinar el valor a reenviar.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  /** Cookies cuyo valor puede venir en la cabecera. */
  protected readonly cookieNames: readonly string[] = [CSRF_COOKIE];

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;
    const headerToken = req.header('x-csrf-token');
    if (!headerToken || !this.cookieNames.some((name) => req.cookies?.[name] === headerToken)) {
      throw new ForbiddenException('Token CSRF inválido o ausente');
    }
    return true;
  }
}

/**
 * CSRF de las rutas del portal del paciente: tiene su propia cookie, para que entrar o salir del portal
 * no afecte a la sesión profesional del mismo navegador. Mientras la web siga leyendo la compartida,
 * acepta las dos. Las rutas del personal usan CsrfGuard, que nunca acepta la del portal.
 */
@Injectable()
export class PortalCsrfGuard extends CsrfGuard {
  protected override readonly cookieNames = [PORTAL_CSRF_COOKIE, CSRF_COOKIE];
}
