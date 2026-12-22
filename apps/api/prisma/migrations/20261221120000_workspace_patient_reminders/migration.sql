-- M1 · Recordatorios de cita por email: interruptor del espacio (apagado) y nombre del remitente.
-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "patientRemindersEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "patientRemindersSenderName" TEXT;
