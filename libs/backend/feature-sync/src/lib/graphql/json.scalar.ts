import { GraphQLScalarType, valueFromASTUntyped } from 'graphql';

/**
 * Escalar `JSON` para el payload de los eventos. El payload ya viene tipado por
 * los contratos de libs/shared/contracts; aquí solo se transporta tal cual.
 */
export const JSONScalar = new GraphQLScalarType({
  name: 'JSON',
  description: 'Valor JSON arbitrario (payload de un evento de sync).',
  serialize: (value) => value,
  parseValue: (value) => value,
  parseLiteral: (ast, variables) => valueFromASTUntyped(ast, variables),
});
