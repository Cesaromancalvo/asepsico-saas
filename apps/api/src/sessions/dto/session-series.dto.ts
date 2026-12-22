import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsDefined, IsIn, IsInt, IsOptional, Matches, Max, Min, ValidateNested } from 'class-validator';
import { MAX_SERIES_SESSIONS, SERIES_FREQUENCIES, SeriesFrequency } from '../session-series.util';
import { CreateSessionDto } from './create-session.dto';
import { ISO_WITH_ZONE, RescheduleSessionTimesDto, ZONE_MESSAGE } from './reschedule-session.dto';

/** `count` o `until`, exactamente uno (lo comprueba el servicio: 400 INVALID_RECURRENCE). */
export class SessionRecurrenceDto {
  @ApiProperty({ enum: SERIES_FREQUENCIES })
  @IsIn(SERIES_FREQUENCIES, { message: 'La repetición debe ser semanal (WEEKLY) o quincenal (BIWEEKLY)' })
  frequency!: SeriesFrequency;

  @ApiPropertyOptional({ minimum: 2, maximum: MAX_SERIES_SESSIONS })
  @IsOptional() @IsInt({ message: 'El número de citas debe ser un número entero' })
  @Min(2, { message: 'Una serie tiene al menos 2 citas' })
  @Max(MAX_SERIES_SESSIONS, { message: `Una serie puede tener como máximo ${MAX_SERIES_SESSIONS} citas` })
  count?: number;

  @ApiPropertyOptional({ example: '2027-03-30', description: 'Último día incluido, en la fecha local del espacio' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha límite debe tener el formato AAAA-MM-DD' })
  @IsDateString({ strict: true }, { message: 'La fecha límite no es válida' })
  until?: string;
}

/** POST /sessions/series y /sessions/series/preview: como una cita suelta, sin notas (contenido clínico). */
export class CreateSessionSeriesDto extends OmitType(CreateSessionDto, ['notes', 'startsAt', 'endsAt'] as const) {
  @ApiProperty({ example: '2027-01-12T10:00:00+01:00' })
  @IsDateString() @Matches(ISO_WITH_ZONE, { message: ZONE_MESSAGE }) startsAt!: string;

  @ApiProperty({ example: '2027-01-12T10:50:00+01:00' })
  @IsDateString() @Matches(ISO_WITH_ZONE, { message: ZONE_MESSAGE }) endsAt!: string;

  @ApiProperty({ type: SessionRecurrenceDto })
  @IsDefined({ message: 'Indica cada cuánto se repite la cita' }) @ValidateNested() @Type(() => SessionRecurrenceDto)
  recurrence!: SessionRecurrenceDto;
}

/** PATCH /sessions/:id/series/reschedule: hora nueva de esta cita; las siguientes la acompañan. */
export class RescheduleSessionSeriesDto extends RescheduleSessionTimesDto {
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() skipConflicts?: boolean;
}
