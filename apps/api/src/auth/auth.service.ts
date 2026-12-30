import { Injectable, UnauthorizedException } from '@nestjs/common';
import { assertStaffRole } from '../common/auth/assert-staff-role';
import type { AuthUser } from '../common/decorators/current-user.decorator';
import { JwtService } from '@nestjs/jwt';
import type { Prisma } from '@prisma/client';
import { compare } from 'bcryptjs';
import { PrismaService } from '../database/prisma.service';
import { LoginDto } from './dto/login.dto';
import { generateOpaqueToken, hashToken } from './token.util';
import { randomUUID } from 'crypto';
import { UNKNOWN_ACCOUNT_HASH, isKnownLoginIp, settleLoginAttempt } from './login-lock';
import { MfaService } from './mfa.service';
import { lockAuthSession, lockTokenVersion } from './session-lock.util';

const REFRESH_TOKEN_TTL_DAYS = 7;
const MFA_PENDING_TTL = '5m';
// Membresía con la que se inicia sesión: la ACTIVA más antigua, de forma determinista. Un miembro
// dado de baja (REMOVED) no puede iniciar sesión en ese espacio.
const FIRST_MEMBERSHIP = { memberships: { where: { status: 'ACTIVE' as const }, take: 1, orderBy: { createdAt: 'asc' as const } } };

type SessionUser = { id: string; email: string; firstName: string; lastName: string; totpEnabled: boolean; tokenVersion?: number };

export type IssuedSession = {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: { id: string; email: string; firstName: string; lastName: string };
  workspaceId: string;
  role: string;
};

export type LoginResult =
  | ({ mfaRequired: false } & IssuedSession)
  | { mfaRequired: true; pendingToken: string };

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private mfa: MfaService) {}

  async login(dto: LoginDto, meta: { ip?: string; userAgent?: string }): Promise<LoginResult> {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() }, include: FIRST_MEMBERSHIP });
    const membership = user?.memberships[0];
    // Mismos pasos exista o no la cuenta y esté o no en espera (ver login-lock.ts).
    const knownIp = await isKnownLoginIp(this.prisma, user?.id ?? '', meta.ip);
    const account = user && membership ? { userId: user.id, workspaceId: membership.workspaceId } : null;
    const passwordOk = await compare(dto.password, account ? user!.passwordHash : UNKNOWN_ACCOUNT_HASH);
    const allowed = await settleLoginAttempt(this.prisma, account, passwordOk, knownIp, meta);
    if (!user || !membership || !allowed) throw new UnauthorizedException('Credenciales incorrectas');

    if (user.totpEnabled) {
      const pendingToken = await this.jwt.signAsync(
        // fa = fallos de segundo factor de la cuenta al emitir el token: tras
        // MFA_PENDING_TOKEN_MAX_FAILURES fallos más, el token deja de valer.
        // tv = versión de credenciales con la que se comprobó la contraseña: si cambia, tampoco vale.
        { sub: user.id, kind: 'mfa_pending', fa: user.mfaFailedAttempts, tv: user.tokenVersion },
        { expiresIn: MFA_PENDING_TTL },
      );
      return { mfaRequired: true, pendingToken };
    }

    const session = await this.issueLoginSession(user, membership.workspaceId, membership.role, meta);
    return { mfaRequired: false, ...session };
  }

  async verifyMfaLogin(pendingToken: string, code: string, meta: { ip?: string; userAgent?: string }): Promise<IssuedSession> {
    let payload: { sub?: string; kind?: string; fa?: unknown; tv?: unknown };
    try {
      payload = await this.jwt.verifyAsync(pendingToken);
    } catch {
      throw new UnauthorizedException('El código ha caducado, vuelve a iniciar sesión');
    }
    if (payload.kind !== 'mfa_pending' || typeof payload.sub !== 'string' || typeof payload.fa !== 'number' || typeof payload.tv !== 'number') {
      throw new UnauthorizedException('Token no válido');
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, include: FIRST_MEMBERSHIP });
    if (!user || !user.totpEnabled || !user.totpSecret || !user.memberships[0]) {
      throw new UnauthorizedException('No se pudo verificar el segundo factor');
    }

    const workspaceId = user.memberships[0].workspaceId;
    // El usuario se relee dentro de la sección exclusiva de MfaService (espera y contador
    // frescos); aquí solo se usa para la membresía y para emitir la sesión.
    await this.mfa.verifyLoginSecondFactor({ userId: user.id, workspaceId }, code, meta, payload.fa, payload.tv);

    return this.issueLoginSession({ ...user, tokenVersion: payload.tv }, workspaceId, user.memberships[0].role, meta);
  }

  /**
   * Emite la sesión de un inicio de sesión solo si las credenciales siguen siendo las que se han
   * comprobado (`user.tokenVersion`): un inicio en curso no sobrevive a un cambio de contraseña o de MFA.
   */
  private issueLoginSession(user: SessionUser & { tokenVersion: number }, workspaceId: string, role: string, meta: { ip?: string; userAgent?: string }) {
    return this.prisma.$transaction(async (tx) => {
      if ((await lockTokenVersion(tx, user.id)) !== user.tokenVersion) {
        throw new UnauthorizedException('No se pudo iniciar sesión, vuelve a intentarlo');
      }
      return this.issueSession(user, workspaceId, role, meta, undefined, tx);
    });
  }

  async refresh(rawToken: string, meta: { ip?: string; userAgent?: string }): Promise<IssuedSession> {
    if (!rawToken) throw new UnauthorizedException('Sesión no válida');
    const tokenHash = hashToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored) throw new UnauthorizedException('Sesión no válida');

    if (stored.revokedAt || stored.expiresAt < new Date()) {
      if (stored.revokedAt) {
        await this.prisma.refreshToken.updateMany({
          where: { family: stored.family, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      throw new UnauthorizedException('Sesión no válida, vuelve a iniciar sesión');
    }

    // Se lee antes de gastar el token: si la contraseña cambia a partir de aquí, la versión ya no
    // coincidirá al emitir (abajo) y esta renovación no sobrevive al cambio.
    const user = await this.prisma.user.findUnique({ where: { id: stored.userId } });

    const claimedAt = new Date();
    const claim = await this.prisma.refreshToken.updateMany({
      where: {
        id: stored.id,
        revokedAt: null,
        expiresAt: { gt: claimedAt },
      },
      data: { revokedAt: claimedAt },
    });
    if (claim.count !== 1) {
      await this.prisma.refreshToken.updateMany({
        where: { family: stored.family, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Sesión no válida, vuelve a iniciar sesión');
    }

    const membership = await this.prisma.workspaceMember.findFirst({ where: { userId: stored.userId, workspaceId: stored.workspaceId, status: 'ACTIVE' } });
    if (!user || !membership) throw new UnauthorizedException('Sesión no válida');

    return this.prisma.$transaction(async (tx) => {
      // En exclusiva con logout(): o este token nuevo ya existe cuando se cierra la sesión (y se revoca
      // con los demás), o el cierre ya consta aquí, porque cambia la caducidad, y no se emite ninguno.
      await lockAuthSession(tx, stored.family);
      const open = await tx.refreshToken.findFirst({
        where: { id: stored.id, userId: stored.userId, workspaceId: stored.workspaceId, expiresAt: stored.expiresAt },
        select: { id: true },
      });
      if (!open) throw new UnauthorizedException('Sesión no válida, vuelve a iniciar sesión');
      if ((await lockTokenVersion(tx, user.id)) !== user.tokenVersion) {
        throw new UnauthorizedException('Sesión no válida, vuelve a iniciar sesión');
      }
      const session = await this.issueSession(user, stored.workspaceId, membership.role, meta, stored.family, tx);
      await tx.refreshToken.update({
        where: { id: stored.id },
        data: { replacedBy: hashToken(session.refreshToken) },
      });
      return session;
    });
  }

  /** Sesión de un access token propio y vigente; undefined si falta, ha caducado o no es de personal. */
  async sessionOfAccessToken(token?: string): Promise<Pick<AuthUser, 'sub' | 'workspaceId' | 'sid'> | undefined> {
    if (!token) return undefined;
    try {
      const payload = await this.jwt.verifyAsync(token);
      if ('kind' in payload || [payload.sub, payload.workspaceId, payload.sid].some((v) => typeof v !== 'string' || !v)) return undefined;
      return { sub: payload.sub, workspaceId: payload.workspaceId, sid: payload.sid };
    } catch {
      return undefined;
    }
  }

  /**
   * Cierra la sesión entera (la familia), no solo el token recibido: vale aunque ese refresh token ya
   * esté gastado o caducado. La sesión del access token, si llega, se cierra también, por si no viene
   * la cookie de refresco. El acceso excepcional ligado a ella muere en el servidor (CA2.4), no solo
   * en la pantalla. Sin ninguna sesión reconocible no hay nada que cerrar y no es un error.
   */
  async logout(rawToken?: string, actor?: Pick<AuthUser, 'sub' | 'workspaceId' | 'sid'>) {
    const sessions = new Map<string, { family: string; userId: string; workspaceId: string }>();
    const stored = rawToken
      ? await this.prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(rawToken) }, select: { family: true, userId: true, workspaceId: true } })
      : null;
    if (stored) sessions.set(stored.family, stored);
    if (actor?.sid && actor.sub && actor.workspaceId && !sessions.has(actor.sid)) {
      sessions.set(actor.sid, { family: actor.sid, userId: actor.sub, workspaceId: actor.workspaceId });
    }
    for (const { family, userId, workspaceId } of sessions.values()) {
      await this.prisma.$transaction(async (tx) => {
        await lockAuthSession(tx, family);
        const now = new Date();
        const scope = { family, userId, workspaceId };
        await tx.refreshToken.updateMany({ where: { ...scope, revokedAt: null }, data: { revokedAt: now } });
        // También los ya gastados: una renovación a medias comprueba la caducidad antes de emitir.
        await tx.refreshToken.updateMany({ where: scope, data: { expiresAt: now } });
        await tx.exceptionalAccessJustification.updateMany({
          where: { workspaceId, actorId: userId, authSessionId: family, closedAt: null },
          data: { closedAt: now, closeReason: 'LOGOUT' },
        });
      });
    }
    return { success: true };
  }

  /** Emite la sesión (access + refresh). La usan login, refresh, RegistrationService y PasswordService. */
  async issueSession(
    user: SessionUser,
    workspaceId: string,
    role: string,
    meta: { ip?: string; userAgent?: string },
    family?: string,
    // Cliente de la transacción en curso (cambio de contraseña, activación del MFA): la sesión nueva se crea en la misma
    // transacción que revoca las anteriores.
    db: Pick<Prisma.TransactionClient, 'refreshToken'> = this.prisma,
  ): Promise<IssuedSession> {
    // sid = familia del refresh token: identifica la sesión de autenticación y se conserva al
    // refrescar. El acceso excepcional se liga a ella (ClinicalAccessService comprueba en cada
    // petición que siga viva: familia con algún refresh token no revocado y no caducado).
    const sessionFamily = family ?? randomUUID();
    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      email: user.email,
      workspaceId,
      role,
      mfaEnabled: user.totpEnabled,
      sid: sessionFamily,
      // Versión de credenciales: JwtAuthGuard rechaza el token en cuanto la de la BD cambia.
      tv: user.tokenVersion ?? 0,
    });
    const refreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    await db.refreshToken.create({
      data: {
        userId: user.id,
        workspaceId,
        tokenHash: hashToken(refreshToken),
        family: sessionFamily,
        expiresAt,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return {
      accessToken,
      refreshToken,
      refreshTokenExpiresAt: expiresAt,
      user: { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName },
      workspaceId,
      role,
    };
  }

  /**
   * GET /auth/me: datos NO clínicos del propio usuario para la cabecera de la web (todos los roles
   * de personal, también ASSISTANT y OWNER/ADMIN no clínicos, que reciben 403 en /dashboard).
   * Rol, isClinician y consulta salen de la BD (no del token), acotados al workspace del token:
   * si la membresía ya no existe → 401. Nunca devuelve pacientes ni contenido clínico.
   */
  async me(actor: AuthUser) {
    assertStaffRole(actor);
    if (typeof actor.sub !== 'string' || typeof actor.workspaceId !== 'string') throw new UnauthorizedException();
    const member = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId: actor.workspaceId, userId: actor.sub, status: 'ACTIVE' },
      select: {
        role: true,
        isClinician: true,
        workspace: { select: { id: true, name: true } },
        user: { select: { id: true, email: true, firstName: true, lastName: true, totpEnabled: true } },
      },
    });
    if (!member) throw new UnauthorizedException();
    return {
      userId: member.user.id,
      email: member.user.email,
      firstName: member.user.firstName,
      lastName: member.user.lastName,
      role: member.role,
      isClinician: member.isClinician === true,
      mfaEnabled: member.user.totpEnabled === true,
      workspace: { id: member.workspace.id, name: member.workspace.name },
    };
  }
}
