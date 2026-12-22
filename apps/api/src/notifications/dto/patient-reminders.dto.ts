import { IsBoolean, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

/** M1 · PATCH /notifications/patient-reminders. Ausente = sin cambios; senderName null o '' = por defecto. */
export class UpdatePatientRemindersDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(60) senderName?: string | null;
}
