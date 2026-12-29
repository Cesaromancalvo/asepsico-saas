import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

export class CreatePaymentDto {
  @IsString() invoiceId!: string;
  @IsInt() @Min(1) amountCents!: number;
  @IsIn(['CASH','CARD','BANK_TRANSFER','BIZUM','DIRECT_DEBIT','OTHER']) method!: string;
  // Día del calendario del espacio, sin hora. Que exista y sus límites los comprueba payment-date.util.ts.
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha del pago debe tener el formato AAAA-MM-DD' }) paidAt?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
  @IsOptional() @IsString() @MaxLength(120) idempotencyKey?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ReversePaymentDto {
  @IsString() @MaxLength(500) reason!: string;
}
