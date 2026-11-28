# shared-tax

Motor de impuestos del POS. Calcula IVA, INC, impuestos por unidad (bolsas, IBUA) y porcentuales con vigencia, igual en la caja y en el backend.

- Reglas, casos y preguntas abiertas: [`docs/specs/motor-impuestos.md`](../../../docs/specs/motor-impuestos.md).
- Tags: `scope:shared`, `type:domain`, `platform:agnostic`. Es TypeScript puro y solo depende de `decimal.js`.

## Uso

```ts
import { calculateDocument, resolveRate } from '@mt-pos/shared-tax';

const iva = resolveRate(ivaSeries, saleDate); // tarifa vigente en la fecha de la venta
const doc = calculateDocument([
  {
    quantity: '1',
    unitPrice: '2380',
    priceIncludesTax: true,
    taxes: [{ rate: iva }],
  },
]);
// doc.total === '2380.00'; doc.lines[0].base === '2000.00'
```

- Los valores entran y salen como `string` decimal, nunca `number`. Desde Prisma: `decimal.toString()`.
- El motor no lee el reloj ni la base de datos: recibe las tarifas y la fecha.

## Pruebas

`npx nx test shared-tax`. Cada caso de `tax-engine.spec.ts` lleva el número de la tabla de la spec.
