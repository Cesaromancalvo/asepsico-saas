/**
 * Clave de cada envío de un mensaje (cabecera `Idempotency-Key`). Si el navegador repite la petición, o se
 * vuelve a enviar el mismo texto sin haber podido confirmarlo, va la misma clave y la API no lo guarda dos
 * veces. Solo en memoria: se olvida al confirmarse el envío, al cambiar el texto o, si se sabe de
 * quién es, al verlo ya en el hilo.
 */
type Shown = { id: string; body: string };
export type SendKeys = Map<string, { text: string; key: string; /** Mensajes que ya se veían antes del primer intento. */ before: Set<string>; /** Lo escrito en la caja, si algún intento quedó sin confirmar. */ typed?: string; /** Hay un intento en curso: hasta que termine, la clave no se olvida. */ sending?: boolean }>;

/** Repetir el mismo texto lleva la misma clave: por eso se puede decir que no se duplica. */
export const REPEAT_IS_SAFE = 'Vuelve a enviarlo sin cambiar el texto: si ya llegó, no se duplicará.';
export const LANDED = 'Tu mensaje sí se envió.';
/** Lo que hay en la caja ya no es lo que se envió: no se toca. */
export const LANDED_EARLIER = 'Tu mensaje anterior sí se envió. Lo que hay ahora en la caja está sin enviar.';
/** En el portal, el paciente y su tutor salen igual en el hilo: no se sabe quién escribió el que se ve. */
export const SAME_TEXT_SEEN = 'En la conversación ya aparece un mensaje igual. Si es el tuyo, no hace falta repetirlo.';
export const SAME_TEXT_SEEN_EARLIER = 'En la conversación ya aparece un mensaje igual al que intentaste enviar. Lo que hay ahora en la caja está sin enviar.';
export const ALREADY_SENT = 'Este mensaje ya estaba enviado y no se ha repetido. Si quieres enviarlo otra vez, pulsa «Enviar mensaje» de nuevo.';
export const MAYBE_STALE = 'La conversación puede no estar actualizada.';

export function sendKeyHeader(keys: SendKeys, conversationId: string, text: string, shown: Shown[]): { 'Idempotency-Key': string } {
  let entry = keys.get(conversationId);
  if (entry?.text !== text) {
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    entry = { text, key, before: new Set(shown.map((message) => message.id)) };
    keys.set(conversationId, entry);
  }
  entry!.sending = true;
  return { 'Idempotency-Key': entry!.key };
}

/** El intento ha terminado sin confirmarse. `typed` es lo que había en la caja, tal cual, si no se sabe si llegó. */
export function endAttempt(keys: SendKeys, conversationId: string, typed?: string) {
  const entry = keys.get(conversationId);
  if (!entry) return;
  entry.sending = false;
  if (typed !== undefined) entry.typed = typed;
}

/**
 * Si entre `messages` ha aparecido uno igual al envío pendiente, lo que había en la caja al enviarlo. No olvida la
 * clave. Uno igual que ya se veía antes no cuenta, ni nada mientras haya un intento en curso.
 */
export function sameTextSeen(keys: SendKeys, conversationId: string, messages: Shown[]): string | undefined {
  const entry = keys.get(conversationId);
  if (!entry || entry.sending) return undefined;
  return messages.some((message) => message.body === entry.text && !entry.before.has(message.id)) ? entry.typed : undefined;
}

/**
 * Ha llegado el hilo; `own` son, con seguridad, los mensajes de quien escribe. Si el envío pendiente ya está, su
 * clave se olvida: volver a escribir lo mismo («Sí») es otro mensaje. Devuelve lo mismo que `sameTextSeen`.
 */
export function forgetLandedKey(keys: SendKeys, conversationId: string, own: Shown[]): string | undefined {
  const entry = keys.get(conversationId);
  if (!entry || entry.sending || !own.some((message) => message.body === entry.text && !entry.before.has(message.id))) return undefined;
  keys.delete(conversationId);
  return entry.typed;
}
