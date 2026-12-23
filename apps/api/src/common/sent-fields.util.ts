/**
 * Campos que llegaron de verdad en la petición, para la auditoría. `Object.keys(dto)` no sirve: las
 * instancias que crea el ValidationPipe tienen todos los campos declarados, con `undefined` los no
 * enviados. `null` sí cuenta: es la forma de vaciar un campo.
 */
export const sentFields = (dto: object): string[] =>
  Object.entries(dto).filter(([, value]) => value !== undefined).map(([key]) => key);
