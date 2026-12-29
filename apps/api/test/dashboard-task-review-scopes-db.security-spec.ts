import { PrismaClient } from '@prisma/client';
import { ClinicalAccessService, ClinicalScope } from '../src/clinical-access/clinical-access.service';
import { DashboardService } from '../src/dashboard/dashboard.service';
import { MessagesService } from '../src/messages/messages.service';
import { encryptField } from '../src/common/crypto/field-encryption';

/**
 * Condiciones de Argos para los mensajes sin leer del panel, contra PostgreSQL real:
 *  - `treatingScopes` (todos los pacientes en una consulta) da lo mismo que `resolveScope` paciente a
 *    paciente cuando este responde TREATING: con cualquier mezcla de estados, cada rol y en dos espacios.
 *  - Un acceso excepcional vigente deja leer la conversación, pero no suma mensajes al panel.
 * Solo con RACE_DATABASE_URL hacia una base DESECHABLE ya migrada; con RACE_DATABASE_REQUIRED=1 su
 * ausencia hace fallar la suite. El paso de CI lo recoge por el prefijo «dashboard-task-review».
 * Datos 100 % ficticios.
 */
const url = process.env.RACE_DATABASE_URL;
if (process.env.RACE_DATABASE_REQUIRED === '1' && !url) {
  throw new Error('RACE_DATABASE_REQUIRED=1 pero RACE_DATABASE_URL no está definida: este test no puede omitirse aquí.');
}
const describeDb = url ? describe : describe.skip;

type Role = 'OWNER' | 'ADMIN' | 'THERAPIST' | 'ASSISTANT';
const STATUSES = ['ACTIVE', 'PAUSED', 'DISCHARGED', 'CLOSED'] as const;
/** Todas las mezclas de estados que puede tener un actor con un paciente, incluida «ninguno» (16). */
const MIXES = Array.from({ length: 2 ** STATUSES.length }, (_, bits) => STATUSES.filter((_status, i) => bits & (1 << i)));
const MEMBERS: Array<{ key: string; role: Role; isClinician: boolean }> = [
  { key: 'owner-clinico', role: 'OWNER', isClinician: true },
  { key: 'owner-gestion', role: 'OWNER', isClinician: false },
  { key: 'admin-clinico', role: 'ADMIN', isClinician: true },
  { key: 'admin-gestion', role: 'ADMIN', isClinician: false },
  { key: 'terapeuta', role: 'THERAPIST', isClinician: true },
  { key: 'recepcion', role: 'ASSISTANT', isClinician: false },
];
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describeDb('Alcances del panel (PostgreSQL real)', () => {
  jest.setTimeout(60_000);
  let prisma: PrismaClient;
  let access: ClinicalAccessService;
  const run = `scopes-${Date.now()}`;
  let seq = 0;

  const user = async (key: string) => (await prisma.user.create({ data: { email: `${run}-${++seq}-${key}@example.com`, passwordHash: 'hash-ficticio', firstName: 'Nombre', lastName: 'Ficticio' } })).id;
  const workspace = async () => (await prisma.workspace.create({ data: { name: `Consulta ficticia ${run}` } })).id;
  const patient = async (workspaceId: string) => (await prisma.patient.create({ data: { workspaceId, firstName: 'Paciente', lastName: 'Ficticio' } })).id;
  const actor = (sub: string, role: Role, workspaceId: string, sid?: string) => ({ sub, role, workspaceId, sid, email: `${run}@example.com` }) as any;
  const processOf = (workspaceId: string, patientId: string, therapistId: string, status: (typeof STATUSES)[number], n = 0) => ({
    workspaceId, patientId, therapistId, status, title: 'Proceso ficticio', createdAt: ago(60 - n),
    pausedAt: status === 'PAUSED' ? ago(20 + n) : null,
    endedAt: status === 'CLOSED' || status === 'DISCHARGED' ? ago(10 + n) : null,
  });
  // Ninguna de las dos consultas ordena los procesos: el orden no forma parte del alcance.
  const plain = (scope: ClinicalScope) => ({
    ...scope,
    ownProcessIds: [...scope.ownProcessIds].sort(),
    activeProcessIds: [...scope.activeProcessIds].sort(),
    processWindows: scope.processWindows.map((w) => `${w.from.toISOString()}→${w.to?.toISOString() ?? 'abierta'}`).sort(),
  });

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: url });
    access = new ClinicalAccessService(prisma as any);
  });
  afterAll(async () => { await prisma?.$disconnect(); });

  describe('treatingScopes = resolveScope TREATING', () => {
    const spaces: Array<{ id: string; patients: string[] }> = [];
    const users: Record<string, string> = {};
    let removed: string;

    beforeAll(async () => {
      for (const { key } of MEMBERS) users[key] = await user(key);
      removed = await user('de-baja');
      for (let s = 0; s < 2; s += 1) {
        const id = await workspace();
        // En el segundo espacio las mismas personas tienen OTRO rol: el de un espacio no vale en el otro.
        await prisma.workspaceMember.createMany({ data: MEMBERS.map(({ key }, i) => {
          const { role, isClinician } = MEMBERS[(i + s) % MEMBERS.length];
          return { workspaceId: id, userId: users[key], role, isClinician };
        }) });
        await prisma.workspaceMember.create({ data: { workspaceId: id, userId: removed, role: 'THERAPIST', isClinician: true, status: 'REMOVED', removedAt: ago(1) } });
        const patients: string[] = [];
        for (const mix of MIXES) {
          const patientId = await patient(id);
          patients.push(patientId);
          await prisma.clinicalProcess.createMany({ data: [...Object.values(users), removed].flatMap((therapistId) => mix.map((status, n) => processOf(id, patientId, therapistId, status, n))) });
        }
        // Dos procesos del mismo estado, y otro en pausa sin fecha de pausa (dato antiguo).
        const repeated = await patient(id);
        patients.push(repeated);
        await prisma.clinicalProcess.createMany({ data: Object.values(users).flatMap((therapistId) => [
          processOf(id, repeated, therapistId, 'ACTIVE'), processOf(id, repeated, therapistId, 'ACTIVE', 5),
          processOf(id, repeated, therapistId, 'CLOSED', 3), { ...processOf(id, repeated, therapistId, 'PAUSED', 4), pausedAt: null },
        ]) });
        spaces.push({ id, patients });
      }
    });

    it.each([0, 1].flatMap((s) => MEMBERS.map((member, i) => [`espacio ${s + 1}`, `${MEMBERS[(i + s) % MEMBERS.length].role}${MEMBERS[(i + s) % MEMBERS.length].isClinician ? ' clínico' : ''}`, s, i] as const)))('%s, %s', async (_space, _label, s, i) => {
      const { role, isClinician } = MEMBERS[(i + s) % MEMBERS.length];
      const me = actor(users[MEMBERS[i].key], role, spaces[s].id);
      const expected = new Map<string, unknown>();
      // Se pregunta también por los pacientes del OTRO espacio: no pueden aparecer.
      for (const patientId of spaces.flatMap((space) => space.patients)) {
        const scope = await access.resolveScope(spaces[s].id, me, patientId);
        if (scope?.level === 'TREATING') expected.set(patientId, plain(scope));
      }
      // Control: 8 de las 16 mezclas llevan un proceso activo, más el paciente con dos activos.
      expect(expected.size).toBe(isClinician ? 9 : 0);
      const scopes = await access.treatingScopes(spaces[s].id, me);
      expect(new Map([...scopes].map(([id, scope]) => [id, plain(scope)]))).toEqual(expected);
      expect([...scopes.keys()].every((id) => spaces[s].patients.includes(id))).toBe(true);
    });

    it('un miembro dado de baja no trata a nadie, aunque conserve procesos activos', async () => {
      const me = actor(removed, 'THERAPIST', spaces[0].id);
      expect((await access.treatingScopes(spaces[0].id, me)).size).toBe(0);
      expect(await access.resolveScope(spaces[0].id, me, spaces[0].patients.at(-2)!)).toBeNull();
    });
  });

  describe('acceso excepcional vigente', () => {
    it.each([
      ['OWNER clínico sin proceso', 'OWNER', true, false],
      ['OWNER clínico con un proceso cerrado', 'OWNER', true, true],
      ['ADMIN sin perfil clínico', 'ADMIN', false, false],
    ] as const)('%s: lee la conversación, pero el panel no cuenta sus mensajes', async (_label, role, isClinician, formerAuthor) => {
      const workspaceId = await workspace();
      const [userId, therapistId] = [await user('titular'), await user('tratante')];
      await prisma.workspaceMember.createMany({ data: [
        { workspaceId, userId, role, isClinician }, { workspaceId, userId: therapistId, role: 'THERAPIST', isClinician: true },
      ] });
      const sid = `${run}-sid-${++seq}`;
      const expiresAt = new Date(Date.now() + DAY);
      await prisma.refreshToken.create({ data: { userId, workspaceId, tokenHash: `hash-ficticio-${sid}`, family: sid, expiresAt } });
      const other = await patient(workspaceId);
      await prisma.clinicalProcess.create({ data: processOf(workspaceId, other, therapistId, 'ACTIVE') });
      if (formerAuthor) await prisma.clinicalProcess.create({ data: processOf(workspaceId, other, userId, 'CLOSED') });
      await prisma.exceptionalAccessJustification.create({ data: {
        workspaceId, patientId: other, actorId: userId, actorRole: role, actorIsClinician: isClinician, reasonCode: 'LEGAL_REQUIREMENT',
        justification: encryptField('Explicación administrativa ficticia')!, authSessionId: sid, expiresAt, retentionUntil: expiresAt, ownerCountAtCreation: 1,
      } });
      const send = async (patientId: string) => {
        const conversation = await prisma.conversation.create({ data: { workspaceId, patientId } });
        // Uno reciente y otro de cuando el proceso cerrado seguía abierto.
        for (const days of [1, 30]) await prisma.message.create({ data: { conversationId: conversation.id, senderType: 'PATIENT', body: encryptField('Texto ficticio')!, createdAt: ago(days) } });
        return conversation.id;
      };
      const conversationId = await send(other);
      const me = actor(userId, role, workspaceId, sid);
      const panel = async () => {
        const result: any = await new DashboardService(prisma as any).get(me);
        return { result, unread: result.summary.unreadMessages, shown: result.attention.filter((item: any) => item.type === 'MESSAGE').length };
      };

      // El acceso está vigente: sin este control, los ceros de abajo no probarían nada.
      expect((await access.resolveScope(workspaceId, me, other))?.level).toBe('EXCEPTIONAL');
      expect((await access.treatingScopes(workspaceId, me)).has(other)).toBe(false);
      const before = await panel();
      expect(before).toMatchObject({ unread: 0, shown: 0 });
      expect(JSON.stringify(before.result)).not.toContain(conversationId);
      expect((await new MessagesService(prisma as any).thread(workspaceId, me, conversationId)).messages).toHaveLength(2);
      expect(await panel()).toMatchObject({ unread: 0, shown: 0 });

      // Un paciente que SÍ trata cuenta con normalidad, sin arrastrar al del acceso excepcional.
      const own = await patient(workspaceId);
      await prisma.clinicalProcess.create({ data: processOf(workspaceId, own, userId, 'ACTIVE') });
      await send(own);
      expect(await panel()).toMatchObject(isClinician ? { unread: 2, shown: 2 } : { unread: 0, shown: 0 });
      // Y a quien trata al otro le siguen saliendo los suyos: la lectura excepcional no los marca.
      const therapist: any = await new DashboardService(prisma as any).get(actor(therapistId, 'THERAPIST', workspaceId));
      expect(therapist.summary.unreadMessages).toBe(2);
    });
  });
});
