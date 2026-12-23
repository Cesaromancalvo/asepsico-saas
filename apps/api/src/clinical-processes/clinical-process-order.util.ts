import { Prisma } from '@prisma/client';

/**
 * Orden único de los procesos en cualquier respuesta: estado (ACTIVE primero, orden del enum),
 * alta más reciente e id para desempatar. Nunca por updatedAt: el orden no depende de las ediciones.
 */
export const CLINICAL_PROCESS_ORDER: Prisma.ClinicalProcessOrderByWithRelationInput[] = [
  { status: 'asc' }, { createdAt: 'desc' }, { id: 'desc' },
];
