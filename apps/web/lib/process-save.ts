import { ApiError } from './api';

const KEEP_TEXT = 'Lo que has escrito sigue aquí: copia el texto antes de recargar la página, porque al recargar se pierde.';

/** Error al guardar el contenido de un proceso. Si ya no se puede guardar, avisa de copiar antes de recargar. */
export function processSaveErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'No se ha podido guardar. Lo que has escrito sigue aquí: comprueba tu conexión y vuelve a intentarlo.';
  if (err.status === 409) return `No se ha guardado: el proceso ha cambiado mientras escribías. ${KEEP_TEXT}`;
  // El proceso se pausó, se dio de alta o cambió de profesional antes de guardar.
  if (err.status === 403) return `No se ha guardado: ahora mismo no puedes modificar este proceso. ${KEEP_TEXT}`;
  return err.message || 'No se ha podido guardar el proceso.';
}
