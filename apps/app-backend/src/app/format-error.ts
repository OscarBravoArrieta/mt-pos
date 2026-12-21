/**
 * Qué ve el cliente de un error de GraphQL (revisión del PR #29, 21 dic 2026).
 *
 * Los errores que el código lanza a propósito llegan como están: `GraphQLError`
 * con su `extensions.code` (p. ej. `LOCAL_DATA_STALE`), las `HttpException` de
 * Nest (que el driver ya convirtió, p. ej. `UNAUTHENTICATED`) y los errores de
 * sintaxis o validación de la consulta.
 *
 * Cualquier otro (Prisma, `pg`, un `TypeError`) se responde como
 * `INTERNAL_SERVER_ERROR` con un mensaje genérico: su mensaje puede traer el
 * host de la base o detalles internos (regla 13), y varias mutaciones son
 * públicas (`pairDevice`, `deviceToken`). El detalle completo ya queda en el
 * log del servidor: lo escribe `ExceptionsHandler` de Nest antes de llegar
 * aquí.
 */
import { HttpException } from '@nestjs/common';
import type { GraphQLFormattedError } from 'graphql';

export const INTERNAL_ERROR_MESSAGE = 'Error interno del servidor';

/**
 * ¿Es un `GraphQLError`? Por nombre y forma, no con `instanceof`: Apollo y
 * Nest pueden cargar copias distintas de `graphql` (ESM y CJS), y entonces
 * `instanceof` falla aunque el error sea uno.
 */
function isGraphqlError(value: unknown): boolean {
  return (
    value instanceof Error &&
    value.name === 'GraphQLError' &&
    typeof (value as { extensions?: unknown }).extensions === 'object'
  );
}

export function formatGraphqlError(
  formatted: GraphQLFormattedError,
  error: unknown,
): GraphQLFormattedError {
  // Lo que lanzó el resolver; sin `originalError` es un error de la consulta
  // misma (sintaxis, validación), que llega como está.
  const original =
    isGraphqlError(error) && (error as { originalError?: unknown }).originalError
      ? (error as { originalError: unknown }).originalError
      : error;
  if (isGraphqlError(original) || original instanceof HttpException) {
    return formatted;
  }
  return {
    message: INTERNAL_ERROR_MESSAGE,
    ...(formatted.locations ? { locations: formatted.locations } : {}),
    ...(formatted.path ? { path: formatted.path } : {}),
    extensions: { code: 'INTERNAL_SERVER_ERROR' },
  };
}
