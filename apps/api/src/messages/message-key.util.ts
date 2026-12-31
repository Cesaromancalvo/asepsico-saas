import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';

/**
 * Clave por envío (cabecera `Idempotency-Key`, opcional): repetir un envío con la misma clave devuelve el
 * mensaje ya guardado. Va en cabecera y no en el cuerpo para que web y API se puedan publicar en
 * cualquier orden: una API anterior la ignora, y un campo desconocido lo rechazaría.
 */
export const MESSAGE_KEY_HEADER = 'idempotency-key';
/** 409: la clave ya se usó en esta conversación, por el mismo autor, para otro mensaje. */
export const MESSAGE_KEY_REUSED = 'MESSAGE_KEY_REUSED';

export function parseMessageKey(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,120}$/.test(value)) throw new BadRequestException('La clave de envío no es válida');
  return value;
}

/**
 * Id del mensaje, calculado con la clave y con su espacio, conversación y autor. La clave primaria impide
 * así guardar dos veces el mismo envío, también con dos peticiones a la vez, y la misma clave en otro
 * espacio, conversación o autor es otro mensaje. Misma forma que un cuid: «c» y 24 caracteres (124 bits).
 */
export function messageIdFor(scope: { workspaceId: string; conversationId: string; author: string }, key: string): string {
  const digest = createHash('sha256').update(JSON.stringify(['message', scope.workspaceId, scope.conversationId, scope.author, key])).digest('hex');
  return `c${BigInt(`0x${digest}`).toString(36).padStart(24, '0').slice(-24)}`;
}

export const messageKeyReused = () => new ConflictException({
  statusCode: 409, code: MESSAGE_KEY_REUSED,
  message: 'El mensaje no se ha enviado: ya se envió otro distinto con la misma clave. Vuelve a enviarlo.',
});
