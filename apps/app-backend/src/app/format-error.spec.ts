import { ForbiddenException } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { INTERNAL_ERROR_MESSAGE, formatGraphqlError } from './format-error';

/** Como lo entrega Apollo: el error del resolver envuelto con su `path`. */
function fromResolver(original: Error): GraphQLError {
  return new GraphQLError(original.message, {
    path: ['pairDevice'],
    originalError: original,
  });
}

describe('formatGraphqlError', () => {
  it('un error interno (p. ej. la base no responde) sale genérico, sin su mensaje', () => {
    const original = new Error(
      "Can't reach database server at `ep-ejemplo-123.us-east-2.aws.neon.tech:5432`",
    );
    const error = fromResolver(original);
    expect(
      formatGraphqlError(
        {
          message: original.message,
          path: ['pairDevice'],
          locations: [{ line: 1, column: 12 }],
          extensions: { code: 'INTERNAL_SERVER_ERROR', detalle: 'x' },
        },
        error,
      ),
    ).toEqual({
      message: INTERNAL_ERROR_MESSAGE,
      path: ['pairDevice'],
      locations: [{ line: 1, column: 12 }],
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });
  });

  it('un GraphQLError lanzado a propósito llega con su mensaje y su código', () => {
    const original = new GraphQLError('No se pudo autenticar la caja', {
      extensions: { code: 'LOCAL_DATA_STALE' },
    });
    const formatted = {
      message: original.message,
      path: ['pairDevice'],
      extensions: { code: 'LOCAL_DATA_STALE' },
    };
    expect(formatGraphqlError(formatted, fromResolver(original))).toBe(
      formatted,
    );
  });

  it('una HttpException de Nest (ya convertida por el driver) llega como está', () => {
    const formatted = {
      message: 'Forbidden resource',
      extensions: { code: 'FORBIDDEN' },
    };
    expect(
      formatGraphqlError(formatted, fromResolver(new ForbiddenException())),
    ).toBe(formatted);
  });

  it('un error de validación de la consulta llega como está', () => {
    const error = new GraphQLError('Cannot query field "x" on type "Query".', {
      extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
    });
    const formatted = error.toJSON();
    expect(formatGraphqlError(formatted, error)).toBe(formatted);
  });
});
