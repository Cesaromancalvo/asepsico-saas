import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import { generate, generateSecret } from 'otplib';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { MfaService } from '../src/auth/mfa.service';
import { PasswordService } from '../src/auth/password.service';
import { hashToken } from '../src/auth/token.util';
import { encryptField } from '../src/common/crypto/field-encryption';

/**
 * Cambio de contraseña del personal con PostgreSQL REAL, y renovaciones e inicios de sesión a la vez: después solo
 * vale la sesión que emite el propio cambio. También la activación del segundo factor, que cierra las sesiones y
 * emite la suya. Solo con RACE_DATABASE_URL (BD desechable ya migrada); con
 * RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de sesiones tras el cambio de contraseña no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(180_000);

const OLD = 'AnteriorFicticia-1';
const NEW = 'PosteriorFicticia-2';
const ROUNDS = 30;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Step = (() => Promise<unknown>) | null;

describeDb('Sesiones tras el cambio de contraseña (PostgreSQL real)', () => {
  const run = `clave-${randomUUID()}`;
  let prisma: PrismaClient;
  let auth: AuthService;
  let passwords: PasswordService;
  let controller: AuthController;
  let ws: string; let user: any; let otherUser: any; let oldHash: string;
  /** Pasos intercalados; cada uno se ejecuta una sola vez. */
  let afterClaim: Step = null; // la renovación acaba de gastar su token
  let beforeMembership: Step = null; // lo mismo, un paso después: aún no ha emitido
  let beforeIssue: Step = null; // la renovación está a punto de crear el token nuevo
  let afterIssue: Step = null; // el token nuevo ya está creado, sin confirmar todavía
  let beforeUserUpdate: Step = null; // el cambio está a punto de guardar la contraseña
  let beforeChangeAudit: Step = null; // el cambio ya ha revocado las sesiones, sin confirmar todavía
  let beforeTransaction: Step = null; // el inicio de sesión va a abrir la transacción en la que emite

  beforeAll(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    oldHash = await hash(OLD, 4);
    ws = (await prisma.workspace.create({ data: { name: `Consulta ${run}` } })).id;
    const person = (n: string) => prisma.user.create({ data: { email: `${run}-${n}@example.test`, passwordHash: oldHash, firstName: 'Titular', lastName: 'Ficticia' } });
    user = await person('a'); otherUser = await person('b');
    for (const { id } of [user, otherUser]) await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: id, role: 'OWNER', isClinician: true } });
    const hooked: any = prisma.$extends({ query: {
      workspaceMember: { async findFirst({ args, query }) { const s = beforeMembership; beforeMembership = null; await s?.(); return query(args); } },
      refreshToken: {
        async create({ args, query }) { const s = beforeIssue; beforeIssue = null; await s?.(); const result = await query(args); const after = afterIssue; afterIssue = null; await after?.(); return result; },
        async updateMany({ args, query }) { const s = afterClaim; afterClaim = null; const result = await query(args); await s?.(); return result; },
      },
      user: { async updateMany({ args, query }) { const s = beforeUserUpdate; beforeUserUpdate = null; await s?.(); return query(args); } },
      auditLog: { async create({ args, query }) { const s = beforeChangeAudit; beforeChangeAudit = null; await s?.(); return query(args); } },
    } });
    const transaction = hooked.$transaction.bind(hooked);
    const db = new Proxy(hooked, { get: (target, key) => (key !== '$transaction' ? target[key] : async (...args: unknown[]) => {
      const s = beforeTransaction; beforeTransaction = null; await s?.();
      return transaction(...args);
    }) });
    const mfa = new MfaService(db);
    auth = new AuthService(db, new JwtService({ secret: 'secreto-ficticio-de-mas-de-32-caracteres-clave', signOptions: { expiresIn: '15m' } }), mfa);
    passwords = new PasswordService(mfa, auth);
    controller = new AuthController(auth, mfa, {} as any, passwords);
  });

  beforeEach(async () => {
    afterClaim = beforeMembership = beforeIssue = afterIssue = beforeUserUpdate = beforeChangeAudit = beforeTransaction = null;
    await reset();
  });

  afterAll(async () => {
    if (prisma && ws) {
      await prisma.refreshToken.deleteMany({ where: { workspaceId: ws } });
      await prisma.workspaceMember.deleteMany({ where: { workspaceId: ws } });
      await prisma.user.deleteMany({ where: { id: { in: [user.id, otherUser.id] } } });
      // Con historial de auditoría (solo se añade) el espacio ficticio se queda en la BD desechable.
      await prisma.workspace.deleteMany({ where: { id: ws } }).catch(() => undefined);
    }
    await prisma?.$disconnect();
  });

  const reset = async () => {
    await prisma.refreshToken.deleteMany({ where: { workspaceId: ws } });
    await prisma.user.updateMany({ where: { id: user.id }, data: { passwordHash: oldHash, totpEnabled: false, totpSecret: null, totpLastUsedStep: null, mfaRecoveryCodes: [], mfaFailedAttempts: 0, mfaLockedUntil: null } });
  };
  const signIn = async (who = user) => auth.issueSession(await prisma.user.findUniqueOrThrow({ where: { id: who.id } }), ws, 'OWNER', {});
  const change = () => passwords.changePassword({ userId: user.id, workspaceId: ws }, { currentPassword: OLD, newPassword: NEW } as any, {});
  /** Lanza el cambio y vuelve cuando ya ha revocado las sesiones, 400 ms antes de confirmarse. Devuelve cómo esperarlo. */
  const changeUntilRevoked = async () => {
    let reached!: () => void;
    const revoked = new Promise<void>((done) => { reached = done; });
    beforeChangeAudit = async () => { reached(); await wait(400); };
    const changing = change();
    await revoked;
    return () => changing;
  };
  /** Lanza el cambio y vuelve 400 ms después de que intente guardar la contraseña. Devuelve cómo esperarlo. */
  const changeUntilUpdate = async () => {
    let reached!: () => void;
    const updating = new Promise<void>((done) => { reached = done; });
    beforeUserUpdate = async () => reached();
    const changing = change();
    await updating;
    await wait(400);
    return () => changing;
  };
  const live = () => prisma.refreshToken.findMany({ where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } }, select: { tokenHash: true } });
  /** Solo queda viva la sesión emitida por el cambio, y sirve. */
  const expectOnly = async (session: { refreshToken: string }) => {
    expect(await live()).toEqual([{ tokenHash: hashToken(session.refreshToken) }]);
    await expect(auth.refresh(session.refreshToken, {})).resolves.toMatchObject({ refreshToken: expect.any(String) });
  };

  it.each(['recién gastado el token', 'justo antes de emitir'])('una renovación a medias durante el cambio completo no emite otro token (%s)', async (moment) => {
    const s = await signIn();
    let changed: any;
    const step = async () => { changed = await change(); };
    if (moment === 'recién gastado el token') afterClaim = step; else beforeMembership = step;
    await expect(auth.refresh(s.refreshToken, {})).rejects.toMatchObject({ status: 401 });
    await expectOnly(changed);
  });

  it('si el cambio está sin confirmar cuando la renovación va a emitir, la renovación espera y no emite', async () => {
    const s = await signIn();
    let changing!: Promise<any>;
    beforeMembership = async () => { changing = (await changeUntilRevoked())(); };
    await expect(auth.refresh(s.refreshToken, {})).rejects.toMatchObject({ status: 401 });
    await expectOnly(await changing);
  });

  it('si la renovación va primero, el cambio la espera y cierra también el token recién emitido', async () => {
    const s = await signIn();
    let changing!: Promise<any>;
    beforeIssue = async () => { changing = (await changeUntilUpdate())(); };
    const renewed = await auth.refresh(s.refreshToken, {});
    const changed = await changing;
    await expectOnly(changed);
    await expect(auth.refresh(renewed.refreshToken, {})).rejects.toMatchObject({ status: 401 });
  });

  it(`renovaciones a la vez que el cambio: solo sobrevive la sesión nueva (${ROUNDS} rondas)`, async () => {
    let failures = 0;
    for (let i = 0; i < ROUNDS; i++) {
      await reset();
      const sessions = await Promise.all([signIn(), signIn(), signIn()]);
      let start!: () => void;
      const reached = new Promise<void>((done) => { start = done; });
      beforeUserUpdate = async () => start();
      const [changed] = await Promise.all([
        change(),
        ...sessions.map((s, n) => reached.then(() => wait((i + n * 3) % 10)).then(() => auth.refresh(s.refreshToken, {})).catch(() => null)),
      ]);
      const alive = await live();
      if (alive.length !== 1 || alive[0].tokenHash !== hashToken((changed as any).refreshToken)) failures++;
    }
    expect(failures).toBe(0);
  });

  it('sin cambio de contraseña se renueva con normalidad, y otra persona no se ve afectada', async () => {
    const s = await signIn(); const other = await signIn(otherUser);
    await expect(auth.refresh(s.refreshToken, {})).resolves.toMatchObject({ workspaceId: ws });
    await change();
    await expect(auth.refresh(other.refreshToken, {})).resolves.toMatchObject({ workspaceId: ws });
  });

  describe('inicio de sesión', () => {
    const login = (password: string) => auth.login({ email: user.email, password } as any, {}) as Promise<any>;
    const rejected = { status: 401 };
    /** El inicio abre dos transacciones: la que anota el resultado de la contraseña y la que emite. Se actúa antes de la segunda. */
    const beforeEmission = (step: () => Promise<void>) => { beforeTransaction = async () => { beforeTransaction = step; }; };

    it('uno en curso con la contraseña anterior no deja sesión tras el cambio', async () => {
      let changed: any;
      beforeEmission(async () => { changed = await change(); });
      await expect(login(OLD)).rejects.toMatchObject(rejected);
      await expectOnly(changed);
    });

    it('si el cambio está sin confirmar cuando el inicio va a emitir, espera y no emite', async () => {
      let changing!: Promise<any>;
      beforeEmission(async () => { changing = (await changeUntilRevoked())(); });
      await expect(login(OLD)).rejects.toMatchObject(rejected);
      await expectOnly(await changing);
    });

    it('si el inicio va primero, el cambio cierra también esa sesión', async () => {
      let changing!: Promise<any>;
      beforeIssue = async () => { changing = (await changeUntilUpdate())(); };
      const old = await login(OLD);
      await expectOnly(await changing);
      await expect(auth.refresh(old.refreshToken, {})).rejects.toMatchObject(rejected);
    });

    it('tras el cambio se entra a la primera con la contraseña nueva, y no con la anterior', async () => {
      await change();
      const entered = await login(NEW);
      await expect(auth.refresh(entered.refreshToken, {})).resolves.toMatchObject({ workspaceId: ws });
      await expect(login(OLD)).rejects.toMatchObject(rejected);
    });

    describe('con segundo factor', () => {
      const secret = generateSecret();
      const STEP = 30;
      // Cada uso necesita un código de un paso posterior al último usado: el cambio gasta uno y el inicio, otro.
      const code = (offset: number) => generate({ secret, epoch: Math.floor(Date.now() / 1000) + offset * STEP });
      const changeWithCode = async (offset: number) => passwords.changePassword({ userId: user.id, workspaceId: ws }, { currentPassword: OLD, newPassword: NEW, mfaCode: await code(offset) } as any, {});
      const failures = async () => (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).mfaFailedAttempts;

      beforeEach(async () => {
        // Lejos del final del paso, para que los códigos no caduquen a mitad del test.
        const left = STEP * 1000 - (Date.now() % (STEP * 1000));
        if (left < 5000) await wait(left + 50);
        await prisma.user.updateMany({ where: { id: user.id }, data: { totpEnabled: true, totpSecret: encryptField(secret) } });
      });

      it('el primer paso hecho con la contraseña anterior no sirve después del cambio, y no gasta el código', async () => {
        const { pendingToken } = await login(OLD);
        const changed = await changeWithCode(-1);
        const next = await code(0);
        // Con «Código no válido» la web se quedaría pidiendo códigos; con otro texto vuelve al primer paso.
        await expect(auth.verifyMfaLogin(pendingToken, next, {})).rejects.toMatchObject({ ...rejected, message: 'No se pudo iniciar sesión, vuelve a intentarlo' });
        await expectOnly(changed);
        expect(await failures()).toBe(0);
        const fresh = await login(NEW);
        await expect(auth.verifyMfaLogin(fresh.pendingToken, next, {})).resolves.toMatchObject({ workspaceId: ws });
      });

      it('un cambio entre la comprobación del código y la emisión tampoco deja sesión', async () => {
        const { pendingToken } = await login(OLD);
        let changed: any;
        // Tras auditar el código, la siguiente transacción del inicio es la que emite.
        beforeChangeAudit = async () => { beforeTransaction = async () => { changed = await changeWithCode(0); }; };
        await expect(auth.verifyMfaLogin(pendingToken, await code(-1), {})).rejects.toMatchObject(rejected);
        await expectOnly(changed);
      });

      it('sin cambio de por medio se entra con normalidad', async () => {
        const { pendingToken } = await login(OLD);
        await expect(auth.verifyMfaLogin(pendingToken, await code(0), {})).resolves.toMatchObject({ workspaceId: ws });
      });
    });
  });

  describe('activación del segundo factor', () => {
    const secret = generateSecret();
    const STEP = 30_000;
    const stored = () => prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const enabledAudits = () => prisma.auditLog.count({ where: { workspaceId: ws, actorId: user.id, action: 'MFA_ENABLED' } });
    /** Llama al endpoint y devuelve los códigos de recuperación y la sesión que llega al navegador. */
    const confirm = async (code: string, cookies: Record<string, string> = {}) => {
      const res: any = { cookie: (name: string, value: string) => { cookies[name] = value; }, clearCookie: () => undefined };
      const body = await controller.confirmMfaSetup({ sub: user.id, workspaceId: ws } as any, { password: OLD, code } as any, { ip: undefined, get: () => undefined } as any, res);
      return { ...body, refreshToken: cookies.refresh_token };
    };

    beforeEach(async () => {
      const left = STEP - (Date.now() % STEP);
      if (left < 5000) await wait(left + 50);
      await prisma.user.updateMany({ where: { id: user.id }, data: { totpSecret: encryptField(secret) } });
    });

    it('activa el segundo factor, entrega los códigos y solo deja viva la sesión nueva', async () => {
      const old = await signIn();
      const done = await confirm(await generate({ secret }));
      const after = await stored();
      expect(after.totpEnabled).toBe(true);
      expect(done.recoveryCodes.length).toBeGreaterThan(0);
      expect(after.mfaRecoveryCodes).toHaveLength(done.recoveryCodes.length);
      await expectOnly(done);
      await expect(auth.refresh(old.refreshToken, {})).rejects.toMatchObject({ status: 401 });
    });

    it.each(['antes', 'después'])('si falla la emisión de la sesión no cambia nada, y el mismo código sirve al repetir (%s de crearla)', async (moment) => {
      const old = await signIn();
      const before = await stored();
      const audits = await enabledAudits();
      const code = await generate({ secret });
      const cookies: Record<string, string> = {};
      const failing = async () => { throw new Error('fallo ficticio al emitir'); };
      if (moment === 'antes') beforeIssue = failing; else afterIssue = failing;
      await expect(confirm(code, cookies)).rejects.toThrow('fallo ficticio al emitir');
      expect(await stored()).toEqual(before);
      expect(await enabledAudits()).toBe(audits);
      expect(await live()).toEqual([{ tokenHash: hashToken(old.refreshToken) }]);
      expect(cookies).toEqual({});

      const done = await confirm(code);
      expect((await stored()).mfaRecoveryCodes).toHaveLength(done.recoveryCodes.length);
      expect(await enabledAudits()).toBe(audits + 1);
      await expectOnly(done);
    });

    it('un cambio de contraseña no se cuela entre la activación y la emisión', async () => {
      let during: any;
      beforeIssue = async () => { during = await change().catch((error) => error); };
      const done = await confirm(await generate({ secret }));
      expect(during).toMatchObject({ status: 429 });
      expect((await stored()).passwordHash).toBe(oldHash);
      await expectOnly(done);
    });
  });
});
