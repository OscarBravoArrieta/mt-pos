# Spec: motor de impuestos (`libs/shared/tax`)

Estado: **aprobada para la prueba de concepto** (28 nov 2026). Las preguntas de la sección 7 siguen abiertas con el asesor tributario y el proveedor fiscal.

## 1. Objetivo

Calcular los impuestos de una venta **igual en la caja (offline) y en el backend**, al centavo. El resultado alimenta `SaleLine`, `SaleLineTax`, el tiquete impreso y el documento electrónico (CUDE).

Fuera de alcance en esta prueba:

- retenciones (fase 2);
- redondeo del pago en efectivo, que es de caja y no de impuestos;
- leer tarifas de SQLite o Prisma: el motor recibe los datos ya cargados.

## 2. Impuestos que debe soportar

El motor no conoce impuestos concretos. Conoce dos formas de cálculo, y las tarifas llegan como datos (`TaxRate`):

| Forma      | Fórmula                                   | Ejemplos                                            |
| ---------- | ----------------------------------------- | --------------------------------------------------- |
| `PERCENT`  | `base × rate / 100`                       | IVA 19 %, 5 %, 0 %; INC restaurantes 8 %; ICUI 20 % |
| `PER_UNIT` | `amountPerUnit × unitsPerItem × cantidad` | Bolsas plásticas $73 por bolsa; IBUA $68 por 100 ml |

Tarifas 2026 verificadas, para pruebas y datos iniciales:

| Impuesto             | Tarifa 2026                                    | Fuente                          |
| -------------------- | ---------------------------------------------- | ------------------------------- |
| INC bolsas plásticas | $73 por bolsa ($70 en 2025)                    | DIAN, Circular 000005 de 2025   |
| IBUA                 | $0 / $40 / $68 por 100 ml según azúcar añadido | DIAN, Resolución 000247 de 2025 |
| ICUI                 | 20 %                                           | Art. 513-9 E.T.                 |

**IBUA e ICUI son monofásicos:** los cobra el productor o el importador, no el minimercado que revende. El motor los soporta, pero a un minimercado no se le asignan (ver pregunta 7.1).

## 3. Entradas y salidas

- Valores monetarios y cantidades entran y salen como **`string` decimal** (`"2380"`, `"0.735"`), nunca `number`. Desde Prisma: `decimal.toString()`.
- La fecha de la venta entra como parámetro. El motor no lee el reloj.

**Entrada por línea:**

- `quantity`
- `unitPrice`
- `discount` (opcional): valor total del descuento de la línea, en los mismos términos que el precio (con o sin impuestos).
- `priceIncludesTax`
- `taxes[]`: cada una con su tarifa (`TaxRate` ya resuelta) y `unitsPerItem` (solo `PER_UNIT`; por defecto `1`).

`unitsPerItem` lo calcula quien arma la línea a partir del producto. Por ejemplo, una bebida de 400 ml con tarifa por 100 ml lleva `unitsPerItem = 4`.

**Salida por línea:**

- `gross = round(quantity × unitPrice)`
- `discount`
- `base` (subtotal gravable)
- `taxes[]`, con la tarifa copiada, `base` y `amount`
- `taxTotal`
- `total`

**Salida del documento:**

- suma de las líneas;
- resumen por impuesto y tarifa: base y valor, que es lo que pide el `TaxTotal` del documento electrónico.

## 4. Reglas de cálculo

1. **Redondeo:** a 2 decimales, mitad hacia arriba (`ROUND_HALF_UP`), **en cada línea**. Los totales del documento son la suma de las líneas ya redondeadas y nunca se recalculan.
2. **Descuento antes de impuestos:** `neto = gross − discount`. Si `discount > gross`, es error.
3. **Precio con impuestos incluidos** (caso normal en góndola). El precio cobrado no cambia:
   1. Impuestos por unidad: `amount = round(amountPerUnit × unitsPerItem × quantity)`. Se restan del neto: `resto = neto − Σ por unidad`. Si `resto < 0`, es error.
   2. `base = round(resto / (1 + Σ rate / 100))`.
   3. Cada impuesto porcentual: `amount = round(base × rate / 100)`.
   4. Si `base + Σ impuestos ≠ neto`, la diferencia (centavos) se suma a la base. Así `total = neto` exactamente.
4. **Precio sin impuestos** (venta institucional):
   - `base = neto`;
   - cada impuesto porcentual: `amount = round(base × rate / 100)`;
   - por unidad, igual que en la regla 3;
   - `total = base + Σ impuestos`.
5. **Impuestos por unidad:** no forman parte de la base de los porcentuales (pregunta 7.2). Su `base` en la salida es el número de unidades gravadas (`unitsPerItem × quantity`).
6. **Excluido y exento:**
   - Exento = IVA con tarifa 0 %: aparece en el desglose con valor 0.
   - Excluido = sin IVA asignado: no aparece en el desglose.

   Que un producto no tenga IVA por error se valida en el catálogo, no en el motor.

7. **Vigencias:** `resolveRate(serie, fecha)` devuelve la tarifa con `validFrom ≤ fecha < validTo` (`validTo` nulo = sin fin). Si hay cero o más de una tarifa vigente, es error. Las fechas de vigencia son medianoche en hora de Colombia (UTC−5, sin horario de verano). Ejemplo: 1 ene 2026 = `2026-01-01T05:00:00Z`.
8. **Series de tarifas:** `TaxRate.seriesCode` agrupa las versiones de una misma tarifa en el tiempo (`INC_BOLSA`: $70 en 2025, $73 en 2026). `ProductTax` apunta a una tarifa concreta, y `resolveAssignedRate(asignada, tarifas, fecha)` devuelve la versión de su serie vigente en la fecha. Sin `seriesCode`, la tarifa asignada debe estar vigente; nunca se mezcla con otras tarifas del mismo impuesto (IVA 19 % y 5 % son series distintas).

## 5. Errores

`TaxEngineError` con un código:

| Código                   | Cuándo                                                                       |
| ------------------------ | ---------------------------------------------------------------------------- |
| `INVALID_AMOUNT`         | Valor no numérico o cantidad ≤ 0                                             |
| `DISCOUNT_EXCEEDS_GROSS` | El descuento supera el bruto                                                 |
| `PER_UNIT_EXCEEDS_PRICE` | Los impuestos por unidad superan el precio con impuestos incluidos           |
| `INVALID_RATE`           | `PERCENT` sin `rate` o `PER_UNIT` sin `amountPerUnit`                        |
| `DUPLICATE_TAX`          | El mismo impuesto aparece dos veces en una línea (p. ej. IVA 19 % e IVA 5 %) |
| `NO_RATE_IN_EFFECT`      | Ninguna tarifa vigente en la fecha                                           |
| `OVERLAPPING_RATES`      | Más de una tarifa vigente en la fecha                                        |

## 6. Casos de prueba (reales)

| #   | Caso                                                                                    | Resultado esperado                                                                       |
| --- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | $2.380 con IVA 19 % incluido                                                            | base 2000.00, IVA 380.00, total 2380.00                                                  |
| 2   | $2.000 + IVA 19 %, precio sin impuestos                                                 | base 2000.00, IVA 380.00, total 2380.00                                                  |
| 3   | 2 × $2.380 con descuento de $476                                                        | base 3600.00, IVA 684.00, total 4284.00                                                  |
| 4   | Pesado: 0,735 kg × $12.990 con IVA 19 %                                                 | bruto 9547.65; base 8023.23, IVA 1524.42, total 9547.65 (ajuste de 1 centavo en la base) |
| 5   | Excluido: arroz $3.200 sin IVA                                                          | base 3200.00, sin impuestos                                                              |
| 6   | Exento: IVA 0 % sobre $8.500                                                            | base 8500.00, IVA 0.00                                                                   |
| 7   | Bolsa plástica: precio $73 con INC bolsas $73                                           | base 0.00, INC 73.00, total 73.00                                                        |
| 8   | IBUA: 1.500 ml a $68 por 100 ml (`unitsPerItem` 15), precio sin impuestos $3.000        | IBUA 1020.00, total 4020.00                                                              |
| 9   | Canasta: casos 1, IVA 5 % sobre $5.250, 5 y 7                                           | total 10903.00; resumen IVA 19 % (2000/380), IVA 5 % (5000/250), INC bolsas (1/73)       |
| 10  | Vigencia de la bolsa: $70 hasta el 31 dic 2025, $73 desde el 1 ene 2026                 | 23:59:59 del 31 dic → $70; 00:00 del 1 ene → $73                                         |
| 11  | Errores de la sección 5                                                                 | Lanza el código correspondiente                                                          |
| 12  | El producto apunta a la bolsa de 2025 (`seriesCode` INC_BOLSA) y vende en marzo de 2026 | Se cobra la versión de $73                                                               |

## 7. Preguntas abiertas

1. **Asesor tributario:** confirmar que un minimercado que revende no cobra IBUA ni ICUI en su venta (son monofásicos).
2. **Asesor tributario:** si la bolsa plástica se cobra, ¿lleva IVA? ¿El INC de bolsas forma parte de la base del IVA? Hoy el motor los trata por separado.
3. **Proveedor fiscal:** con precio incluido no siempre existe una base que cumpla a la vez `base + IVA = precio` e `IVA = round(base × tarifa)`. Por ejemplo, en el caso 4 el IVA sobre la base ajustada daría 1524.41, no 1524.42. ¿La DIAN tolera 1 centavo por línea? Si no lo tolera, la alternativa es dejar la base y el IVA exactos y llevar la diferencia al redondeo del documento (`PayableRoundingAmount` del UBL).
4. ~~**Esquema:** cómo saber la sucesora de una tarifa.~~ **Resuelta el 28 nov 2026:** campo opcional `TaxRate.seriesCode` (migración expand) y `resolveAssignedRate` (regla 8).
5. **Proyecto de ley 224 de 2026:** propone derogar los impuestos saludables. Si se aprueba, basta cerrar la vigencia de esas tarifas; no hay cambio de código.
