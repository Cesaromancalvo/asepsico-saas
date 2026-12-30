import { ForbiddenException, INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import * as cookieParser from 'cookie-parser';
import request = require('supertest');
import * as bcrypt from 'bcryptjs';
import { PortalService } from '../src/portal/portal.service';
import { portalPasswordFingerprint } from '../src/portal/portal-password-fingerprint.util';
import { PortalController } from '../src/portal/portal.controller';
import { PortalGuard } from '../src/portal/portal.guard';
import { CsrfGuard } from '../src/common/guards/csrf.guard';
import { PrismaService } from '../src/database/prisma.service';
import { PatientCoreService } from '../src/patients/patient-core.service';

function prismaMock(){const p:any={
  portalActivationToken:{updateMany:jest.fn().mockResolvedValue({count:0})},
  patient:{findFirst:jest.fn(),updateMany:jest.fn().mockResolvedValue({count:1})}, patientPortalAccount:{findFirst:jest.fn(),findUnique:jest.fn(),create:jest.fn(),upsert:jest.fn(),update:jest.fn(async()=>{throw new Error('update solo por id no permitido');}),updateMany:jest.fn().mockResolvedValue({count:1})},
  auditLog:{create:jest.fn()}, session:{findMany:jest.fn()}, therapeuticTask:{findMany:jest.fn()}, consentRecord:{findMany:jest.fn()}, invoice:{findMany:jest.fn()}, resourceShare:{findMany:jest.fn().mockResolvedValue([])}
}; p.$transaction=jest.fn(async(cb:any)=>cb(p)); p.$queryRaw=jest.fn().mockResolvedValue([{id:'a1'}]); return p;}
const jwt:any={signAsync:jest.fn().mockResolvedValue('portal-token')};

describe('Patient portal security',()=>{
  it('uses a generic error for unknown credentials',async()=>{
    const prisma=prismaMock(); prisma.patientPortalAccount.findFirst.mockResolvedValue(null);
    const service=new PortalService(prisma,jwt);
    await expect(service.login({email:'missing@example.com',password:'Password1234'})).rejects.toBeInstanceOf(UnauthorizedException);
  });

  // La espera a los 5 fallos se prueba contra PostgreSQL en portal-login-lockout.security-spec.
  it('a failed attempt is recorded in one write scoped to the account and its workspace',async()=>{
    const prisma=prismaMock(); prisma.patientPortalAccount.findFirst.mockResolvedValue({id:'a1',workspaceId:'ws-1',patientId:'p1',failedLoginAttempts:4,passwordHash:await bcrypt.hash('Correct12345',4),lockedUntil:null,patient:{id:'p1',status:'ACTIVE'}});
    const service=new PortalService(prisma,jwt);
    await expect(service.login({email:'p@example.com',password:'Wrong123456'})).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining(['a1','ws-1','p1']));
    expect(prisma.patientPortalAccount.updateMany).not.toHaveBeenCalled();
  });

  it.each(['BLOCKED','ARCHIVED'])('H2: login fails with the generic error when the patient is %s, even with the right password',async(status)=>{
    const prisma=prismaMock(); jwt.signAsync.mockClear();
    prisma.patientPortalAccount.findFirst.mockResolvedValue({id:'a1',workspaceId:'ws-1',patientId:'p1',accessorType:'PATIENT',failedLoginAttempts:0,passwordHash:await bcrypt.hash('Correct12345',4),lockedUntil:null,patient:{id:'p1',status}});
    const error:any=await new PortalService(prisma,jwt).login({email:'p@example.com',password:'Correct12345'}).catch(e=>e);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(error.message).toBe('Credenciales incorrectas');
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('dashboard queries only the authenticated patient and excludes clinical notes',async()=>{
    const prisma=prismaMock(); prisma.patientPortalAccount.findFirst.mockResolvedValue({id:'a1'}); prisma.patient.findFirst.mockResolvedValue({id:'p1',firstName:'Ana',lastName:'Sol'});
    prisma.session.findMany.mockResolvedValue([]); prisma.therapeuticTask.findMany.mockResolvedValue([]); prisma.consentRecord.findMany.mockResolvedValue([]); prisma.invoice.findMany.mockResolvedValue([]);
    const service=new PortalService(prisma,jwt); await service.dashboard({portalAccountId:'a1',patientId:'p1',workspaceId:'ws-1'});
    expect(prisma.session.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({patientId:'p1',workspaceId:'ws-1'}),select:expect.not.objectContaining({notes:true,internalSummary:true})}));
    expect(prisma.therapeuticTask.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({patientId:'p1'}),select:expect.not.objectContaining({clinicianNotes:true})}));
  });
});

describe('Patient portal usability persistence',()=>{
  it('returns the forced-password-change state in the dashboard',async()=>{
    const prisma=prismaMock(); prisma.patientPortalAccount.findFirst.mockResolvedValue({id:'a1',mustChangePassword:true}); prisma.patient.findFirst.mockResolvedValue({id:'p1',firstName:'Ana',lastName:'Sol'});
    prisma.session.findMany.mockResolvedValue([]); prisma.therapeuticTask.findMany.mockResolvedValue([]); prisma.consentRecord.findMany.mockResolvedValue([]); prisma.invoice.findMany.mockResolvedValue([]);
    const result:any=await new PortalService(prisma,jwt).dashboard({portalAccountId:'a1',patientId:'p1',workspaceId:'ws-1'});
    expect(result).toEqual({mustChangePassword:true});
  });

  it('persists a changed password and clears the temporary-password flag',async()=>{
    const prisma=prismaMock(); const currentHash=await bcrypt.hash('Temporary1234',4);
    prisma.patientPortalAccount.findFirst.mockResolvedValue({id:'a1',isActive:true,passwordHash:currentHash});
    const result=await new PortalService(prisma,jwt).changePassword({portalAccountId:'a1',patientId:'p1',workspaceId:'ws-1'},{currentPassword:'Temporary1234',newPassword:'Permanent1234'} as any);
    expect(result).toEqual({accessToken:'portal-token'});
    const update=prisma.patientPortalAccount.updateMany.mock.calls[0][0];
    expect(update.where).toEqual(expect.objectContaining({id:'a1',patientId:'p1',workspaceId:'ws-1'}));
    expect(update.data.mustChangePassword).toBe(false);
    expect(await bcrypt.compare('Permanent1234',update.data.passwordHash)).toBe(true);
    expect(prisma.auditLog.create).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// A2: cambiar portalAccessMode (PATCH /patients/:id) revoca las cuentas incompatibles en la
// MISMA transacción que el cambio de modo, y lo audita. El doble de Prisma simula la
// transacción: las escrituras hechas vía `tx` solo se confirman si el callback termina bien;
// las hechas directamente sobre `prisma` (fuera de transacción) se confirman al momento.
// ---------------------------------------------------------------------------------------------
type Account={id:string;workspaceId:string;patientId:string;accessorType:'PATIENT'|'GUARDIAN';isActive:boolean};
function transactionalPrisma(initialMode:string, accounts:Account[], opts:{failAuditAction?:string;treats?:boolean}={}){
  let state={patient:{id:'p1',workspaceId:'ws-1',status:'ACTIVE',portalAccessMode:initialMode,firstName:'Paciente',lastName:'Ficticio',consultationReason:null as any},accounts:accounts.map(a=>({...a})),audit:[] as any[]};
  const clone=(s:typeof state)=>({patient:{...s.patient},accounts:s.accounts.map(a=>({...a})),audit:[...s.audit]});
  const matches=(a:Account,where:any)=>Object.entries(where).every(([k,v]:any)=>{
    if(v&&typeof v==='object'&&'in' in v) return v.in.includes((a as any)[k]);
    return (a as any)[k]===v;
  });
  const client=(get:()=>typeof state)=>({
    patient:{
      findFirst:jest.fn(async({where,select}:any)=>{
        const p=get().patient; if(where.id!==p.id||where.workspaceId!==p.workspaceId) return null;
        // select solo de portalAccessMode = lectura del modo previo; el select de la vista
        // general (get(), con id) recibe la fila con sus relaciones.
        if(select&&!select.id) return {portalAccessMode:p.portalAccessMode};
        return {...p,_count:{sessions:0,clinicalProcesses:0},clinicalProcesses:[],sessions:[]};
      }),
      updateMany:jest.fn(async({where,data}:any)=>{
        const p=get().patient; if(where.id!==p.id||where.workspaceId!==p.workspaceId) return {count:0};
        for(const [k,v] of Object.entries(data)) if(v!==undefined) (p as any)[k]=v;
        return {count:1};
      }),
    },
    // Quien cambia el modo trata al paciente (proceso ACTIVO); sin él, 403.
    workspaceMember:{findFirst:jest.fn(async()=>({role:'ADMIN',isClinician:opts.treats!==false}))},
    $queryRaw:jest.fn(async()=>(opts.treats===false?[]:[{id:'proc-1'}])),
    portalActivationToken:{updateMany:jest.fn().mockResolvedValue({count:0})},
    patientPortalAccount:{
      findMany:jest.fn(async({where}:any)=>get().accounts.filter(a=>matches(a,where)).map(a=>({id:a.id}))),
      updateMany:jest.fn(async({where,data}:any)=>{const hit=get().accounts.filter(a=>matches(a,where)); hit.forEach(a=>Object.assign(a,data)); return {count:hit.length};}),
    },
    auditLog:{create:jest.fn(async({data}:any)=>{ if(opts.failAuditAction&&data.action===opts.failAuditAction) throw new Error('audit down'); get().audit.push(data); return data; })},
    session:{findMany:jest.fn().mockResolvedValue([])},
    // Reserva desde el portal: sin solicitudes pendientes en estos escenarios.
    appointmentRequest:{findMany:jest.fn().mockResolvedValue([]),updateMany:jest.fn().mockResolvedValue({count:0})},
  });
  const root:any=client(()=>state);
  root.$transaction=jest.fn(async(cb:any)=>{
    const draft=clone(state); const tx=client(()=>draft); root.lastTx=tx;
    const result=await cb(tx); state=draft; return result;
  });
  return {prisma:root, state:()=>state};
}
const accountsShared=():Account[]=>[
  {id:'acc-pat',workspaceId:'ws-1',patientId:'p1',accessorType:'PATIENT',isActive:true},
  {id:'acc-tut',workspaceId:'ws-1',patientId:'p1',accessorType:'GUARDIAN',isActive:true},
];

describe('Changing portalAccessMode revokes incompatible portal accounts',()=>{
  const admin:any={sub:'u-admin',role:'ADMIN',workspaceId:'ws-1'};

  it('SHARED -> PATIENT_ONLY deactivates the GUARDIAN account inside the transaction and audits modes and ids',async()=>{
    const {prisma,state}=transactionalPrisma('SHARED',accountsShared());
    await new PatientCoreService(prisma).update('ws-1',admin,'p1',{portalAccessMode:'PATIENT_ONLY'} as any);
    const s=state();
    expect(s.patient.portalAccessMode).toBe('PATIENT_ONLY');
    expect(s.accounts.find(a=>a.id==='acc-tut')!.isActive).toBe(false);
    expect(s.accounts.find(a=>a.id==='acc-pat')!.isActive).toBe(true);
    expect(s.audit).toContainEqual(expect.objectContaining({workspaceId:'ws-1',action:'PATIENT_PORTAL_ACCESS_MODE_CHANGED',entityId:'p1',metadata:{previousMode:'SHARED',newMode:'PATIENT_ONLY',revokedAccountIds:['acc-tut']}}));
    // Revocación hecha con el cliente transaccional y acotada a workspace + paciente.
    expect(prisma.patientPortalAccount.updateMany).not.toHaveBeenCalled();
    expect(prisma.lastTx.patientPortalAccount.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({workspaceId:'ws-1',patientId:'p1'}),data:{isActive:false}}));
  });

  it('C1: locks the patient row before reading the previous mode',async()=>{
    const {prisma}=transactionalPrisma('SHARED',accountsShared());
    await new PatientCoreService(prisma).update('ws-1',admin,'p1',{portalAccessMode:'PATIENT_ONLY'} as any);
    const tx=prisma.lastTx;
    const firstWrite=tx.patient.updateMany.mock.invocationCallOrder[0];
    const firstRead=tx.patient.findFirst.mock.invocationCallOrder[0];
    expect(firstWrite).toBeLessThan(firstRead);
    expect(tx.patient.updateMany.mock.calls[0][0].where).toEqual({id:'p1',workspaceId:'ws-1'});
  });

  it('SHARED -> GUARDIAN_ONLY deactivates the PATIENT account',async()=>{
    const {prisma,state}=transactionalPrisma('SHARED',accountsShared());
    await new PatientCoreService(prisma).update('ws-1',admin,'p1',{portalAccessMode:'GUARDIAN_ONLY'} as any);
    const s=state();
    expect(s.accounts.find(a=>a.id==='acc-pat')!.isActive).toBe(false);
    expect(s.accounts.find(a=>a.id==='acc-tut')!.isActive).toBe(true);
    expect(s.audit).toContainEqual(expect.objectContaining({action:'PATIENT_PORTAL_ACCESS_MODE_CHANGED',metadata:{previousMode:'SHARED',newMode:'GUARDIAN_ONLY',revokedAccountIds:['acc-pat']}}));
  });

  it('does not touch accounts of other patients or workspaces',async()=>{
    const others:Account[]=[
      {id:'acc-other-p',workspaceId:'ws-1',patientId:'p2',accessorType:'GUARDIAN',isActive:true},
      {id:'acc-other-ws',workspaceId:'ws-2',patientId:'p1',accessorType:'GUARDIAN',isActive:true},
    ];
    const {prisma,state}=transactionalPrisma('SHARED',[...accountsShared(),...others]);
    await new PatientCoreService(prisma).update('ws-1',admin,'p1',{portalAccessMode:'PATIENT_ONLY'} as any);
    expect(state().accounts.filter(a=>a.id.startsWith('acc-other')).every(a=>a.isActive)).toBe(true);
  });

  it('if the audit of the mode change fails, neither the mode nor the revocation is committed',async()=>{
    const {prisma,state}=transactionalPrisma('SHARED',accountsShared(),{failAuditAction:'PATIENT_PORTAL_ACCESS_MODE_CHANGED'});
    await expect(new PatientCoreService(prisma).update('ws-1',admin,'p1',{portalAccessMode:'PATIENT_ONLY'} as any)).rejects.toThrow('audit down');
    const s=state();
    expect(s.patient.portalAccessMode).toBe('SHARED');
    expect(s.accounts.every(a=>a.isActive)).toBe(true);
    expect(s.audit).toHaveLength(0);
  });

  it('quien no trata al paciente no cambia el modo: 403 auditado y nada cambia; con el mismo modo no se bloquea',async()=>{
    const {prisma,state}=transactionalPrisma('SHARED',accountsShared(),{treats:false});
    const service=new PatientCoreService(prisma);
    const error:any=await service.update('ws-1',admin,'p1',{portalAccessMode:'PATIENT_ONLY',phone:'611111111'} as any).catch(e=>e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse().code).toBe('PORTAL_TREATING_ONLY');
    expect(state().patient).toMatchObject({portalAccessMode:'SHARED'});
    expect((state().patient as any).phone).toBeUndefined();
    expect(state().accounts.every(a=>a.isActive)).toBe(true);
    expect(state().audit).toEqual([expect.objectContaining({action:'CLINICAL_ACCESS_DENIED',entityId:'p1',metadata:{resource:'portal-access-mode',reason:'NO_PROCESS',role:'ADMIN'}})]);
    await service.update('ws-1',admin,'p1',{portalAccessMode:'SHARED',phone:'611111111'} as any);
    expect((state().patient as any).phone).toBe('611111111');
  });

  it('el cambio de modo anula los códigos sin usar del paciente en la misma transacción',async()=>{
    const {prisma}=transactionalPrisma('SHARED',accountsShared());
    await new PatientCoreService(prisma).update('ws-1',admin,'p1',{portalAccessMode:'PATIENT_ONLY'} as any);
    expect(prisma.lastTx.portalActivationToken.updateMany).toHaveBeenCalledWith({where:{workspaceId:'ws-1',patientId:'p1',usedAt:null,revokedAt:null},data:{revokedAt:expect.any(Date)}});
  });

  it('an update without portalAccessMode does not touch portal accounts',async()=>{
    const {prisma,state}=transactionalPrisma('SHARED',accountsShared());
    await new PatientCoreService(prisma).update('ws-1',admin,'p1',{phone:'600000000'} as any);
    expect(state().accounts.every(a=>a.isActive)).toBe(true);
    expect(state().audit.map((a:any)=>a.action)).toEqual(['PATIENT_UPDATED']);
  });
});

describe('POST /patients persists portalAccessMode',()=>{
  const admin:any={sub:'u-admin',role:'ADMIN',workspaceId:'ws-1'};
  function createPrisma(){
    const tx:any={
      patient:{create:jest.fn(async({data}:any)=>({id:'p-new',...data,portalAccessMode:data.portalAccessMode??'PATIENT_ONLY',consultationReason:null}))},
      auditLog:{create:jest.fn()},
    };
    return {tx,prisma:{$transaction:jest.fn(async(cb:any)=>cb(tx))} as any};
  }

  it('al crear la ficha solo se admite el modo por defecto: otro modo → 403 auditado y sin paciente',async()=>{
    const {tx,prisma}=createPrisma();
    prisma.auditLog={create:jest.fn()};
    const error:any=await new PatientCoreService(prisma).create('ws-1',admin,{firstName:'Paciente',lastName:'Ficticio',portalAccessMode:'SHARED'} as any).catch(e=>e);
    expect(error.getResponse().code).toBe('PORTAL_TREATING_ONLY');
    expect(tx.patient.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({action:'CLINICAL_ACCESS_DENIED',metadata:expect.objectContaining({resource:'portal-access-mode'})})});
  });

  it('PATIENT_ONLY explícito se guarda y se audita solo el nombre del modo',async()=>{
    const {tx,prisma}=createPrisma();
    await new PatientCoreService(prisma).create('ws-1',admin,{firstName:'Paciente',lastName:'Ficticio',email:'paciente.ficticio@example.com',portalAccessMode:'PATIENT_ONLY'} as any);
    expect(tx.patient.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({workspaceId:'ws-1',portalAccessMode:'PATIENT_ONLY'})}));
    expect(tx.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({action:'PATIENT_CREATED',entityId:'p-new',metadata:{portalAccessMode:'PATIENT_ONLY'}})});
    expect(JSON.stringify(tx.auditLog.create.mock.calls)).not.toContain('example.com');
  });

  it('without portalAccessMode falls back to the schema default',async()=>{
    const {tx,prisma}=createPrisma();
    await new PatientCoreService(prisma).create('ws-1',admin,{firstName:'Paciente',lastName:'Ficticio'} as any);
    expect(tx.auditLog.create).toHaveBeenCalledWith({data:expect.objectContaining({metadata:{portalAccessMode:'PATIENT_ONLY'}})});
  });
});

// ---------------------------------------------------------------------------------------------
// H1: el PortalGuard comprueba en cada petición que la cuenta siga activa, que el paciente no
// esté borrado y que el modo de acceso actual admita ese tipo de cuenta. Un JWT vigente (30 min)
// de una cuenta revocada no sirve para nada. Prueba HTTP real con el guard real.
// ---------------------------------------------------------------------------------------------
describe('PortalGuard rejects revoked or no-longer-allowed accounts with a still-valid JWT',()=>{
  let app:INestApplication;
  const jwtService=new JwtService({secret:'portal-guard-test-secret-with-enough-length'});
  // Estado de BD simulado que consulta el guard.
  let dbAccount:any=null;
  const HASH='hash-ficticio';
  const prisma:any={patientPortalAccount:{findFirst:jest.fn(async({where}:any)=>{
    if(!dbAccount) return null;
    const matches=dbAccount.id===where.id&&dbAccount.patientId===where.patientId&&dbAccount.workspaceId===where.workspaceId&&(where.isActive===undefined||dbAccount.isActive===where.isActive);
    return matches?{accessorType:dbAccount.accessorType,passwordHash:dbAccount.passwordHash,patient:dbAccount.patient}:null;
  })}};
  const service:any={
    dashboard:jest.fn().mockResolvedValue({ok:true}), exportData:jest.fn().mockResolvedValue({ok:true}),
    requestDeletion:jest.fn().mockResolvedValue({ok:true}), saveTaskProgress:jest.fn().mockResolvedValue({ok:true}),
    submitTask:jest.fn().mockResolvedValue({ok:true}), changePassword:jest.fn().mockResolvedValue({accessToken:'token-nuevo'}),
  };
  const routes:[string,string,any?][]=[
    ['get','/api/v1/portal/dashboard'],
    ['get','/api/v1/portal/export-data'],
    ['post','/api/v1/portal/request-deletion',{}],
    ['patch','/api/v1/portal/tasks/task-1/progress',{patientFeedback:'Respuesta ficticia'}],
    ['post','/api/v1/portal/tasks/task-1/submit',{}],
    ['patch','/api/v1/portal/password',{currentPassword:'Temporal12345',newPassword:'Definitiva12345'}],
  ];

  beforeAll(async()=>{
    const moduleRef=await Test.createTestingModule({
      controllers:[PortalController],
      providers:[PortalGuard,CsrfGuard,{provide:PortalService,useValue:service},{provide:JwtService,useValue:jwtService},{provide:PrismaService,useValue:prisma}],
    }).compile();
    app=moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));
    // Un solo puerto para toda la suite (con init(), supertest abre uno por petición).
    await app.listen(0,'127.0.0.1');
  });
  afterAll(()=>app.close());
  beforeEach(()=>{ Object.values(service).forEach((fn:any)=>fn.mockClear()); });

  async function call(method:string,path:string,body:any,accessorType:'PATIENT'|'GUARDIAN',fingerprint:string|null=portalPasswordFingerprint('acc-1',HASH)){
    const token=await jwtService.signAsync({kind:'patient_portal',portalAccountId:'acc-1',patientId:'p1',workspaceId:'ws-1',accessorType,...(fingerprint===null?{}:{pwf:fingerprint})},{expiresIn:'30m'});
    let r=(request(app.getHttpServer()) as any)[method](path).set('Cookie',[`portal_access_token=${token}`,'csrf_token=csrf-ficticio']).set('x-csrf-token','csrf-ficticio');
    if(body!==undefined) r=r.send(body);
    return r;
  }
  const account=(over:any={})=>({id:'acc-1',patientId:'p1',workspaceId:'ws-1',accessorType:'PATIENT',isActive:true,passwordHash:HASH,patient:{workspaceId:'ws-1',deletedAt:null,portalAccessMode:'PATIENT_ONLY'},...over});
  const noServiceCalled=()=>Object.values(service).forEach((fn:any)=>expect(fn).not.toHaveBeenCalled());

  it('control: an active account allowed by the access mode passes on every route',async()=>{
    dbAccount=account();
    for(const [method,path,body] of routes){ const res=await call(method,path,body,'PATIENT'); expect({path,status:res.status}).toEqual({path,status:expect.any(Number)}); expect(res.status).toBeLessThan(300); }
  });

  it('revoked account with a valid JWT -> 401 on progress, submit, request-deletion, password, dashboard and export',async()=>{
    dbAccount=account({isActive:false});
    for(const [method,path,body] of routes){ const res=await call(method,path,body,'PATIENT'); expect({path,status:res.status}).toEqual({path,status:401}); }
    noServiceCalled();
  });

  it('inherited active GUARDIAN account on a PATIENT_ONLY patient -> 401',async()=>{
    dbAccount=account({accessorType:'GUARDIAN'});
    for(const [method,path,body] of routes){ const res=await call(method,path,body,'GUARDIAN'); expect({path,status:res.status}).toEqual({path,status:401}); }
    noServiceCalled();
  });

  it.each([['no fingerprint',null],['the fingerprint of another password',portalPasswordFingerprint('acc-1','otro-hash')],['the fingerprint of another account',portalPasswordFingerprint('acc-2',HASH)],['an empty fingerprint','']])('token with %s -> 401 on every route',async(_name,fingerprint)=>{
    dbAccount=account();
    for(const [method,path,body] of routes){ const res=await call(method,path,body,'PATIENT',fingerprint); expect({path,status:res.status}).toEqual({path,status:401}); }
    noServiceCalled();
  });

  it('deleted patient -> 401',async()=>{
    dbAccount=account({patient:{workspaceId:'ws-1',deletedAt:new Date(),portalAccessMode:'SHARED'}});
    const res=await call('get','/api/v1/portal/dashboard',undefined,'PATIENT');
    expect(res.status).toBe(401);
    noServiceCalled();
  });

  it.each(['BLOCKED','ARCHIVED'])('H2: %s patient with an active account and a valid token -> 401 on dashboard and task submit',async(status)=>{
    // deletedAt null a propósito: se prueba la comprobación de estado, no la de borrado.
    dbAccount=account({patient:{workspaceId:'ws-1',deletedAt:null,status,portalAccessMode:'SHARED'}});
    expect((await call('get','/api/v1/portal/dashboard',undefined,'PATIENT')).status).toBe(401);
    expect((await call('post','/api/v1/portal/tasks/task-1/submit',{},'PATIENT')).status).toBe(401);
    noServiceCalled();
  });

  it('token whose accessorType does not match the stored account -> 401',async()=>{
    dbAccount=account({patient:{workspaceId:'ws-1',deletedAt:null,portalAccessMode:'SHARED'}});
    const res=await call('get','/api/v1/portal/dashboard',undefined,'GUARDIAN');
    expect(res.status).toBe(401);
    noServiceCalled();
  });
});

describe('Portal cookies with the web on another subdomain (salida de Vercel)',()=>{
  const prev=process.env.COOKIE_DOMAIN;
  afterEach(()=>{ if(prev===undefined) delete process.env.COOKIE_DOMAIN; else process.env.COOKIE_DOMAIN=prev; });
  function fakeRes(){ const cookies:any[]=[]; const cleared:any[]=[]; return { cookies, cleared, res:{ cookie:(n:string,v:string,o:any)=>cookies.push({n,v,o}), clearCookie:(n:string,o:any)=>cleared.push({n,o}) } as any }; }
  const service:any={ login:jest.fn(async()=>({ accessToken:'token-ficticio', patient:{id:'p1'}, mustChangePassword:false })) };

  it('csrf_token uses COOKIE_DOMAIN so app.<domain> can read it; portal_access_token stays host-only on the API',async()=>{
    process.env.COOKIE_DOMAIN='.example.test';
    const {cookies,res}=fakeRes();
    await new PortalController(service).login({email:'p@example.com',password:'Password1234'} as any,res);
    const csrf=cookies.find(c=>c.n==='csrf_token'); const access=cookies.find(c=>c.n==='portal_access_token');
    expect(csrf.o).toMatchObject({ domain:'.example.test', httpOnly:false, sameSite:'lax', path:'/' });
    expect(access.o.domain).toBeUndefined();
    expect(access.o).toMatchObject({ httpOnly:true, path:'/api/v1/portal' });
  });

  it('portal_csrf_token has the same scope and a different value',async()=>{
    process.env.COOKIE_DOMAIN='.example.test';
    const {cookies,res}=fakeRes();
    await new PortalController(service).login({email:'p@example.com',password:'Password1234'} as any,res);
    const [shared,own]=['csrf_token','portal_csrf_token'].map(name=>cookies.find(c=>c.n===name));
    expect(own.o).toEqual(shared.o);
    expect(own.v).toHaveLength(43);
    expect(own.v).not.toBe(shared.v);
  });

  it('logout clears portal_csrf_token on the same domain it was set, and leaves the shared csrf_token',()=>{
    process.env.COOKIE_DOMAIN='.example.test';
    const {cleared,res}=fakeRes();
    new PortalController(service).logout(res);
    expect(cleared.find(c=>c.n==='portal_csrf_token').o).toMatchObject({ domain:'.example.test', path:'/' });
    expect(cleared.some(c=>c.n==='csrf_token')).toBe(false);
  });

  it('without COOKIE_DOMAIN (local) csrf_token stays host-only',async()=>{
    delete process.env.COOKIE_DOMAIN;
    const {cookies,res}=fakeRes();
    await new PortalController(service).login({email:'p@example.com',password:'Password1234'} as any,res);
    expect(cookies.find(c=>c.n==='csrf_token').o.domain).toBeUndefined();
  });
});
