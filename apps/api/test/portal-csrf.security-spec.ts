import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { readdirSync } from 'fs';
import { join } from 'path';
import { CsrfGuard, PortalCsrfGuard } from '../src/common/guards/csrf.guard';
import { PortalGuard } from '../src/portal/portal.guard';

/** CSRF propio del portal. Las rutas se leen de los controladores: una nueva queda cubierta sin tocar esto. */
function controllers(dir: string): any[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return controllers(path);
    if (!entry.name.endsWith('.controller.ts')) return [];
    return Object.values(require(path)).filter((value) => typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value));
  });
}
const routes = controllers(join(__dirname, '..', 'src')).flatMap((controller) => Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
  const handler = controller.prototype[name];
  if (typeof handler !== 'function' || !Reflect.hasMetadata(PATH_METADATA, handler)) return [];
  const guards: unknown[] = [...(Reflect.getMetadata(GUARDS_METADATA, controller) ?? []), ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
  const path = [Reflect.getMetadata(PATH_METADATA, controller), Reflect.getMetadata(PATH_METADATA, handler)].join('/').split('/').filter(Boolean).join('/');
  const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)];
  return [{ route: `${method} /${path}`, method, guards }];
}));

describe('CSRF del portal', () => {
  const allows = (guard: CsrfGuard, method: string, cookies: Record<string, string>, header?: string) => {
    const req = { method, cookies, header: () => header };
    try {
      return guard.canActivate({ switchToHttp: () => ({ getRequest: () => req }) } as any);
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      return false;
    }
  };
  const both = { csrf_token: 'compartida', portal_csrf_token: 'propia' };

  it('el portal acepta la suya y, de momento, la compartida', () => {
    const guard = new PortalCsrfGuard();
    expect(allows(guard, 'POST', both, 'propia')).toBe(true);
    expect(allows(guard, 'POST', both, 'compartida')).toBe(true);
    expect(allows(guard, 'POST', { portal_csrf_token: 'propia' }, 'propia')).toBe(true);
    expect(allows(guard, 'POST', { csrf_token: 'compartida' }, 'compartida')).toBe(true);
  });

  it('el personal solo acepta la compartida', () => {
    const guard = new CsrfGuard();
    expect(allows(guard, 'POST', both, 'compartida')).toBe(true);
    expect(allows(guard, 'POST', both, 'propia')).toBe(false);
    expect(allows(guard, 'POST', { portal_csrf_token: 'propia' }, 'propia')).toBe(false);
  });

  it.each([['CsrfGuard', new CsrfGuard()], ['PortalCsrfGuard', new PortalCsrfGuard()]])('%s: sin cabecera, vacía, distinta o sin cookies → 403', (_name, guard) => {
    expect(allows(guard, 'POST', both)).toBe(false);
    expect(allows(guard, 'POST', { csrf_token: '', portal_csrf_token: '' }, '')).toBe(false);
    expect(allows(guard, 'DELETE', both, 'otra')).toBe(false);
    expect(allows(guard, 'PATCH', {}, 'propia')).toBe(false);
    expect(allows(guard, 'GET', {})).toBe(true);
  });

  it('toda ruta del portal que modifica lleva PortalCsrfGuard, y ninguna del personal', () => {
    const portal = routes.filter((r) => r.guards.includes(PortalGuard) || r.route === 'POST /portal/auth/logout');
    const writes = portal.filter((r) => r.method !== 'GET');
    expect(writes.length).toBeGreaterThanOrEqual(12);
    for (const r of writes) expect({ route: r.route, own: r.guards.includes(PortalCsrfGuard), shared: r.guards.includes(CsrfGuard) }).toEqual({ route: r.route, own: true, shared: false });
    expect(routes.filter((r) => !portal.includes(r) && r.guards.includes(PortalCsrfGuard)).map((r) => r.route)).toEqual([]);
  });
});
