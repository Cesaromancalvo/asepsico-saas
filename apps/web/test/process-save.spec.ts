import { describe, expect, it } from '@jest/globals';
import { ApiError } from '../lib/api';
import { processSaveErrorMessage } from '../lib/process-save';

describe('error al guardar un proceso', () => {
  it.each([409, 403])('con %i avisa de copiar el texto antes de recargar', (status) => {
    const text = processSaveErrorMessage(new ApiError('recarga e inténtalo de nuevo', status));
    expect(text).toContain('No se ha guardado');
    expect(text).toContain('copia el texto antes de recargar');
    expect(text).not.toContain('recarga e inténtalo');
  });
  it('otros errores conservan el mensaje de la API y un fallo de red no pide recargar', () => {
    expect(processSaveErrorMessage(new ApiError('Título demasiado largo', 400))).toBe('Título demasiado largo');
    expect(processSaveErrorMessage(new TypeError('Failed to fetch'))).toContain('comprueba tu conexión');
  });
});
