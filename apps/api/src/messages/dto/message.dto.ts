import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

export class SendMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body!: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  attachmentName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  attachmentKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  mimeType?: string;
}

/** Envío del profesional. El del portal no admite `patientId`: el paciente sale de su sesión. */
export class SendProfessionalMessageDto extends SendMessageDto {
  /** Paciente del hilo que se está viendo. Se puede omitir, pero `null` o vacío se rechazan. */
  @ValidateIf((dto: SendProfessionalMessageDto) => dto.patientId !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  patientId?: string;
}

export class UpdateConversationDto {
  @IsOptional()
  @IsIn(['OPEN', 'CLOSED', 'ARCHIVED'])
  status?: 'OPEN' | 'CLOSED' | 'ARCHIVED';

  @IsOptional()
  @IsBoolean()
  patientCanReply?: boolean;
}
