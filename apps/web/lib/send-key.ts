/**
 * Clave de cada envío de un mensaje (cabecera `Idempotency-Key`). Si el navegador repite la petición, o se
 * vuelve a enviar el mismo texto sin haber podido confirmarlo, va la misma clave y la API no lo guarda dos
 * veces. Solo en memoria: se olvida al confirmarse el envío, al cambiar el texto o al verlo ya en el hilo.
 */
type Shown = { id: string; body: string };
export type SendKeys = Map<string, { text: string; key: string; /** Mensajes que ya se veían antes del primer intento. */ before: Set<string> }>;

export function sendKeyHeader(keys: SendKeys, conversationId: string, text: string, shown: Shown[]): { 'Idempotency-Key': string } {
  let entry = keys.get(conversationId);
  if (entry?.text !== text) {
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    entry = { text, key, before: new Set(shown.map((message) => message.id)) };
    keys.set(conversationId, entry);
  }
  return { 'Idempotency-Key': entry!.key };
}

/**
 * Ha llegado el hilo; `own` son los mensajes de quien escribe. Si el envío sin confirmar ya está, su clave se
 * olvida: volver a escribir lo mismo («Sí») es otro mensaje. Uno igual que ya se veía antes no cuenta.
 */
export function forgetLandedKey(keys: SendKeys, conversationId: string, own: Shown[]) {
  const entry = keys.get(conversationId);
  if (entry && own.some((message) => message.body === entry.text && !entry.before.has(message.id))) keys.delete(conversationId);
}
