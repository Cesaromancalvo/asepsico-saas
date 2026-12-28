import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import { randomUUID } from 'crypto';
import { ClinicalAccessService } from '../src/clinical-access/clinical-access.service';
import { PatientsService } from '../src/patients/patients.service';
import { PortalGuard } from '../src/portal/portal.guard';
import { PortalService } from '../src/portal/portal.service';
import { IntakeLinksService } from '../src/portal-signup/intake-links.service';
import { PortalAccountEmailService } from '../src/portal-signup/portal-account-email.service';
import { PortalAccountsService } from '../src/portal-signup/portal-accounts.service';
import { PortalActivationService } from '../src/portal-signup/portal-activation.service';
import { PORTAL_CLINIC_NOTICE_VERSION, PORTAL_SIGNUP_NOTICE_VERSIONS } from '../src/portal-signup/portal-signup.config';
import { SignupRequestsService } from '../src/portal-signup/signup-requests.service';

/**
 * Cuentas del portal con PostgreSQL REAL: quién recibe un código, avisos, una sola cuenta propia también con
 * peticiones a la vez, y qué anula un código o cierra una sesión. Solo con RACE_DATABASE_URL (BD desechable ya
 * migrada); con RACE_DATABASE_REQUIRED=1 su ausencia hace fallar la suite. Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: el test de cuentas del portal no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;
jest.setTimeout(180_000);

const PASSWORD = 'PrimeraClave2026';
const OTHER_PASSWORD = 'SegundaClave2026';
const INVENTED = 'Q'.repeat(43);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describeDb('Cuentas del portal (PostgreSQL real)', () => {
  const run = `cuentas-${Date.now()}`;
  const demoEnv = process.env.DEMO_ENVIRONMENT;
  const jwt = new JwtService({ secret: 'secreto-ficticio-de-pruebas-suficientemente-largo' });
  let prisma: PrismaClient;
  let access: ClinicalAccessService; let accounts: PortalAccountsService; let activation: PortalActivationService; let requests: SignupRequestsService;
  let ws: string; let otherWs: string; let seq = 0;
  let treating: any; let colleague: any; let former: any; let owner: any; let clinicianOwner: any; let assistant: any; let foreign: any;

  beforeAll(async () => {
    delete process.env.DEMO_ENVIRONMENT;
    prisma = new PrismaClient({ datasourceUrl: url });
    ({ access, accounts, activation, requests } = build(prisma));
    ws = (await prisma.workspace.create({ data: { name: `Consulta ${run}` } })).id;
    otherWs = (await prisma.workspace.create({ data: { name: `Otra consulta ${run}` } })).id;
    const member = async (label: string, role: any, isClinician: boolean, workspaceId = ws) => {
      const user = await prisma.user.create({ data: { email: `${run}-${label}@example.test`, passwordHash: 'hash-ficticio', firstName: label, lastName: 'Ficticia' } });
      await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role, isClinician } });
      return { sub: user.id, role, workspaceId, email: user.email } as any;
    };
    treating = await member('Trata', 'THERAPIST', true); colleague = await member('Colega', 'THERAPIST', true); former = await member('Anterior', 'THERAPIST', true);
    owner = await member('Titular', 'OWNER', false); clinicianOwner = await member('Titularclinica', 'OWNER', true);
    assistant = await member('Recepcion', 'ASSISTANT', false); foreign = await member('Ajena', 'OWNER', true, otherWs);
  });
  afterEach(() => { delete process.env.DEMO_ENVIRONMENT; });
  afterAll(async () => { if (demoEnv !== undefined) process.env.DEMO_ENVIRONMENT = demoEnv; await prisma?.$disconnect(); });

  function build(db: any) {
    const scope = new ClinicalAccessService(db);
    return { access: scope, accounts: new PortalAccountsService(db, scope), activation: new PortalActivationService(db), requests: new SignupRequestsService(db, scope) };
  }
  const nextEmail = (label = 'paciente') => `${run}-${label}-${++seq}@example.test`;
  const outcome = (promise: Promise<any>) => promise.then(() => 'OK', (e: any) => e?.getResponse?.()?.code ?? e?.getResponse?.()?.message ?? String(e));

  async function patient(processes: Array<[any, string]> = [[treating, 'ACTIVE']], data: Record<string, unknown> = {}) {
    const row = await prisma.patient.create({ data: { workspaceId: ws, firstName: 'Lucía', lastName: 'Ficticia', birthDate: new Date('1990-01-01'), ...data } });
    for (const [who, status] of processes) await prisma.clinicalProcess.create({ data: { workspaceId: ws, patientId: row.id, therapistId: who.sub, title: 'Proceso ficticio', status: status as any } });
    return row.id;
  }
  const prepared = async (patientId: string, extra: Record<string, unknown> = {}) => accounts.prepare(ws, assistant, patientId, { email: nextEmail(), ...extra } as any);
  const code = async (patientId: string, account: { id: string; email: string }, who = treating) => (await accounts.issueCode(ws, who, patientId, account.id, { email: account.email })).activation.token;
  async function redeem(token: string, password = PASSWORD) {
    const { notices } = await activation.info(token);
    return activation.redeem({ token, password, ...(notices ? { privacyNoticeAcknowledged: true, portalTermsAccepted: true, ...notices } : {}) } as any);
  }
  async function active(patientId: string, extra: Record<string, unknown> = {}) {
    const account = await prepared(patientId, extra);
    await redeem(await code(patientId, account));
    return account;
  }
  const row = (id: string) => prisma.patientPortalAccount.findUniqueOrThrow({ where: { id } });
  const login = (email: string, password: string) => new PortalService(prisma as any, jwt).login({ email, password } as any);
  const session = (accessToken: string) => {
    const context: any = { switchToHttp: () => ({ getRequest: () => ({ cookies: { portal_access_token: accessToken } }) }), getHandler: () => session };
    return new PortalGuard(jwt, prisma as any).canActivate(context).then(() => 'abierta', () => 'cerrada');
  };
  const liveCodes = (patientId: string) => prisma.portalActivationToken.count({ where: { patientId, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } });
  const denials = (patientId: string, actorId: string) => prisma.auditLog.count({ where: { workspaceId: ws, entityId: patientId, actorId, action: 'CLINICAL_ACCESS_DENIED' } });
  const notices = (patientId: string) => prisma.notification.findMany({ where: { workspaceId: ws, type: 'CLINICAL_ACCESS_NOTICE', actionUrl: `/patients/${patientId}` }, orderBy: { createdAt: 'asc' } });

  describe('Quién recibe un código', () => {
    const states = ['activar', 'restablecer', 'reactivar'] as const;
    async function accountIn(state: (typeof states)[number], processes: Array<[any, string]>, extra: Record<string, unknown> = {}) {
      const patientId = await patient(processes, extra);
      const account = state === 'activar' ? await prepared(patientId) : await active(patientId);
      if (state === 'reactivar') await accounts.disable(ws, assistant, patientId);
      return { patientId, account };
    }

    it.each(states)('%s: solo quien trata; el resto, 403 auditado y sin código', async (state) => {
      const { patientId, account } = await accountIn(state, [[treating, 'ACTIVE'], [colleague, 'PAUSED'], [former, 'CLOSED']]);
      const sid = randomUUID();
      // Titular con acceso excepcional vigente: lee la historia, pero no da códigos.
      await prisma.refreshToken.create({ data: { workspaceId: ws, userId: owner.sub, family: sid, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) } as any });
      await prisma.exceptionalAccessJustification.create({ data: {
        workspaceId: ws, patientId, actorId: owner.sub, actorRole: 'OWNER', actorIsClinician: false, reasonCode: 'VITAL_URGENCY', justification: 'Texto ficticio de prueba', authSessionId: sid,
        expiresAt: new Date(Date.now() + 3_600_000), retentionUntil: new Date(Date.now() + 9_000_000), ownerCountAtCreation: 1,
      } as any });
      const exceptional = { ...owner, sid };
      expect((await access.resolveScope(ws, exceptional, patientId))?.level).toBe('EXCEPTIONAL');
      const before = await liveCodes(patientId);
      for (const who of [assistant, owner, exceptional, clinicianOwner, colleague, former]) {
        const denied = await denials(patientId, who.sub);
        expect(await outcome(accounts.issueCode(ws, who, patientId, account.id, { email: account.email }))).toBe('PORTAL_TREATING_ONLY');
        expect(await denials(patientId, who.sub)).toBe(denied + 1);
      }
      expect(await outcome(accounts.issueCode(otherWs, foreign, patientId, account.id, { email: account.email }))).toBe('Paciente no encontrado');
      expect(await liveCodes(patientId)).toBe(before);

      const result = await accounts.issueCode(ws, treating, patientId, account.id, { email: account.email.toUpperCase() });
      expect(result.purpose).toBe({ activar: 'ACTIVATE', restablecer: 'RESET', reactivar: 'REACTIVATE' }[state]);
      const life = result.activation.expiresAt.getTime() - Date.now();
      expect(life).toBeGreaterThan(59 * 60_000); expect(life).toBeLessThanOrEqual(60 * 60_000);
      expect(await liveCodes(patientId)).toBe(1);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { workspaceId: ws, entityId: account.id, action: 'PORTAL_ACTIVATION_LINK_ISSUED' }, orderBy: { createdAt: 'desc' } });
      expect(audit).toMatchObject({ actorId: treating.sub, metadata: expect.objectContaining({ patientId, purpose: result.purpose }) });
      expect(JSON.stringify(audit)).not.toContain(account.email);
      expect(JSON.stringify(audit)).not.toContain(result.activation.token);
    });

    it('alta por QR: quien no trata la acepta sin código; quien trata, con código', async () => {
      const submit = async (n: number) => {
        const { token } = await new IntakeLinksService(prisma as any).rotate(ws, treating, 'me');
        const email = nextEmail('qr');
        await requests.submit({ token, firstName: 'Lucía', lastName: 'Ficticia', email, birthDate: '1990-01-01', privacyNoticeAcknowledged: true, portalTermsAccepted: true, privacyNoticeVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.privacyNotice, portalTermsVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms } as any);
        expect(await prisma.portalSignupRequest.count({ where: { workspaceId: ws } })).toBe(n);
        return { email, requestId: (await prisma.portalSignupRequest.findFirstOrThrow({ where: { workspaceId: ws }, orderBy: { createdAt: 'desc' } })).id };
      };
      const confirmWarnings = ['EMAIL_MISMATCH'] as any;
      for (const [who, processes, gives] of [[assistant, [[treating, 'ACTIVE']], false], [owner, [[treating, 'ACTIVE']], false], [treating, [[treating, 'PAUSED']], false], [treating, [[treating, 'ACTIVE']], true]] as const) {
        const patientId = await patient(processes as any);
        const { requestId } = await submit(1);
        const result = await requests.acceptLinkingPatient(ws, who, requestId, { patientId, confirmWarnings });
        expect(Boolean(result.activation)).toBe(gives);
        expect(await liveCodes(patientId)).toBe(gives ? 1 : 0);
        expect(await row(result.portalAccountId)).toMatchObject({ isActive: false, pendingActivation: true, mustChangePassword: false });
      }
      for (const [who, gives] of [[assistant, false], [clinicianOwner, false], [treating, true]] as const) {
        const { requestId } = await submit(1);
        const result = await requests.acceptCreatingPatient(ws, who, requestId);
        expect(Boolean(result.activation)).toBe(gives);
        expect(await liveCodes(result.patientId)).toBe(gives ? 1 : 0);
      }
      // Vincular con una cuenta desactivada: nunca una segunda, y la solicitud sigue pendiente.
      const patientId = await patient(); const old = await active(patientId); await accounts.disable(ws, assistant, patientId);
      const { requestId } = await submit(1);
      expect(await outcome(requests.acceptLinkingPatient(ws, treating, requestId, { patientId, confirmWarnings }))).toBe('PORTAL_ACCOUNT_ALREADY_EXISTS');
      expect((await prisma.patientPortalAccount.findMany({ where: { patientId } })).map((a) => a.id)).toEqual([old.id]);
      expect(await prisma.portalSignupRequest.count({ where: { id: requestId } })).toBe(1);
      await requests.reject(ws, owner, requestId);
    });

    it('la lista dice qué puede hacer cada uno, sin auditar denegaciones; un terapeuta que no trata, 403', async () => {
      const patientId = await patient([[treating, 'ACTIVE'], [former, 'CLOSED']]);
      const account = await prepared(patientId);
      const view = async (who: any) => (await accounts.list(ws, who, patientId))[0];
      expect(await view(assistant)).toMatchObject({ status: 'PENDING', used: false, canIssueCode: false, codeBlockedReason: 'NOT_TREATING', canChangeEmail: true });
      expect(await denials(patientId, assistant.sub)).toBe(0);
      expect(await outcome(accounts.list(ws, former, patientId))).toBe('PORTAL_TREATING_ONLY');
      await redeem(await code(patientId, account));
      expect(await view(owner)).toMatchObject({ status: 'ACTIVE', used: true, canIssueCode: false, canChangeEmail: false });
      expect(await view(treating)).toMatchObject({ used: true, canIssueCode: true, codeBlockedReason: null, canChangeEmail: true });
      expect(JSON.stringify(await view(treating))).not.toMatch(/passwordHash|tokenHash/);
      await prisma.patient.update({ where: { id: patientId }, data: { portalAccessMode: 'GUARDIAN_ONLY' } });
      expect(await view(treating)).toMatchObject({ canIssueCode: false, codeBlockedReason: 'ACCESS_MODE' });
    });

    it('proceso que se cierra mientras se pide el código: no hay código', async () => {
      for (const status of ['PAUSED', 'CLOSED'] as const) {
        const patientId = await patient(); const account = await prepared(patientId);
        let asked!: Promise<string>;
        await prisma.$transaction(async (tx) => {
          await tx.clinicalProcess.updateMany({ where: { workspaceId: ws, patientId }, data: { status } });
          asked = outcome(accounts.issueCode(ws, treating, patientId, account.id, { email: account.email }));
          expect(await Promise.race([asked, wait(700).then(() => 'esperando')])).toBe('esperando');
        }, { timeout: 20_000 });
        expect(await asked).toBe('PORTAL_TREATING_ONLY');
        expect(await prisma.portalActivationToken.count({ where: { patientId } })).toBe(0);
        expect(await denials(patientId, treating.sub)).toBe(1);
      }
    });
  });

  describe('Avisos', () => {
    it('reciben el aviso los demás profesionales con proceso ACTIVO; uno por código o cambio de correo y sin email', async () => {
      const patientId = await patient([[treating, 'ACTIVE'], [colleague, 'ACTIVE'], [former, 'CLOSED'], [clinicianOwner, 'PAUSED']]);
      const deliveries = await prisma.notificationDelivery.count();
      const account = await prepared(patientId);
      expect(await notices(patientId)).toHaveLength(0);
      await code(patientId, account); const token = await code(patientId, account);
      expect(await liveCodes(patientId)).toBe(1);
      const sent = await notices(patientId);
      expect(sent.map((n) => n.userId)).toEqual([colleague.sub, colleague.sub]);
      expect(sent[0]).toMatchObject({ audience: 'PROFESSIONAL', title: 'Acceso al portal de un paciente que tratas' });
      expect(sent[0].body).toBe('Trata Ficticia (Terapeuta) ha dado un código para activar la cuenta del portal de L. F. Si no lo esperabas, coméntalo con esa persona.');
      expect(JSON.stringify(sent)).not.toContain(token);
      await accounts.changeEmail(ws, treating, patientId, account.id, { email: nextEmail() });
      const all = await notices(patientId);
      expect(all).toHaveLength(3);
      expect(all[2].body).toContain('ha cambiado el correo de acceso al portal de L. F.');
      const toPatient = await prisma.notification.findMany({ where: { workspaceId: ws, patientId, audience: 'PATIENT' } });
      expect(toPatient).toHaveLength(2);
      expect(toPatient[0].body).toBe('Tu consulta ha generado un código de acceso para tu cuenta. Si no lo esperabas, pregúntales.');
      expect(await prisma.notificationDelivery.count()).toBe(deliveries);
    });

    it('un profesional dado de baja no lo recibe', async () => {
      const patientId = await patient([[treating, 'ACTIVE'], [former, 'ACTIVE']]);
      const account = await prepared(patientId);
      await prisma.workspaceMember.updateMany({ where: { workspaceId: ws, userId: former.sub }, data: { status: 'REMOVED', removedAt: new Date() } });
      try { await code(patientId, account); } finally { await prisma.workspaceMember.updateMany({ where: { workspaceId: ws, userId: former.sub }, data: { status: 'ACTIVE', removedAt: null } }); }
      expect(await notices(patientId)).toHaveLength(0);
    });

    it('si el aviso falla, no hay código ni cambio de correo, y el código anterior sigue valiendo', async () => {
      const patientId = await patient([[treating, 'ACTIVE'], [colleague, 'ACTIVE']]);
      const account = await prepared(patientId); const token = await code(patientId, account);
      const failing = build(prisma.$extends({ query: { notification: { async createMany() { throw new Error('aviso caído'); } } } }));
      expect(await outcome(failing.accounts.issueCode(ws, treating, patientId, account.id, { email: account.email }))).toContain('aviso caído');
      expect(await outcome(failing.accounts.changeEmail(ws, treating, patientId, account.id, { email: nextEmail() }))).toContain('aviso caído');
      expect((await row(account.id)).email).toBe(account.email);
      expect(await activation.info(token)).toMatchObject({ email: account.email });
    });
  });

  describe('Una sola cuenta del paciente', () => {
    it('altas a la vez con correos distintos: una cuenta; códigos a la vez: solo uno vale', async () => {
      for (let round = 0; round < 5; round++) {
        const patientId = await patient();
        const results = await Promise.all([assistant, owner, treating, clinicianOwner].map((who) => outcome(accounts.prepare(ws, who, patientId, { email: nextEmail() }))));
        expect(results.sort()).toEqual(['OK', 'PORTAL_ACCOUNT_ALREADY_EXISTS', 'PORTAL_ACCOUNT_ALREADY_EXISTS', 'PORTAL_ACCOUNT_ALREADY_EXISTS']);
        const [account] = await prisma.patientPortalAccount.findMany({ where: { patientId } });
        const tokens = await Promise.all([1, 2, 3].map(() => code(patientId, account)));
        expect(await liveCodes(patientId)).toBe(1);
        const valid = await Promise.all(tokens.map((t) => outcome(activation.info(t))));
        expect(valid.filter((r) => r === 'OK')).toHaveLength(1);
      }
    });

    it('correo de otra cuenta: mensaje genérico; con otro correo propio, 409 también si está desactivada', async () => {
      const first = await patient(); const taken = await prepared(first);
      const second = await patient();
      const error: any = await accounts.prepare(ws, assistant, second, { email: taken.email }).catch((e) => e);
      expect(error.getResponse().code).toBe('PORTAL_EMAIL_UNAVAILABLE');
      expect(error.message).not.toMatch(/otro paciente|otra cuenta|consulta/i);
      await accounts.disable(ws, assistant, first);
      expect(await outcome(accounts.prepare(ws, assistant, first, { email: nextEmail() }))).toBe('PORTAL_ACCOUNT_ALREADY_EXISTS');
      expect(await accounts.prepare(ws, assistant, first, { email: taken.email })).toMatchObject({ id: taken.id, status: 'PENDING' });
    });
  });

  describe('Correo de la cuenta', () => {
    it('cambiado entre abrir la ficha y pedir el código: 409, sin código nuevo y sin anular el anterior', async () => {
      const patientId = await patient(); const seen = await prepared(patientId);
      const changed = await accounts.changeEmail(ws, assistant, patientId, seen.id, { email: nextEmail() });
      const token = await code(patientId, changed);
      expect(await outcome(accounts.issueCode(ws, treating, patientId, seen.id, { email: seen.email }))).toBe('PORTAL_ACCOUNT_CHANGED');
      expect(await activation.info(token)).toMatchObject({ email: changed.email });
    });

    it('cuenta usada: solo quien trata; cierra la sesión, la contraseña y los códigos, y vuelve a pedir los textos', async () => {
      const patientId = await patient(); const account = await active(patientId);
      const { accessToken } = await login(account.email, PASSWORD);
      expect(await session(accessToken)).toBe('abierta');
      const pendingCode = await code(patientId, account);
      expect((await activation.info(pendingCode)).notices).toBeNull();
      for (const who of [assistant, owner]) expect(await outcome(accounts.changeEmail(ws, who, patientId, account.id, { email: nextEmail() }))).toBe('PORTAL_TREATING_ONLY');
      expect(await denials(patientId, assistant.sub)).toBe(1);

      const accepted = await row(account.id);
      const changed = await accounts.changeEmail(ws, treating, patientId, account.id, { email: nextEmail() });
      expect(changed).toMatchObject({ id: account.id, status: 'PENDING', used: true });
      expect(await session(accessToken)).toBe('cerrada');
      await expect(login(changed.email, PASSWORD)).rejects.toThrow();
      expect(await outcome(activation.info(pendingCode))).toBe('PORTAL_ACTIVATION_INVALID');
      expect(await row(account.id)).toMatchObject({ emailVerifiedAt: null, privacyNoticeVersion: null, privacyNoticeAcknowledgedAt: null, portalTermsVersion: null, portalTermsAcceptedAt: null });
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: account.id, action: 'PORTAL_ACCOUNT_EMAIL_CHANGED' } });
      expect(audit.metadata).toMatchObject({ previousNotices: { privacyNoticeVersion: PORTAL_CLINIC_NOTICE_VERSION, privacyNoticeAcknowledgedAt: accepted.privacyNoticeAcknowledgedAt!.toISOString(), portalTermsVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms } });
      expect(JSON.stringify(audit)).not.toContain('@');
      // Pendiente otra vez, pero sigue contando como usada.
      expect(await outcome(accounts.changeEmail(ws, assistant, patientId, account.id, { email: nextEmail() }))).toBe('PORTAL_TREATING_ONLY');
      const token = await code(patientId, changed);
      expect(await activation.info(token)).toMatchObject({ isReset: false, notices: { privacyNoticeVersion: PORTAL_CLINIC_NOTICE_VERSION } });
      expect(await outcome(activation.redeem({ token, password: OTHER_PASSWORD } as any))).toBe('PORTAL_NOTICES_REQUIRED');
      await redeem(token, OTHER_PASSWORD);
      expect((await row(account.id)).mustChangePassword).toBe(false);
    });

    it('cerrada en una limpieza y preparada otra vez: recepción sigue sin poder cambiar el correo', async () => {
      const patientId = await patient();
      const email = nextEmail();
      // Cuenta antigua, activada a mano y sin accesos registrados; la limpieza la desactiva.
      const old = await prisma.patientPortalAccount.create({ data: { workspaceId: ws, patientId, email, passwordHash: await hash(PASSWORD, 4), isActive: false, mustChangePassword: true } });
      expect((await accounts.list(ws, assistant, patientId))[0]).toMatchObject({ status: 'DISABLED', used: true });
      expect(await accounts.prepare(ws, assistant, patientId, { email })).toMatchObject({ id: old.id, status: 'PENDING', used: true, canChangeEmail: false });
      expect(await outcome(accounts.changeEmail(ws, assistant, patientId, old.id, { email: nextEmail() }))).toBe('PORTAL_TREATING_ONLY');
      const token = await code(patientId, { id: old.id, email });
      expect(await activation.info(token)).toMatchObject({ isReset: false });
    });

    it('liberado: no permite otra cuenta ni dar código, y solo quien trata le pone un correo nuevo', async () => {
      const patientId = await patient(); const account = await prepared(patientId);
      await accounts.disable(ws, assistant, patientId);
      await new PortalAccountEmailService(prisma as any).release(ws, owner, patientId, account.id);
      const [released] = await accounts.list(ws, treating, patientId);
      expect(released).toMatchObject({ used: true, canIssueCode: false, codeBlockedReason: 'EMAIL_RELEASED', canChangeEmail: true });
      expect(await outcome(accounts.prepare(ws, assistant, patientId, { email: nextEmail() }))).toBe('PORTAL_ACCOUNT_ALREADY_EXISTS');
      expect(await outcome(accounts.issueCode(ws, treating, patientId, account.id, { email: released.email }))).toBe('PORTAL_EMAIL_UNAVAILABLE');
      expect(await outcome(accounts.changeEmail(ws, assistant, patientId, account.id, { email: nextEmail() }))).toBe('PORTAL_TREATING_ONLY');
      expect(await accounts.changeEmail(ws, treating, patientId, account.id, { email: nextEmail() })).toMatchObject({ status: 'PENDING', used: true });
      expect(await prisma.patientPortalAccount.count({ where: { patientId } })).toBe(1);
    });
  });

  describe('Qué anula un código o una sesión', () => {
    it('restablecer: la contraseña anterior vale hasta usar el código; después caen las sesiones abiertas', async () => {
      const patientId = await patient(); const account = await active(patientId);
      const { accessToken } = await login(account.email, PASSWORD);
      const token = await code(patientId, account);
      expect(await activation.info(token)).toEqual({ email: account.email, accessorType: 'PATIENT', isReset: true, notices: null });
      expect(await session(accessToken)).toBe('abierta');
      await login(account.email, PASSWORD);
      await redeem(token, OTHER_PASSWORD);
      expect(await session(accessToken)).toBe('cerrada');
      await expect(login(account.email, PASSWORD)).rejects.toThrow();
      expect(await session((await login(account.email, OTHER_PASSWORD)).accessToken)).toBe('abierta');
      expect(await outcome(redeem(token))).toBe('PORTAL_ACTIVATION_INVALID');
      expect(await prisma.auditLog.count({ where: { entityId: account.id, action: 'PORTAL_PASSWORD_RESET' } })).toBe(1);
    });

    it.each(['desactivar', 'archivar', 'cambiar el modo', 'cambiar el correo', 'caducar', 'archivado sin anular', 'modo cambiado sin anular'])('%s: igual que un código inventado', async (how) => {
      const patientId = await patient(); const account = await prepared(patientId); const token = await code(patientId, account);
      expect(await activation.info(token)).toMatchObject({ email: account.email });
      const patients = new PatientsService(prisma as any);
      if (how === 'desactivar') await accounts.disable(ws, assistant, patientId);
      if (how === 'archivar') await patients.archive(ws, owner, patientId);
      if (how === 'cambiar el modo') {
        expect(await outcome(patients.update(ws, owner, patientId, { portalAccessMode: 'SHARED' } as any))).toBe('PORTAL_TREATING_ONLY');
        await activation.info(token);
        await patients.update(ws, treating, patientId, { portalAccessMode: 'SHARED' } as any);
      }
      if (how === 'cambiar el correo') await accounts.changeEmail(ws, assistant, patientId, account.id, { email: nextEmail() });
      if (how === 'caducar') await prisma.portalActivationToken.updateMany({ where: { patientId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      if (how === 'archivado sin anular') await prisma.patient.update({ where: { id: patientId }, data: { status: 'ARCHIVED' } });
      if (how === 'modo cambiado sin anular') await prisma.patient.update({ where: { id: patientId }, data: { portalAccessMode: 'GUARDIAN_ONLY' } });
      const answer = (promise: Promise<unknown>) => promise.then(() => 'OK', (e: any) => e.getResponse());
      const data = { password: PASSWORD, privacyNoticeAcknowledged: true, portalTermsAccepted: true, privacyNoticeVersion: PORTAL_CLINIC_NOTICE_VERSION, portalTermsVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms } as any;
      const invented = await answer(activation.info(INVENTED));
      expect(invented).toMatchObject({ code: 'PORTAL_ACTIVATION_INVALID' });
      expect(await answer(activation.info(token))).toEqual(invented);
      expect(await answer(activation.redeem({ token, ...data }))).toEqual(invented);
      expect(await answer(activation.redeem({ token: INVENTED, ...data }))).toEqual(invented);
      expect((await row(account.id)).isActive).toBe(false);
    });

    it('textos: versión antigua del alta por QR → se pide la vigente del QR y queda guardada', async () => {
      const patientId = await patient(); const account = await prepared(patientId);
      await prisma.patientPortalAccount.update({ where: { id: account.id }, data: { privacyNoticeVersion: 'portal-alta-qr-art13-v0.9-ficticia', portalTermsVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms } });
      const token = await code(patientId, account);
      const current = { privacyNoticeVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.privacyNotice, portalTermsVersion: PORTAL_SIGNUP_NOTICE_VERSIONS.portalTerms };
      expect((await activation.info(token)).notices).toEqual(current);
      expect(await outcome(activation.redeem({ token, password: PASSWORD, privacyNoticeAcknowledged: true, portalTermsAccepted: true, ...current, privacyNoticeVersion: PORTAL_CLINIC_NOTICE_VERSION } as any))).toBe('PORTAL_NOTICES_REQUIRED');
      await redeem(token);
      expect(await row(account.id)).toMatchObject({ ...current, privacyNoticeAcknowledgedAt: expect.any(Date), portalTermsAcceptedAt: expect.any(Date) });
      expect((await activation.info(await code(patientId, account))).notices).toBeNull();
    });
  });

  describe('Cuentas de tutor', () => {
    const guardian = { accessorType: 'GUARDIAN', guardianName: 'Tutora Ficticia' };
    const guardianPatient = (isDemo: boolean) => patient([[treating, 'ACTIVE']], { portalAccessMode: 'SHARED', isDemo });

    it('recepción recibe 403, no el motivo; quien trata, 409 salvo demostración y paciente de ejemplo a la vez', async () => {
      for (const [demo, isDemo] of [[false, false], [true, false], [false, true]] as const) {
        const patientId = await guardianPatient(isDemo); const account = await prepared(patientId, guardian);
        if (demo) process.env.DEMO_ENVIRONMENT = 'true'; else delete process.env.DEMO_ENVIRONMENT;
        const ask = (who: any) => outcome(accounts.issueCode(ws, who, patientId, account.id, { email: account.email }));
        expect(await ask(assistant)).toBe('PORTAL_TREATING_ONLY');
        expect(await denials(patientId, assistant.sub)).toBe(1);
        expect(await ask(treating)).toBe('PORTAL_GUARDIAN_NOT_AVAILABLE');
        expect(await liveCodes(patientId)).toBe(0);
        expect((await accounts.list(ws, treating, patientId))[0]).toMatchObject({ canIssueCode: false, codeBlockedReason: 'GUARDIAN_NOT_AVAILABLE' });
      }
    });

    it('en demostración con paciente de ejemplo se activa sin registrar textos; fuera, el código no se canjea', async () => {
      process.env.DEMO_ENVIRONMENT = 'true';
      const patientId = await guardianPatient(true); const account = await prepared(patientId, guardian); const token = await code(patientId, account);
      delete process.env.DEMO_ENVIRONMENT;
      expect(await outcome(activation.info(token))).toBe('PORTAL_ACTIVATION_INVALID');
      expect(await outcome(activation.redeem({ token, password: PASSWORD } as any))).toBe('PORTAL_ACTIVATION_INVALID');
      process.env.DEMO_ENVIRONMENT = 'true';
      await prisma.patient.update({ where: { id: patientId }, data: { isDemo: false } });
      expect(await outcome(activation.redeem({ token, password: PASSWORD } as any))).toBe('PORTAL_ACTIVATION_INVALID');
      await prisma.patient.update({ where: { id: patientId }, data: { isDemo: true } });
      expect(await activation.info(token)).toMatchObject({ accessorType: 'GUARDIAN', notices: null });
      await activation.redeem({ token, password: PASSWORD } as any);
      expect(await row(account.id)).toMatchObject({ isActive: true, privacyNoticeVersion: null, privacyNoticeAcknowledgedAt: null, portalTermsVersion: null, portalTermsAcceptedAt: null });
      // Cada tutor tiene la suya, y el paciente la propia.
      await prepared(patientId, guardian); await prepared(patientId);
      expect(await prisma.patientPortalAccount.count({ where: { patientId } })).toBe(3);
    });
  });
});
