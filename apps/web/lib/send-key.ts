/**
 * Clave de cada envío de un mensaje (cabecera `Idempotency-Key`). Si el navegador repite la petición, o se
 * vuelve a enviar el mismo texto sin haber podido confirmarlo, va la misma clave y la API no lo guarda dos
 * veces. Solo en memoria: se olvida al confirmarse el envío o al cambiar el texto.
 */
export type SendKeys = Map<string, { text: string; key: string }>;

export function sendKeyHeader(keys: SendKeys, conversationId: string, text: string): { 'Idempotency-Key': string } {
  let entry = keys.get(conversationId);
  if (entry?.text !== text) {
    entry = { text, key: [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
    keys.set(conversationId, entry);
  }
  return { 'Idempotency-Key': entry!.key };
}
