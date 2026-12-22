import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CsrfGuard } from '../src/common/guards/csrf.guard';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { PlatformAdminGuard } from '../src/platform/platform-admin.guard';
import { activationReportEnabled, PlatformActivationService } from '../src/platform/platform-activation.service';
import { ACTIVATION_ROW_KEYS, activationAlias, buildActivationRow, ActivationInput } from '../src/platform/platform-activation.view';
import { PlatformController } from '../src/platform/platform.controller';
import { portalEntryUrl } from '../src/sample-data/activation-signals';
import { SampleDataGuideService } from '../src/sample-data/sample-data-guide.service';
import { planRedate } from '../src/sample-data/sample-data-redate';
import { SampleDataController } from '../src/sample-data/sample-data.controller';

/**
 * Activación del E1 (arreglos 2 y 3 de Vega, revisión Argos 20/12). BD falsa que registra cada
 * llamada; la prueba contra PostgreSQL real está en activation-e1-db.security-spec.ts.
 * Datos 100 % ficticios.
 */

const DAY = 24 * 60 * 60 * 1000;
afterEach(() => jest.restoreAllMocks());

function withEnv(values: Record<string, string | undefined>) {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const [k, v] of Object.entries(values)) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
}

/** Prisma falso: $transaction(fn) ejecuta fn con el mismo proxy y registra modelo.método + args. */
function recordingDb(overrides: Record<string, any> = {}) {
  const calls: { op: string; args: any }[] = [];
  const db: any = new Proxy({}, {
    get: (_t, model: string) => {
      if (model === '__calls') return calls;
      if (model === 'then') return undefined;
      if (model === '$transaction') return async (fn: any) => fn(db);
      return new Proxy({}, {
        get: (_m, method: string) => async (args: any) => {
          const key = `${model}.${method}`;
          calls.push({ op: key, args });
          if (key in overrides) return typeof overrides[key] === 'function' ? overrides[key](args) : overrides[key];
          if (method === 'count') return 0;
          if (method === 'findMany' || method === 'groupBy') return [];
          if (method === 'findFirst' || method === 'findUnique') return null;
          if (method.endsWith('Many')) return { count: 1 };
          return { id: `${model}-x` };
        },
      });
    },
  });
  return db;
}
const writes = (db: any) => db.__calls.filter((c: any) => /\.(create|createMany|update|updateMany|delete|deleteMany|upsert)$/.test(c.op));

/* ------------------------------------------------------------------------------------------ */
/* Arreglo 3 · informe de activación                                                           */
/* ------------------------------------------------------------------------------------------ */

describe('Informe de activación · interruptor y ruta', () => {
  it('apagado salvo E1_ACTIVATION_REPORT_ENABLED="true" Y DEMO_ENVIRONMENT="true" exactos', () => {
    expect(activationReportEnabled({ DEMO_ENVIRONMENT: 'true', E1_ACTIVATION_REPORT_ENABLED: 'true' })).toBe(true);
    for (const flag of [undefined, '', 'false', 'TRUE', ' true', '1']) {
      expect(activationReportEnabled({ DEMO_ENVIRONMENT: 'true', E1_ACTIVATION_REPORT_ENABLED: flag })).toBe(false);
    }
    for (const demo of [undefined, '', 'false', 'TRUE', ' true']) {
      expect(activationReportEnabled({ DEMO_ENVIRONMENT: demo, E1_ACTIVATION_REPORT_ENABLED: 'true' })).toBe(false);
    }
  });

  it('GET /admin/activation lleva SOLO PlatformAdminGuard (404 a OWNER, ADMIN, THERAPIST, ASSISTANT y portal) y no-store', () => {
    const handler = PlatformController.prototype.activationReport;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([PlatformAdminGuard]);
    expect(Reflect.getMetadata('path', handler)).toBe('activation');
    expect(Reflect.getMetadata('method', handler)).toBe(0); // GET: solo lectura
    expect(Reflect.getMetadata('__headers__', handler)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
    // Ninguna otra ruta del informe (ni exportación, ni POST).
    const src = readFileSync(join(__dirname, '../src/platform/platform.controller.ts'), 'utf8');
    expect(src.match(/activation/gi)?.length).toBeGreaterThan(0);
    expect(src).not.toMatch(/activation\/(export|csv|send)/i);
  });

  describe('con el interruptor apagado', () => {
    withEnv({ DEMO_ENVIRONMENT: 'true', E1_ACTIVATION_REPORT_ENABLED: undefined });
    it('el controlador responde el mismo 404 que una ruta inexistente y el servicio no toca la BD', async () => {
      const db = recordingDb();
      const service = new PlatformActivationService(db);
      const controller = new PlatformController(db, {} as any, service);
      const error: any = (() => { try { controller.activationReport({ sub: 'u-admin' } as any, { originalUrl: '/api/v1/admin/activation?x=1', method: 'GET' }); } catch (e) { return e; } })();
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.getResponse()).toEqual({ message: 'Cannot GET /api/v1/admin/activation', error: 'Not Found', statusCode: 404 });
      await expect(service.report('u-admin')).rejects.toBeInstanceOf(NotFoundException);
      expect(db.__calls).toEqual([]);
    });
  });

  describe('fuera del piloto demo', () => {
    withEnv({ DEMO_ENVIRONMENT: 'false', E1_ACTIVATION_REPORT_ENABLED: 'true' });
    it('404 aunque el interruptor esté encendido', async () => {
      const db = recordingDb();
      await expect(new PlatformActivationService(db).report('u-admin')).rejects.toBeInstanceOf(NotFoundException);
      expect(db.__calls).toEqual([]);
    });
  });
});

describe('Informe de activación · fila (lista cerrada, fases y ventana)', () => {
  const loadedAt = new Date('2027-01-11T09:00:00Z');
  const base: ActivationInput = {
    position: 7, loadedAt, clearedAt: null, mfaEnabled: true, accessTimes: [], firstPortalOpenedAt: null, firstTaskReviewedAt: null, agendaActions: 0, messagesSent: 0,
  };
  const at = (days: number) => new Date(loadedAt.getTime() + days * DAY);

  it('solo las claves de la lista blanca, fecha con granularidad de día y alias correlativo', () => {
    const row = buildActivationRow({ ...base, accessTimes: [at(0)] }, at(1));
    expect(Object.keys(row).sort()).toEqual([...ACTIVATION_ROW_KEYS].sort());
    expect(row.alias).toBe('E1-07');
    expect(row.registeredOn).toBe('2027-01-11');
    expect(JSON.stringify(row)).not.toMatch(/metadata|ip|userAgent|email|name|title|workspaceId|T\d\d:/i);
    expect(activationAlias(123)).toBe('E1-123');
  });

  it('activada = portal + tarea revisada + 2 días distintos en los primeros 7 días; semana 2 aparte', () => {
    const activated = { ...base, accessTimes: [at(0), at(0.1), at(2)], firstPortalOpenedAt: at(0.2), firstTaskReviewedAt: at(2) };
    expect(buildActivationRow(activated, at(3))).toMatchObject({ phase: 'ACTIVATED', activeDays: 2, returnedWeek2: false, portalOpened: true, taskReviewed: true });
    expect(buildActivationRow({ ...activated, accessTimes: [...activated.accessTimes, at(9)] }, at(10)).phase).toBe('ACTIVATED_WEEK2');
    // Tarea revisada el día 8: ya no cuenta para activarse.
    expect(buildActivationRow({ ...activated, firstTaskReviewedAt: at(8) }, at(10)).phase).toBe('EXPLORING');
    // Un solo día de acceso: no se activa.
    expect(buildActivationRow({ ...activated, accessTimes: [at(0)] }, at(3)).phase).toBe('EXPLORING');
    expect(buildActivationRow(base, at(1)).phase).toBe('VERIFIED');
    expect(buildActivationRow({ ...base, mfaEnabled: false }, at(1)).phase).toBe('REGISTERED');
  });

  it('pasados 30 días: solo alias, alta y fase (el resto a null)', () => {
    const row = buildActivationRow({ ...base, accessTimes: [at(0), at(2)], firstPortalOpenedAt: at(1), firstTaskReviewedAt: at(1), agendaActions: 3, messagesSent: 2 }, at(31));
    expect(row).toEqual({
      alias: 'E1-07', registeredOn: '2027-01-11', phase: 'ACTIVATED', windowClosed: true,
      mfaEnabled: null, activeDays: null, returnedWeek2: null, portalOpened: null, taskReviewed: null, agendaActions: null, messagesSent: null, startedFromScratch: null,
    });
  });
});

describe('Informe de activación · consultas (sin cruce entre espacios, sin datos clínicos)', () => {
  withEnv({ DEMO_ENVIRONMENT: 'true', E1_ACTIVATION_REPORT_ENABLED: 'true', PLATFORM_ADMIN_EMAILS: 'admin.ficticio@example.com' });
  const now = new Date('2027-01-20T12:00:00Z');
  const loaded = (days: number) => new Date(now.getTime() - days * DAY);
  const spaces = [
    { id: 'ws-a', sampleDataLoadedAt: loaded(10), sampleDataClearedAt: null, purgedAt: null },
    { id: 'ws-jefe', sampleDataLoadedAt: loaded(9), sampleDataClearedAt: null, purgedAt: null },
    { id: 'ws-purged', sampleDataLoadedAt: loaded(8), sampleDataClearedAt: null, purgedAt: loaded(1) },
    { id: 'ws-b', sampleDataLoadedAt: loaded(5), sampleDataClearedAt: loaded(4), purgedAt: null },
  ];
  const owners: Record<string, string> = { 'ws-a': 'u-a', 'ws-b': 'u-b', 'ws-jefe': 'u-admin' };

  function db() {
    return recordingDb({
      'workspace.findMany': (args: any) => (args.select.purgedAt ? spaces : [{ id: 'ws-jefe' }]),
      'workspaceMember.findFirst': (args: any) => ({ userId: owners[args.where.workspaceId], user: { totpEnabled: true } }),
      'auditLog.groupBy': (args: any) => (args.where.workspaceId === 'ws-a'
        ? [{ action: 'SAMPLE_PORTAL_ACCESS_ISSUED', _count: { _all: 1 }, _min: { createdAt: loaded(9.5) } }, { action: 'THERAPEUTIC_TASK_UPDATED', _count: { _all: 2 }, _min: { createdAt: loaded(9) } }, { action: 'SESSION_RESCHEDULED', _count: { _all: 3 }, _min: { createdAt: loaded(9) } }]
        : [{ action: 'MESSAGE_SENT', _count: { _all: 4 }, _min: { createdAt: loaded(4) } }]),
      'refreshToken.findMany': (args: any) => (args.where.workspaceId === 'ws-a' ? [{ createdAt: loaded(10) }, { createdAt: loaded(8) }] : [{ createdAt: loaded(5) }]),
    });
  }

  it('dos espacios con actividad distinta no se mezclan; fuera los purgados y los del Jefe; alias estable', async () => {
    const report = await new PlatformActivationService(db()).report('u-admin', now);
    expect(report.rows.map((r) => r.alias)).toEqual(['E1-01', 'E1-04']);
    expect(report.rows[0]).toMatchObject({ phase: 'ACTIVATED', activeDays: 2, portalOpened: true, taskReviewed: true, agendaActions: 3, messagesSent: 0, startedFromScratch: false });
    expect(report.rows[1]).toMatchObject({ phase: 'VERIFIED', activeDays: 1, portalOpened: false, taskReviewed: false, agendaActions: 0, messagesSent: 4, startedFromScratch: true });
    for (const row of report.rows) expect(Object.keys(row).sort()).toEqual([...ACTIVATION_ROW_KEYS].sort());
  });

  it('cada consulta va acotada a SU espacio y a SU titular, sin metadata, IP ni navegador, y nunca a tablas clínicas', async () => {
    const fake = db();
    await new PlatformActivationService(fake).report('u-admin', now);
    const calls = fake.__calls as { op: string; args: any }[];
    const models = new Set(calls.map((c) => c.op.split('.')[0]));
    for (const forbidden of ['therapeuticTask', 'patient', 'session', 'message', 'conversation', 'clinicalProcess', 'patientPortalAccount']) expect(models.has(forbidden)).toBe(false);

    for (const c of calls.filter((x) => x.op === 'auditLog.groupBy')) {
      expect(owners[c.args.where.workspaceId]).toBe(c.args.where.actorId);
      expect(c.args.by).toEqual(['action']);
      expect(JSON.stringify(c.args)).not.toMatch(/ipAddress|userAgent|entityId/);
      expect(c.args.select).toBeUndefined();
    }
    for (const c of calls.filter((x) => x.op === 'refreshToken.findMany')) {
      expect(owners[c.args.where.workspaceId]).toBe(c.args.where.userId);
      expect(c.args.select).toEqual({ createdAt: true });
    }
    // Los del Jefe y los purgados no se consultan.
    expect(calls.some((c) => JSON.stringify(c.args?.where ?? {}).includes('ws-purged') && c.op !== 'workspace.findMany')).toBe(false);
    expect(calls.filter((c) => c.op === 'auditLog.groupBy').map((c) => c.args.where.workspaceId)).toEqual(['ws-a', 'ws-b']);
    // Ni nombre ni email del espacio o de las personas en ningún select.
    for (const c of calls) expect(JSON.stringify(c.args?.select ?? {})).not.toMatch(/"(name|email|firstName|lastName|metadata|ipAddress|userAgent|tokenHash)"/);
  });

  it('«tarea revisada» solo desde THERAPEUTIC_TASK_UPDATED con la transición filtrada en el where', async () => {
    const fake = db();
    await new PlatformActivationService(fake).report('u-admin', now);
    const where = fake.__calls.find((c: any) => c.op === 'auditLog.groupBy').args.where;
    expect(JSON.stringify(where.OR)).toContain('"action":"THERAPEUTIC_TASK_UPDATED"');
    expect(JSON.stringify(where.OR)).toContain('"path":["from"],"equals":"SUBMITTED"');
    expect(JSON.stringify(where.OR)).toContain('"equals":"COMPLETED"');
    expect(JSON.stringify(where.OR)).toContain('"equals":"CHANGES_REQUESTED"');
  });

  it('audita PLATFORM_ACTIVATION_VIEWED con { workspaces: n } y no escribe nada más', async () => {
    const fake = db();
    await new PlatformActivationService(fake).report('u-admin', now);
    const w = writes(fake);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ op: 'platformAuditLog.create', args: { data: { actorId: 'u-admin', action: 'PLATFORM_ACTIVATION_VIEWED', metadata: { workspaces: 2 } } } });
  });

  it('el servicio no escribe en logs de aplicación', () => {
    const src = readFileSync(join(__dirname, '../src/platform/platform-activation.service.ts'), 'utf8') + readFileSync(join(__dirname, '../src/platform/platform-activation.view.ts'), 'utf8');
    expect(src).not.toMatch(/Logger|console\./);
    expect(src).not.toMatch(/therapeuticTask\.|\.patient\.|\.session\.|\.message\./);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Arreglo 2 · primer minuto guiado                                                            */
/* ------------------------------------------------------------------------------------------ */

describe('Primer minuto guiado · rutas', () => {
  it('first-steps y redate cuelgan de JwtAuthGuard + CsrfGuard; ambas no-store', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SampleDataController)).toEqual([JwtAuthGuard, CsrfGuard]);
    for (const handler of [SampleDataController.prototype.firstSteps, SampleDataController.prototype.redate]) {
      expect(Reflect.getMetadata('__headers__', handler)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
    }
  });

  it('URL del portal para el QR: solo la entrada fija, sin parámetros ni credenciales', () => {
    expect(portalEntryUrl({ WEB_ORIGIN: 'https://demo.example.test' })).toBe('https://demo.example.test/portal/login');
    expect(portalEntryUrl({ WEB_ORIGIN: 'https://demo.example.test/algo?token=x#y' })).toBe('https://demo.example.test/portal/login');
    expect(portalEntryUrl({ WEB_ORIGIN: 'http://localhost:3000' })).toBe('http://localhost:3000/portal/login');
    expect(portalEntryUrl({ WEB_ORIGIN: 'http://demo.example.test' })).toBeNull();
    expect(portalEntryUrl({ WEB_ORIGIN: 'https://usuario:clave@demo.example.test' })).toBeNull();
    expect(portalEntryUrl({ WEB_ORIGIN: 'javascript:alert(1)' })).toBeNull();
    expect(portalEntryUrl({ WEB_ORIGIN: 'no es una url' })).toBeNull();
  });
});

describe('Primer minuto guiado · tarjeta «Tres cosas para probar»', () => {
  const owner = { sub: 'u-owner', workspaceId: 'ws-1', role: 'OWNER', email: 'titular@example.com' } as any;
  const loadedAt = new Date('2027-01-11T09:00:00Z');
  const membership = (role: string) => ({ 'workspaceMember.findFirst': (a: any) => (a.where.workspaceId === 'ws-1' && a.where.userId === 'u-owner' && a.where.status === 'ACTIVE' ? { role } : null) });
  const loaded = { 'workspace.findUnique': { sampleDataLoadedAt: loadedAt, sampleDataClearedAt: null } };

  describe.each([undefined, '', 'false', 'TRUE', ' true'])('DEMO_ENVIRONMENT=%j', (value) => {
    withEnv({ DEMO_ENVIRONMENT: value });
    it('404 en first-steps y redate sin tocar la BD', async () => {
      const db = recordingDb({ ...membership('OWNER'), ...loaded });
      const svc = new SampleDataGuideService(db);
      await expect(svc.firstSteps('ws-1', owner)).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.redate('ws-1', owner, {})).rejects.toBeInstanceOf(NotFoundException);
      expect(db.__calls).toEqual([]);
    });
  });

  describe('en el piloto demo', () => {
    withEnv({ DEMO_ENVIRONMENT: 'true', WEB_ORIGIN: 'https://demo.example.test' });

    it('OWNER con datos de ejemplo: estado de SUS acciones (desde la auditoría) y solo la URL del portal', async () => {
      const db = recordingDb({
        ...membership('OWNER'), ...loaded,
        'auditLog.count': (a: any) => (a.where.action === 'SAMPLE_PORTAL_ACCESS_ISSUED' ? 1 : 0),
      });
      const result = await new SampleDataGuideService(db).firstSteps('ws-1', owner);
      expect(result).toEqual({ visible: true, steps: { agenda: false, taskReview: false, portal: true }, portalUrl: 'https://demo.example.test/portal/login' });
      const counts = db.__calls.filter((c: any) => c.op === 'auditLog.count');
      expect(counts).toHaveLength(3);
      for (const c of counts) expect(c.args.where).toMatchObject({ workspaceId: 'ws-1', actorId: 'u-owner', createdAt: { gte: loadedAt } });
      expect(db.__calls.some((c: any) => /^(therapeuticTask|patient|session|message)\./.test(c.op))).toBe(false);
      expect(writes(db)).toEqual([]);
    });

    it('tras borrar los datos de ejemplo, o sin cargarlos: visible=false', async () => {
      for (const ws of [{ sampleDataLoadedAt: loadedAt, sampleDataClearedAt: new Date() }, { sampleDataLoadedAt: null, sampleDataClearedAt: null }, null]) {
        const db = recordingDb({ ...membership('OWNER'), 'workspace.findUnique': ws });
        expect(await new SampleDataGuideService(db).firstSteps('ws-1', owner)).toEqual({ visible: false, steps: null, portalUrl: null });
      }
    });

    it.each(['ADMIN', 'THERAPIST', 'ASSISTANT'])('%s (según la BD): visible=false (sin paso del portal) y redate → 403 sin escribir', async (role) => {
      const db = recordingDb({ ...membership(role), ...loaded });
      const svc = new SampleDataGuideService(db);
      expect(await svc.firstSteps('ws-1', owner)).toEqual({ visible: false, steps: null, portalUrl: null });
      await expect(svc.redate('ws-1', owner, {})).rejects.toBeInstanceOf(ForbiddenException);
      expect(writes(db)).toEqual([]);
      expect(db.__calls.every((c: any) => c.op === 'workspaceMember.findFirst')).toBe(true);
    });

    it('token de portal → 403 sin consultar nada; titular de OTRO espacio → 403', async () => {
      const db = recordingDb({ ...membership('OWNER'), ...loaded });
      const svc = new SampleDataGuideService(db);
      await expect(svc.firstSteps('ws-1', { ...owner, role: 'PATIENT' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.__calls).toEqual([]);
      await expect(svc.firstSteps('ws-2', { ...owner, workspaceId: 'ws-2' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(svc.redate('ws-2', { ...owner, workspaceId: 'ws-2' }, {})).rejects.toBeInstanceOf(ForbiddenException);
      expect(writes(db)).toEqual([]);
    });
  });
});

describe('Primer minuto guiado · citas desde el día de entrada', () => {
  withEnv({ DEMO_ENVIRONMENT: 'true' });
  const owner = { sub: 'u-owner', workspaceId: 'ws-1', role: 'OWNER' } as any;
  const local = (y: number, m: number, d: number, h = 10) => new Date(y, m - 1, d, h, 0, 0, 0);
  const loadedAt = local(2027, 1, 11, 8); // lunes
  const session = (id: string, start: Date) => ({ id, startsAt: start, endsAt: new Date(start.getTime() + 50 * 60_000) });

  it('plan: mismo desplazamiento para todas, de lunes a viernes, y sin moverse si ya están al día', () => {
    const sessions = [session('past', local(2027, 1, 8)), session('today', local(2027, 1, 11)), session('future', local(2027, 1, 14))];
    expect(planRedate(sessions, loadedAt, local(2027, 1, 11, 20))).toEqual({ shiftDays: 0, sessions: [] });
    const plan = planRedate(sessions, loadedAt, local(2027, 1, 13, 9)); // miércoles: +2
    expect(plan.shiftDays).toBe(2);
    const byId = Object.fromEntries(plan.sessions.map((s) => [s.id, s]));
    expect(byId.past.startsAt).toEqual(local(2027, 1, 8)); // domingo 10 → viernes 8 (pasada: hacia atrás)
    expect(byId.today.startsAt).toEqual(local(2027, 1, 13));
    expect(byId.future.startsAt).toEqual(local(2027, 1, 18)); // sábado 16 → lunes 18 (futura: hacia delante)
    for (const s of plan.sessions) expect(s.endsAt.getTime() - s.startsAt.getTime()).toBe(50 * 60_000);
  });

  function redateDb(extra: Record<string, any> = {}) {
    return recordingDb({
      'workspaceMember.findFirst': (a: any) => (a.where.workspaceId === 'ws-1' && a.where.userId === 'u-owner' ? { role: 'OWNER' } : null),
      'workspace.findUnique': { sampleDataLoadedAt: loadedAt, sampleDataClearedAt: null, sampleDataDatedAt: null },
      'session.findMany': [session('s1', local(2027, 1, 12)), session('s2', local(2027, 1, 7))],
      ...extra,
    });
  }

  it('solo toca citas de pacientes isDemo del propio espacio (ambos filtros en cada escritura) y lo audita con recuentos', async () => {
    const db = redateDb();
    const result = await new SampleDataGuideService(db).redate('ws-1', owner, { ip: '203.0.113.7' }, local(2027, 1, 18, 9));
    expect(result).toEqual({ redated: true, shiftDays: 7, sessions: 2 });
    const read = db.__calls.find((c: any) => c.op === 'session.findMany');
    expect(read.args.where).toEqual({ workspaceId: 'ws-1', patient: { workspaceId: 'ws-1', isDemo: true } });
    // Solo metadatos de agenda (seriesSlotAt: hora de pauta de las citas periódicas).
    expect(read.args.select).toEqual({ id: true, startsAt: true, endsAt: true, seriesSlotAt: true });
    const updates = db.__calls.filter((c: any) => c.op === 'session.updateMany');
    expect(updates).toHaveLength(2);
    for (const u of updates) {
      expect(u.args.where).toMatchObject({ workspaceId: 'ws-1', patient: { workspaceId: 'ws-1', isDemo: true } });
      expect(Object.keys(u.args.data).sort()).toEqual(['endsAt', 'startsAt']);
    }
    const claim = db.__calls.find((c: any) => c.op === 'workspace.updateMany');
    expect(claim.args.where).toMatchObject({ id: 'ws-1', sampleDataClearedAt: null, sampleDataDatedAt: null });
    const audit = db.__calls.find((c: any) => c.op === 'auditLog.create');
    expect(audit.args.data).toMatchObject({ workspaceId: 'ws-1', actorId: 'u-owner', action: 'SAMPLE_DATA_REDATED', metadata: { dataset: 'E1', shiftDays: 7, sessions: 2 } });
    expect(JSON.stringify(audit.args.data.metadata)).not.toMatch(/patient|s1|s2/);
    expect(db.__calls.some((c: any) => /^(therapeuticTask|patient|message)\./.test(c.op))).toBe(false);
  });

  it('idempotente: ya al día, otra petición ganó el compare-and-set, sin datos de ejemplo o con solicitudes del portal pendientes → nada', async () => {
    const cases = [
      redateDb({ 'workspace.findUnique': { sampleDataLoadedAt: loadedAt, sampleDataClearedAt: null, sampleDataDatedAt: local(2027, 1, 18, 7) } }),
      redateDb({ 'workspace.updateMany': { count: 0 } }),
      redateDb({ 'workspace.findUnique': { sampleDataLoadedAt: loadedAt, sampleDataClearedAt: new Date(), sampleDataDatedAt: null } }),
      redateDb({ 'workspace.findUnique': { sampleDataLoadedAt: null, sampleDataClearedAt: null, sampleDataDatedAt: null } }),
      redateDb({ 'appointmentRequest.count': 1 }),
    ];
    for (const db of cases) {
      expect(await new SampleDataGuideService(db).redate('ws-1', owner, {}, local(2027, 1, 18, 9))).toEqual({ redated: false, shiftDays: 0, sessions: 0 });
      expect(db.__calls.some((c: any) => c.op === 'session.updateMany' || c.op === 'auditLog.create')).toBe(false);
    }
  });
});
