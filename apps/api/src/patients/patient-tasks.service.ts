import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { encryptField } from '../common/crypto/field-encryption';
import { ASSESSMENT_RESULT_SELECT, decryptAssessment, decryptTask, decryptTaskTemplate, decryptTherapyGoal } from '../common/crypto/clinical-crypto';
import { PatientAccessService } from './patient-access.service';
import { readsWholeRecord } from '../clinical-access/clinical-access.service';
import { assertScopedWrite, patientChildScope } from './patient-write.util';
import { CreateTherapeuticTaskDto } from './dto/create-therapeutic-task.dto';
import { UpdateTherapeuticTaskDto, TherapeuticTaskStatusValue } from './dto/update-therapeutic-task.dto';
import { CreateTaskTemplateDto, UpdateTaskTemplateDto } from './dto/task-template.dto';
import { sentFields } from '../common/sent-fields.util';

// Cifrados en reposo (lista única en common/crypto/clinical-crypto.ts):
//  - TherapeuticTask.instructions, clinicianNotes, reviewComment y patientFeedback (este
//    último lo escribe cifrado el portal del paciente, en portal.service.ts).
//  - TherapeuticTaskTemplate.instructions.
//  - TherapyGoal.title y description (llegan aquí vía include y en el timeline).
//  - TherapeuticTask.title también (puede revelar el contenido terapéutico); se descifra en
//    el dashboard, el portal, el timeline y la exportación. Las notificaciones no lo copian.

@Injectable()
export class PatientTasksService {
  constructor(private readonly prisma: PrismaService, private readonly access: PatientAccessService) {}

  private assertTaskTransition(from: TherapeuticTaskStatusValue, to: TherapeuticTaskStatusValue) {
    const allowed: Record<TherapeuticTaskStatusValue, TherapeuticTaskStatusValue[]> = {
      DRAFT:['PENDING','CANCELLED'], PENDING:['IN_PROGRESS','CANCELLED'], IN_PROGRESS:['SUBMITTED','CANCELLED'],
      SUBMITTED:['CHANGES_REQUESTED','COMPLETED','CANCELLED'], CHANGES_REQUESTED:['IN_PROGRESS','SUBMITTED','CANCELLED'],
      COMPLETED:['IN_PROGRESS'], CANCELLED:[]
    };
    if (from === to) return;
    if (!allowed[from]?.includes(to)) throw new BadRequestException(`Transición de tarea no permitida: ${from} → ${to}`);
  }

  /**
   * Un objetivo o una sesión enlazados a una tarea deben pertenecer al MISMO paciente y
   * workspace (y, para THERAPIST, la sesión debe ser suya): si no, se podría leer su título o
   * metadatos a través del include de getTherapeuticTasks. Un id ajeno o inexistente da 400
   * (mismo mensaje), nunca un 500 por la FK.
   */
  private async assertTaskLinks(workspaceId: string, actor: AuthUser, patientId: string, therapyGoalId: string | null, sessionId: string | null) {
    if (therapyGoalId) {
      const goal = await this.prisma.therapyGoal.findFirst({ where: { id: therapyGoalId, ...patientChildScope(workspaceId, patientId) }, select: { id: true } });
      if (!goal) throw new BadRequestException('El objetivo seleccionado no pertenece al paciente');
    }
    if (sessionId) {
      // Solo sesiones propias: quien enlaza trata al paciente y enlaza su propio trabajo.
      const session = await this.prisma.session.findFirst({ where: { id: sessionId, workspaceId, patientId, therapistId: actor.sub }, select: { id: true } });
      if (!session) throw new BadRequestException('La sesión seleccionada no pertenece al paciente');
    }
  }

  async getTaskTemplates(workspaceId: string, actor: AuthUser) {
    // Biblioteca de tareas: solo profesionales clínicos (no depende de un paciente).
    await this.access.assertClinician(workspaceId, actor, 'task-templates');
    const templates = await this.prisma.therapeuticTaskTemplate.findMany({ where:{workspaceId,isActive:true}, orderBy:{title:'asc'} });
    return templates.map(decryptTaskTemplate);
  }

  async createTaskTemplate(workspaceId: string, actor: AuthUser, dto: CreateTaskTemplateDto) {
    // Biblioteca de tareas: solo profesionales clínicos (no depende de un paciente).
    await this.access.assertClinician(workspaceId, actor, 'task-templates');
    return this.prisma.$transaction(async (tx) => {
      const template = await tx.therapeuticTaskTemplate.create({ data: { workspaceId, createdById: actor.sub, title: dto.title.trim(), instructions: encryptField(dto.instructions?.trim() || null), category: dto.category?.trim() || null } });
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'TASK_TEMPLATE_CREATED', entityType: 'TherapeuticTaskTemplate', entityId: template.id, metadata: {} } });
      return decryptTaskTemplate(template);
    });
  }

  async updateTaskTemplate(workspaceId: string, actor: AuthUser, templateId: string, dto: UpdateTaskTemplateDto) {
    // Biblioteca de tareas: solo profesionales clínicos (no depende de un paciente).
    await this.access.assertClinician(workspaceId, actor, 'task-templates');
    const current=await (this.prisma as any).therapeuticTaskTemplate.findFirst({where:{id:templateId,workspaceId}});
    if(!current) throw new NotFoundException('Plantilla no encontrada');
    const data:any={...dto}; if(dto.title!==undefined)data.title=dto.title.trim(); if(dto.instructions!==undefined)data.instructions=encryptField(dto.instructions.trim()||null); if(dto.category!==undefined)data.category=dto.category.trim()||null;
    const scope = { id: templateId, workspaceId };
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.therapeuticTaskTemplate.updateMany({ where: scope, data });
      await assertScopedWrite(count, 'Plantilla no encontrada');
      // Solo nombres de campo: ni el título ni las instrucciones de la plantilla van al log.
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'TASK_TEMPLATE_UPDATED', entityType: 'TherapeuticTaskTemplate', entityId: templateId, metadata: { updatedFields: sentFields(dto) } } });
      const template = await tx.therapeuticTaskTemplate.findFirst({ where: scope });
      return template && decryptTaskTemplate(template);
    });
  }

  async getTherapeuticTasks(workspaceId: string, actor: AuthUser, patientId: string) {
    const { scope } = await this.access.assertCanRead(workspaceId, actor, patientId, 'therapeutic-tasks');
    if (readsWholeRecord(scope)) {
      const tasks = await this.prisma.therapeuticTask.findMany({ where: patientChildScope(workspaceId, patientId), orderBy:[{updatedAt:'desc'}], include:{therapyGoal:{select:{id:true,title:true,status:true}},session:{select:{id:true,startsAt:true,status:true,type:true}}} });
      // Acceso excepcional: sin las notas del profesional (clinicianNotes) (CA2.2).
      if (scope.level === 'EXCEPTIONAL') return tasks.map((task) => ({ ...decryptTask(task), clinicianNotes: null }));
      return tasks.map(decryptTask);
    }
    // Autor de un proceso cerrado: solo tareas enlazadas a SUS sesiones y sin el objetivo
    // terapéutico (no atribuible a un autor).
    const tasks = await this.prisma.therapeuticTask.findMany({ where: { ...patientChildScope(workspaceId, patientId), session: { workspaceId, therapistId: actor.sub } }, orderBy:[{updatedAt:'desc'}], include:{session:{select:{id:true,startsAt:true,status:true,type:true}}} });
    return tasks.map((task) => ({ ...decryptTask(task as any), therapyGoal: null }));
  }

  async createTherapeuticTask(workspaceId: string, actor: AuthUser, patientId: string, dto: CreateTherapeuticTaskDto) {
    const patient=await this.access.assertPatientClinicalAccess(workspaceId,actor,patientId);
    if(patient.status==='ARCHIVED') throw new BadRequestException('El paciente está archivado');
    await this.assertTaskLinks(workspaceId, actor, patientId, dto.therapyGoalId || null, dto.sessionId || null);
    const status:any=dto.saveAsDraft?'DRAFT':'PENDING';
    return this.prisma.$transaction(async tx=>{
      const task=await tx.therapeuticTask.create({data:{patientId,title:encryptField(dto.title.trim())!,instructions:encryptField(dto.instructions?.trim()||null),dueDate:dto.dueDate?new Date(dto.dueDate):null,therapyGoalId:dto.therapyGoalId||null,sessionId:dto.sessionId||null,status,assignedAt:dto.saveAsDraft?null:new Date()}});
      await tx.auditLog.create({data:{workspaceId,actorId:actor.sub,action:dto.saveAsDraft?'THERAPEUTIC_TASK_DRAFTED':'THERAPEUTIC_TASK_ASSIGNED',entityType:'TherapeuticTask',entityId:task.id,metadata:{patientId}}}); return decryptTask(task);
    });
  }

  async updateTherapeuticTask(workspaceId:string, actor:AuthUser, patientId:string, taskId:string, dto:UpdateTherapeuticTaskDto){
    const patient=await this.access.assertPatientClinicalAccess(workspaceId,actor,patientId); if(patient.status==='ARCHIVED')throw new BadRequestException('El paciente está archivado');
    const scope = { id: taskId, ...patientChildScope(workspaceId, patientId) };
    const existing:any=await this.prisma.therapeuticTask.findFirst({where:scope}); if(!existing)throw new NotFoundException('Tarea terapéutica no encontrada');
    if(dto.status)this.assertTaskTransition(existing.status,dto.status);
    const ENCRYPTED_FIELDS = new Set(['title', 'instructions', 'clinicianNotes', 'reviewComment']);
    const data:any={}; for(const k of ['title','instructions','clinicianNotes','reviewComment','therapyGoalId','sessionId']) if((dto as any)[k]!==undefined){
      const trimmed = typeof (dto as any)[k]==='string'?((dto as any)[k].trim()||null):(dto as any)[k];
      data[k] = ENCRYPTED_FIELDS.has(k) ? encryptField(trimmed) : trimmed;
    }
    await this.assertTaskLinks(workspaceId, actor, patientId, data.therapyGoalId ?? null, data.sessionId ?? null);
    if(dto.dueDate!==undefined)data.dueDate=dto.dueDate?new Date(dto.dueDate):null;
    if(dto.status){data.status=dto.status; const now=new Date(); if(dto.status==='PENDING')data.assignedAt=now; if(dto.status==='IN_PROGRESS')data.startedAt=now; if(dto.status==='CHANGES_REQUESTED'||dto.status==='COMPLETED')data.reviewedAt=now; if(dto.status==='COMPLETED')data.completedAt=now;}
    return this.prisma.$transaction(async tx=>{
      // La transición se validó sobre existing.status: se exige que siga siendo ese estado al escribir.
      const { count } = await tx.therapeuticTask.updateMany({ where: { ...scope, status: existing.status }, data });
      await assertScopedWrite(count, 'Tarea terapéutica no encontrada', () => tx.therapeuticTask.findFirst({ where: scope, select: { id: true } }));
      await tx.auditLog.create({data:{workspaceId,actorId:actor.sub,action:'THERAPEUTIC_TASK_UPDATED',entityType:'TherapeuticTask',entityId:taskId,metadata:{patientId,from:existing.status,to:dto.status||existing.status,updatedFields:sentFields(dto)}}});
      const task = await tx.therapeuticTask.findFirst({ where: scope });
      return decryptTask(task!);
    });
  }

  async deleteTherapeuticTask(workspaceId:string,actor:AuthUser,patientId:string,taskId:string){
    await this.access.assertPatientClinicalAccess(workspaceId,actor,patientId);
    const scope = { id: taskId, ...patientChildScope(workspaceId, patientId) };
    const existing:any=await this.prisma.therapeuticTask.findFirst({where:scope}); if(!existing)throw new NotFoundException('Tarea terapéutica no encontrada');
    if(existing.status!=='DRAFT') throw new BadRequestException('Solo se pueden eliminar borradores. Cancela la tarea para conservar el historial.');
    await this.prisma.$transaction(async tx=>{
      const { count } = await tx.therapeuticTask.deleteMany({ where: { ...scope, status: 'DRAFT' } });
      await assertScopedWrite(count, 'Tarea terapéutica no encontrada', () => tx.therapeuticTask.findFirst({ where: scope, select: { id: true } }));
      await tx.auditLog.create({data:{workspaceId,actorId:actor.sub,action:'THERAPEUTIC_TASK_DRAFT_DELETED',entityType:'TherapeuticTask',entityId:taskId,metadata:{patientId}}});
    });
    return {success:true};
  }

  async getTimeline(workspaceId: string, actor: AuthUser, patientId: string) {
    // Resumen de TODO el contenido del paciente: solo quien le trata (proceso ACTIVO).
    await this.access.assertCanReadWholeRecord(workspaceId, actor, patientId, 'patient-timeline');
    // Los modelos hijos sin workspaceId propio se acotan por la relación patient (defensa en
    // profundidad: nunca solo por patientId).
    const childScope = patientChildScope(workspaceId, patientId);
    const [patient, history, goals, tasks, processes, sessions, assessments, documents, consents, reports, resourceShares] = await Promise.all([
      this.prisma.patient.findFirst({ where: { id: patientId, workspaceId } }),
      this.prisma.clinicalHistory.findFirst({ where: childScope }),
      this.prisma.therapyGoal.findMany({ where: childScope }),
      this.prisma.therapeuticTask.findMany({ where: childScope }),
      // Quien trata al paciente ve también los procesos y sesiones anteriores (solo metadatos aquí).
      this.prisma.clinicalProcess.findMany({ where: { workspaceId, patientId }, select: { id:true,title:true,status:true,startedAt:true } }),
      this.prisma.session.findMany({ where: { workspaceId, patientId }, select: { id:true,startsAt:true,status:true,type:true } }),
      this.prisma.clinicalAssessment.findMany({ where: childScope, select: { id:true,scaleName:true,administeredAt:true,...ASSESSMENT_RESULT_SELECT } }),
      this.prisma.patientDocument.findMany({ where: { patientId, workspaceId }, select: { id:true,title:true,type:true,createdAt:true } }),
      this.prisma.consentRecord.findMany({ where: { patientId, workspaceId }, select: { id:true,title:true,status:true,updatedAt:true } }),
      this.prisma.clinicalReport.findMany({ where: { patientId, workspaceId }, select: { id:true,title:true,status:true,updatedAt:true } }),
      (this.prisma as any).resourceShare.findMany({ where: { patientId, workspaceId, revokedAt: null, resource: { archivedAt: null } }, select: { id:true, sharedAt:true, resource:{ select:{ title:true,category:true } } } }),
    ]);
    const events: any[] = [{ id:`patient-${patient!.id}`, type:'PATIENT_CREATED', date:patient!.createdAt, title:'Paciente registrado', description:'Se creó la ficha del paciente.' }];
    for (const process of processes) events.push({ id:`process-${process.id}`, type:'PROCESS', date:process.startedAt, title:`Proceso: ${process.title}`, description:'Evento del proceso terapéutico.', status:process.status });
    for (const session of sessions) events.push({ id:`session-${session.id}`, type:'SESSION', date:session.startsAt, title:session.status === 'COMPLETED' ? 'Sesión completada' : session.status === 'CANCELLED' ? 'Sesión cancelada' : 'Sesión programada', description:session.type.replaceAll('_',' '), status:session.status, href:`/agenda/${session.id}` });
    if (history?.updatedAt) events.push({ id:`history-${history.id}`, type:'HISTORY', date:history.updatedAt, title:'Historia clínica actualizada', description:'Se guardaron cambios en la historia clínica.' });
    // goal.title/description se cifran al escribir en patient-care.service.ts: se descifran
    // aquí antes de usarlos como texto del timeline.
    for (const rawGoal of goals) { const goal = decryptTherapyGoal(rawGoal); events.push({ id:`goal-${goal.id}`, type:'GOAL', date:goal.achievedAt || goal.updatedAt, title:goal.status === 'ACHIEVED' ? `Objetivo alcanzado: ${goal.title}` : `Objetivo terapéutico: ${goal.title}`, description:goal.description || 'Objetivo añadido al plan terapéutico.', status:goal.status }); }
    // task.instructions / task.reviewComment también están cifrados — mismo motivo.
    for (const task of tasks) {
      const decryptedTask = decryptTask(task as any);
      const t = decryptedTask.title;
      const taskTitle=task.status==='SUBMITTED'?`Tarea entregada: ${t}`:task.status==='CHANGES_REQUESTED'?`Cambios solicitados: ${t}`:task.status==='COMPLETED'?`Tarea completada: ${t}`:`Tarea terapéutica: ${t}`;
      events.push({ id:`task-${task.id}`, type:'TASK', date:(task as any).submittedAt || task.completedAt || task.updatedAt, title:taskTitle, description:decryptedTask.reviewComment || decryptedTask.instructions || 'Tarea añadida al seguimiento entre sesiones.', status:task.status, href:`/patients/${patientId}/tasks` });
    }
    for (const assessment of assessments.map(decryptAssessment)) events.push({ id:`assessment-${assessment.id}`, type:'ASSESSMENT', date:assessment.administeredAt, title:`${assessment.scaleName}: ${assessment.totalScore} puntos`, description:assessment.severity, href:`/patients/${patientId}/assessments` });
    for (const document of documents) events.push({ id:`document-${document.id}`, type:'DOCUMENT', date:document.createdAt, title:`Documento: ${document.title}`, description:document.type.replaceAll('_',' '), href:`/patients/${patientId}/documents` });
    for (const consent of consents) events.push({ id:`consent-${consent.id}`, type:'CONSENT', date:consent.updatedAt, title:`Consentimiento: ${consent.title}`, description:consent.status, href:`/patients/${patientId}/documents` });
    for (const report of reports) events.push({ id:`report-${report.id}`, type:'REPORT', date:report.updatedAt, title:`Informe: ${report.title}`, description:report.status, href:`/patients/${patientId}/documents` });
    for (const share of resourceShares) events.push({ id:`resource-${share.id}`, type:'RESOURCE', date:share.sharedAt, title:`Recurso compartido: ${share.resource.title}`, description:share.resource.category.replaceAll('_',' '), href:`/patients/${patientId}/resources` });
    return events.sort((a,b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }
}
