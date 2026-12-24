import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class UpdateClinicalHistoryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) reasonForConsultation?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) currentProblem?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) personalHistory?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) familyHistory?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) medicalHistory?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) currentMedication?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) primaryDiagnosis?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) riskFactors?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10000) protectiveFactors?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(15000) clinicalObservations?: string;
  /**
   * Control de versión, no un dato de la historia: el `updatedAt` que devolvió la lectura, o `null` si
   * aún no había historia. Si ya no es esa versión, 409 CLINICAL_HISTORY_CHANGED. Ausente: no se comprueba.
   */
  @ApiPropertyOptional({ nullable: true, example: '2026-12-24T09:30:00.000Z' })
  @IsOptional() @IsDateString({ strict: true }) @Matches(/(Z|[+-]\d{2}:\d{2})$/, { message: 'expectedUpdatedAt debe incluir la zona horaria (Z o ±hh:mm)' })
  expectedUpdatedAt?: string | null;
}
