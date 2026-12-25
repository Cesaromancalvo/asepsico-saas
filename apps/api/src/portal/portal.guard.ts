import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../database/prisma.service';
import { isAccessorAllowed, isPatientPortalOpen } from './portal-access-mode.util';
import { matchesPortalPassword } from './portal-password-fingerprint.util';

const VALID_ACCESSOR_TYPES = new Set(['PATIENT', 'GUARDIAN']);

/** Código del 403 del portal mientras la cuenta tenga la contraseña temporal. */
export const PORTAL_PASSWORD_CHANGE_REQUIRED = 'PORTAL_PASSWORD_CHANGE_REQUIRED';

const TEMPORARY_PASSWORD_ALLOWED = 'portal:temporary-password-allowed';
/** Ruta que admite una cuenta con contraseña temporal. Sin esta marca, PortalGuard la rechaza. */
export const AllowTemporaryPassword = () => SetMetadata(TEMPORARY_PASSWORD_ALLOWED, true);

@Injectable()
export class PortalGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const token = req.cookies?.portal_access_token;
    if (!token) throw new UnauthorizedException();

    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch { throw new UnauthorizedException(); }
    if (
      payload?.kind !== 'patient_portal' ||
      !payload.portalAccountId ||
      !payload.patientId ||
      !payload.workspaceId ||
      // El accessorType (paciente o tutor) es obligatorio desde el modelo de tutores:
      // un token antiguo sin este campo, o con un valor inesperado, se rechaza.
      !VALID_ACCESSOR_TYPES.has(payload.accessorType)
    ) {
      throw new UnauthorizedException();
    }

    // El JWT dura 30 min: sin esta comprobación, una cuenta revocada (baja manual o cambio de
    // portalAccessMode) seguiría leyendo y escribiendo hasta que caducara el token. Se exige en
    // cada petición (sin caché): cuenta activa del mismo paciente y workspace, paciente no
    // borrado, ni archivado ni bloqueado, y tipo de
    // cuenta admitido por el modo de acceso actual del paciente.
    const account = await (this.prisma as any).patientPortalAccount.findFirst({
      where: { id: payload.portalAccountId, patientId: payload.patientId, workspaceId: payload.workspaceId, isActive: true },
      select: { accessorType: true, mustChangePassword: true, passwordHash: true, patient: { select: { workspaceId: true, deletedAt: true, status: true, portalAccessMode: true } } },
    });
    if (
      !account ||
      account.accessorType !== payload.accessorType ||
      // Emitido con otra contraseña, o antes de que los tokens llevaran la huella.
      !matchesPortalPassword(payload.pwf, payload.portalAccountId, account.passwordHash) ||
      !account.patient ||
      account.patient.workspaceId !== payload.workspaceId ||
      account.patient.deletedAt ||
      // Paciente bloqueado (art. 32 LOPDGDD) o archivado: portal cerrado.
      !isPatientPortalOpen(account.patient.status) ||
      !isAccessorAllowed(account.patient.portalAccessMode, account.accessorType)
    ) {
      throw new UnauthorizedException();
    }

    // Con la contraseña temporal, que también conoce quien la creó, solo se puede cambiarla.
    if (account.mustChangePassword && Reflect.getMetadata(TEMPORARY_PASSWORD_ALLOWED, context.getHandler()) !== true) {
      throw new ForbiddenException({ statusCode: 403, code: PORTAL_PASSWORD_CHANGE_REQUIRED, message: 'Cambia tu contraseña temporal para continuar' });
    }

    req.portalUser = payload;
    return true;
  }
}
