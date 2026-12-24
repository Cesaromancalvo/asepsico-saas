import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { PatientAccessService } from './patient-access.service';
import { assertScopedWrite, patientChildScope } from './patient-write.util';
import { UpdateClinicalHistoryDto } from './dto/update-clinical-history.dto';
import { CreateTherapyGoalDto } from './dto/create-therapy-goal.dto';
import { UpdateTherapyGoalDto } from './dto/update-therapy-goal.dto';
import { decryptField, encryptField } from '../common/crypto/field-encryption';
import {
  CLINICAL_HISTORY_ENCRYPTED_FIELDS,
  decryptClinicalHistory,
  decryptTherapyGoal,
  encryptModelData,
} from '../common/crypto/clinical-crypto';
import { sentFields } from '../common/sent-fields.util';

// Los 10 campos narrativos de ClinicalHistory y TherapyGoal.title/description se cifran en
// reposo (lista única en common/crypto/clinical-crypto.ts). Todo lo que sale de este servicio
// pasa por decryptClinicalHistory / decryptTherapyGoal.
export { CLINICAL_HISTORY_ENCRYPTED_FIELDS };

/** 409 al guardar la historia: ha cambiado desde que se cargó. No dice qué ni quién:
 * puede ser la misma persona, tras un guardado que no llegó a confirmarse. Se vuelve a leer. */
export const CLINICAL_HISTORY_CHANGED = 'CLINICAL_HISTORY_CHANGED';
const historyChanged = () => new ConflictException({
  statusCode: 409, code: CLINICAL_HISTORY_CHANGED,
  message: 'La historia ha cambiado desde que la abriste. Vuelve a cargarla y revisa los cambios antes de guardar.',
});

@Injectable()
export class PatientCareService {
  constructor(private readonly prisma: PrismaService, private readonly access: PatientAccessService) {}

  /**
   * Motivo de consulta registrado en la ficha del paciente (Patient.consultationReason). Es
   * contenido clínico: ya no viaja en GET /patients ni GET /patients/:id, y solo se sirve aquí,
   * con el mismo control que la historia clínica (ASSISTANT → 403; THERAPIST solo con proceso
   * propio; siempre acotado al workspace).
   */
  async getConsultationReason(workspaceId: string, actor: AuthUser, patientId: string) {
    const { patient } = await this.access.assertCanReadWholeRecord(workspaceId, actor, patientId, 'patient-consultation-reason');
    return { patientId: patient.id, consultationReason: decryptField(patient.consultationReason) ?? null };
  }

  async getClinicalHistory(workspaceId: string, actor: AuthUser, patientId: string) {
    await this.access.assertCanReadWholeRecord(workspaceId, actor, patientId, 'clinical-history');
    // Defensa en profundidad: además del control de acceso, la lectura se acota al workspace.
    const history = await this.prisma.clinicalHistory.findFirst({ where: patientChildScope(workspaceId, patientId) });
    if (history) return decryptClinicalHistory(history);
    return { patientId, reasonForConsultation: null, currentProblem: null, personalHistory: null, familyHistory: null, medicalHistory: null, currentMedication: null, primaryDiagnosis: null, riskFactors: null, protectiveFactors: null, clinicalObservations: null, createdAt: null, updatedAt: null };
  }

  async updateClinicalHistory(workspaceId: string, actor: AuthUser, patientId: string, dto: UpdateClinicalHistoryDto) {
    const patient = await this.access.assertPatientClinicalAccess(workspaceId, actor, patientId);
    if (patient.status === 'ARCHIVED') throw new BadRequestException('El paciente está archivado');
    // La versión esperada no es un dato: ni se guarda ni figura entre los campos auditados.
    const { expectedUpdatedAt, ...fields } = dto;
    const clean = encryptModelData('clinicalHistory', Object.fromEntries(Object.entries(fields).map(([k,v]) => [k, typeof v === 'string' ? v.trim() || null : v])));
    // ClinicalHistory no tiene workspaceId propio: el alcance va por la relación patient. No se
    // usa upsert porque solo admite el único { patientId } y la escritura quedaría sin workspace.
    const scope = patientChildScope(workspaceId, patientId);
    return this.prisma.$transaction(async tx => {
      // La versión se comprueba en la propia escritura: de dos guardados a la vez con la misma, solo entra uno.
      const { count } = expectedUpdatedAt === null
        ? { count: 0 }
        : await tx.clinicalHistory.updateMany({ where: { ...scope, ...(expectedUpdatedAt ? { updatedAt: new Date(expectedUpdatedAt) } : {}) }, data: clean });
      if (count === 0) {
        if (expectedUpdatedAt) throw historyChanged();
        // Aún no hay historia: se crea solo si el paciente sigue perteneciendo a este workspace.
        const owned = await tx.patient.findFirst({ where: { id: patientId, workspaceId }, select: { id: true } });
        if (!owned) throw new NotFoundException('Paciente no encontrado');
        // Si otra petición la ha creado mientras tanto, no se pisa: el único por paciente la descarta y se avisa.
        const created = await tx.clinicalHistory.createMany({ data: [{ patientId, ...clean }], skipDuplicates: true });
        if (created.count === 0) throw historyChanged();
      }
      const saved = await tx.clinicalHistory.findFirst({ where: scope });
      if (!saved) throw new NotFoundException('Paciente no encontrado');
      // Solo nombres de campo en la auditoría, nunca contenido.
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'CLINICAL_HISTORY_UPDATED', entityType: 'ClinicalHistory', entityId: saved.id, metadata: { patientId, updatedFields: sentFields(fields) } } });
      return decryptClinicalHistory(saved);
    });
  }

  async getTherapyGoals(workspaceId: string, actor: AuthUser, patientId: string) {
    await this.access.assertCanReadWholeRecord(workspaceId, actor, patientId, 'therapy-goals');
    const goals = await this.prisma.therapyGoal.findMany({ where: patientChildScope(workspaceId, patientId), orderBy: [{ status: 'asc' }, { priority: 'asc' }, { createdAt: 'desc' }] });
    return goals.map(decryptTherapyGoal);
  }

  async createTherapyGoal(workspaceId: string, actor: AuthUser, patientId: string, dto: CreateTherapyGoalDto) {
    const patient = await this.access.assertPatientClinicalAccess(workspaceId, actor, patientId);
    if (patient.status === 'ARCHIVED') throw new BadRequestException('El paciente está archivado');
    return this.prisma.$transaction(async tx => {
      const goal = await tx.therapyGoal.create({ data: { patientId, title: encryptField(dto.title.trim())!, description: encryptField(dto.description?.trim() || null), targetDate: dto.targetDate ? new Date(dto.targetDate) : null, priority: dto.priority ?? 2 } });
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'THERAPY_GOAL_CREATED', entityType: 'TherapyGoal', entityId: goal.id, metadata: { patientId } } });
      return decryptTherapyGoal(goal);
    });
  }

  async updateTherapyGoal(workspaceId: string, actor: AuthUser, patientId: string, goalId: string, dto: UpdateTherapyGoalDto) {
    const patient = await this.access.assertPatientClinicalAccess(workspaceId, actor, patientId);
    if (patient.status === 'ARCHIVED') throw new BadRequestException('El paciente está archivado');
    const scope = { id: goalId, ...patientChildScope(workspaceId, patientId) };
    const existing = await this.prisma.therapyGoal.findFirst({ where: scope });
    if (!existing) throw new NotFoundException('Objetivo terapéutico no encontrado');
    const data: any = {};
    if (dto.title !== undefined) data.title = encryptField(dto.title.trim());
    if (dto.description !== undefined) data.description = encryptField(dto.description.trim() || null);
    if (dto.targetDate !== undefined) data.targetDate = dto.targetDate ? new Date(dto.targetDate) : null;
    if (dto.priority !== undefined) data.priority = dto.priority;
    if (dto.status !== undefined) { data.status = dto.status; data.achievedAt = dto.status === 'ACHIEVED' ? new Date() : null; }
    return this.prisma.$transaction(async tx => {
      const { count } = await tx.therapyGoal.updateMany({ where: scope, data });
      await assertScopedWrite(count, 'Objetivo terapéutico no encontrado');
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'THERAPY_GOAL_UPDATED', entityType: 'TherapyGoal', entityId: goalId, metadata: { patientId, updatedFields: sentFields(dto) } } });
      const goal = await tx.therapyGoal.findFirst({ where: scope });
      return goal && decryptTherapyGoal(goal);
    });
  }

  async deleteTherapyGoal(workspaceId: string, actor: AuthUser, patientId: string, goalId: string) {
    const patient = await this.access.assertPatientClinicalAccess(workspaceId, actor, patientId);
    if (patient.status === 'ARCHIVED') throw new BadRequestException('El paciente está archivado');
    const scope = { id: goalId, ...patientChildScope(workspaceId, patientId) };
    const existing = await this.prisma.therapyGoal.findFirst({ where: scope });
    if (!existing) throw new NotFoundException('Objetivo terapéutico no encontrado');
    await this.prisma.$transaction(async tx => {
      const { count } = await tx.therapyGoal.deleteMany({ where: scope });
      await assertScopedWrite(count, 'Objetivo terapéutico no encontrado');
      await tx.auditLog.create({ data: { workspaceId, actorId: actor.sub, action: 'THERAPY_GOAL_DELETED', entityType: 'TherapyGoal', entityId: goalId, metadata: { patientId } } });
    });
    return { success: true };
  }
}
