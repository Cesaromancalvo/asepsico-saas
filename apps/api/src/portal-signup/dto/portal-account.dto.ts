import { IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength, registerDecorator, ValidateIf, ValidationArguments } from 'class-validator';

function OnlyForGuardian() {
  return (target: object, propertyName: string) => registerDecorator({
    name: 'onlyForGuardian', target: target.constructor, propertyName,
    validator: {
      validate: (_value: unknown, args: ValidationArguments) => (args.object as { accessorType?: string }).accessorType === 'GUARDIAN',
      defaultMessage: () => 'Los datos del tutor solo se indican en la cuenta de un tutor',
    },
  });
}

/** Preparar una cuenta. Nunca lleva contraseña: la elige el paciente con el código. */
export class PreparePortalAccountDto {
  @IsEmail() @MaxLength(254)
  email!: string;

  @IsOptional() @IsIn(['PATIENT', 'GUARDIAN'])
  accessorType?: 'PATIENT' | 'GUARDIAN';

  // Obligatorio en la cuenta de un tutor; en la del paciente no se admite.
  @ValidateIf((dto: PreparePortalAccountDto) => dto.accessorType === 'GUARDIAN' || dto.guardianName !== undefined)
  @IsString() @Length(1, 160) @Matches(/\S/, { message: 'Indica el nombre del tutor' }) @OnlyForGuardian()
  guardianName?: string;

  @IsOptional() @IsString() @MaxLength(80) @OnlyForGuardian()
  guardianRelationship?: string;
}

export class ChangePortalAccountEmailDto {
  @IsEmail() @MaxLength(254)
  email!: string;
}

/** Correo que el profesional acaba de comprobar con el paciente. */
export class PortalActivationCodeDto {
  @IsEmail() @MaxLength(254)
  email!: string;
}

export class PortalActivationInfoDto {
  @IsString() @Length(43, 43) @Matches(/^[A-Za-z0-9_-]+$/)
  token!: string;
}
