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

| Forma      | Fórmula                                                  | Ejemplos                                            |
| ---------- | -------------------------------------------------------- | --------------------------------------------------- |
| `PERCENT`  | `base × rate / 100`                                      | IVA 19 %, 5 %, 0 %; INC restaurantes 8 %; ICUI 20 % |
| `PER_UNIT` | `round(amountPerUnit × round4(unitsPerItem × cantidad))` | Bolsas plásticas $73 por bolsa; IBUA $68 por 100 ml |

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
- **Escala máxima de la entrada:** cantidades 4 decimales; precio y descuento 2; tarifas y valores por unidad 4, igual que sus columnas. `unitsPerItem` no tiene columna propia y se limita a 4 decimales para que `taxableUnits` sea exacto. Con más decimales es error, no se redondea: si la caja calculara con más precisión de la que se guarda, el backend no podría reproducir el resultado.
- **En la caja (SQLite),** los decimales se guardan como `TEXT` y se leen tal cual, nunca como `REAL`: un `9547.649999999999` daría `INVALID_AMOUNT`.
- **El backend no recalcula las ventas sincronizadas:** toma los valores guardados por línea (`SaleLine`, `SaleLineTax`). Una caja con una versión anterior del motor puede haber redondeado distinto, y la venta ya ocurrió (CLAUDE.md, regla 1).
  - **Pero revisa la copia (decidido el 19 dic 2026).** Sin recalcular, el handler de `SaleCompleted` compara la copia con sus propias sumas (impuestos de la línea contra su `taxTotal`, líneas contra el `taxTotal` de la venta) y con lo que el servidor tiene: clase y código DIAN del `Tax`; tarifa, valor por unidad, cálculo, unidad y vigencia en `occurredAt` del `TaxRate` que nombra `rateId`. Lo que no cuadra no frena la venta: queda como incidencia en `SyncConflict` para revisión fiscal antes de la DIAN, igual que un consecutivo repetido.
  - Lo que no puede ser una copia de la caja se rechaza (`INVALID_PAYLOAD`): impuestos, bases o `taxTotal` negativos, o con más decimales que su columna (2 en dinero, 4 en tarifas y unidades). Postgres los redondearía sin avisar.
  - Cada impuesto de la línea viaja con `rateId` (la versión aplicada, no la asignada), `calculation` y `unitBasis`: copia completa de la tarifa (regla 10). Son opcionales en el evento porque las cajas anteriores no los envían.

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
- `taxes[]`, con la tarifa copiada, `base`, `taxableUnits` y `amount`. En los impuestos por unidad, `taxableUnits` son las unidades gravadas a 4 decimales; `base` las repite a 2 decimales solo por compatibilidad con cajas anteriores.
- `taxTotal`
- `total`

**Salida del documento:**

- suma de las líneas;
- resumen por impuesto y tarifa: base, unidades gravadas y valor, que es lo que pide el `TaxTotal` del documento electrónico.

Para armar el documento electrónico:

- No se suman bases de entradas distintas del resumen: las de impuestos por unidad son unidades y no pesos, y una línea con dos impuestos porcentuales (IVA e ICUI) aparece con su base en las dos entradas.
- `doc.base` incluye las líneas excluidas. El total gravable (`TaxExclusiveAmount`) es la suma de las bases de las líneas que tienen al menos un impuesto. Su definición exacta en el anexo técnico la confirma el proveedor fiscal.

## 4. Reglas de cálculo

1. **Redondeo:** a 2 decimales, mitad hacia arriba (`ROUND_HALF_UP`), **en cada línea**. Los totales del documento son la suma de las líneas ya redondeadas y nunca se recalculan.
2. **Descuento antes de impuestos:** `neto = gross − discount`. Si `discount > gross`, es error.
3. **Precio con impuestos incluidos** (caso normal en góndola). El precio cobrado no cambia:
   1. Impuestos por unidad: `unidades = round4(unitsPerItem × quantity)` y `amount = round(amountPerUnit × unidades)`. Se restan del neto: `resto = neto − Σ por unidad`. Si `resto < 0`, es error.
   2. `base = round(resto / (1 + Σ rate / 100))`.
   3. Cada impuesto porcentual: `amount = round(base × rate / 100)`.
   4. Si `base + Σ impuestos ≠ neto`, la diferencia (centavos) se suma a la base. Así `total = neto` exactamente.
4. **Precio sin impuestos** (venta institucional):
   - `base = neto`;
   - cada impuesto porcentual: `amount = round(base × rate / 100)`;
   - por unidad, igual que en la regla 3;
   - `total = base + Σ impuestos`.
5. **Impuestos por unidad:** no forman parte de la base de los porcentuales (pregunta 7.2). Las unidades gravadas se redondean a 4 decimales antes de calcular el valor y se guardan en `SaleLineTax.taxableUnits` (`Decimal(18,4)`), de modo que `taxableUnits × amountPerUnit` reproduce `amount`.
6. **Excluido y exento:**
   - Exento = IVA con tarifa 0 %: aparece en el desglose con valor 0.
   - Excluido = sin IVA asignado: no aparece en el desglose.

   Que un producto no tenga IVA por error se valida en el catálogo, no en el motor.

7. **Vigencias:** `resolveRate(serie, fecha)` devuelve la tarifa con `validFrom ≤ fecha < validTo` (`validTo` nulo = sin fin). Si hay cero o más de una tarifa vigente, es error. Las tarifas con borrado lógico (`deletedAt`) nunca se aplican. Una fecha de venta inválida o una tarifa con `validTo ≤ validFrom` son error. Las fechas de vigencia son medianoche en hora de Colombia (UTC−5, sin horario de verano). Ejemplo: 1 ene 2026 = `2026-01-01T05:00:00Z`.
8. **Series de tarifas:** `TaxRate.seriesCode` agrupa las versiones de una misma tarifa en el tiempo (`INC_BOLSA`: $70 en 2025, $73 en 2026). `ProductTax` apunta a una tarifa concreta, y `resolveAssignedRate(asignada, tarifas, fecha)` devuelve la versión de su serie vigente en la fecha. Sin `seriesCode`, la tarifa asignada debe estar vigente; nunca se mezcla con otras tarifas del mismo impuesto (IVA 19 % y 5 % son series distintas). La serie solo incluye tarifas del mismo impuesto (`taxId`) y la misma forma de cálculo, aunque otro impuesto use por error el mismo `seriesCode`.
9. **Retenciones:** una tarifa `WITHHOLDING` es error hasta la fase 2. Una retención no se suma al total.

## 5. Errores

`TaxEngineError` con un código:

| Código                   | Cuándo                                                                                                                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID_AMOUNT`         | Cantidad, precio o descuento no numéricos o con más decimales de los permitidos (§3); cantidad ≤ 0; precio o descuento negativos                                                                                                                                     |
| `INVALID_DATE`           | Fecha de venta inválida, o fecha de vigencia que no existe (p. ej. 30 de febrero)                                                                                                                                                                                    |
| `DISCOUNT_EXCEEDS_GROSS` | El descuento supera el bruto                                                                                                                                                                                                                                         |
| `PER_UNIT_EXCEEDS_PRICE` | Los impuestos por unidad superan el precio con impuestos incluidos                                                                                                                                                                                                   |
| `INVALID_RATE`           | `PERCENT` sin `rate` o `PER_UNIT` sin `amountPerUnit`; `rate`, `amountPerUnit` o `unitsPerItem` no numéricos, negativos o con más de 4 decimales; `unitsPerItem` ≤ 0; vigencia incoherente (`validFrom` inválida o `validTo ≤ validFrom`); retención (`WITHHOLDING`) |
| `DUPLICATE_TAX`          | El mismo impuesto aparece dos veces en una línea (p. ej. IVA 19 % e IVA 5 %)                                                                                                                                                                                         |
| `NO_RATE_IN_EFFECT`      | Ninguna tarifa vigente en la fecha                                                                                                                                                                                                                                   |
| `OVERLAPPING_RATES`      | Más de una tarifa vigente en la fecha                                                                                                                                                                                                                                |

## 6. Casos de prueba (reales)

| #   | Caso                                                                                    | Resultado esperado                                                                                       |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | $2.380 con IVA 19 % incluido                                                            | base 2000.00, IVA 380.00, total 2380.00                                                                  |
| 2   | $2.000 + IVA 19 %, precio sin impuestos                                                 | base 2000.00, IVA 380.00, total 2380.00                                                                  |
| 3   | 2 × $2.380 con descuento de $476                                                        | base 3600.00, IVA 684.00, total 4284.00                                                                  |
| 4   | Pesado: 0,735 kg × $12.990 con IVA 19 %                                                 | bruto 9547.65; base 8023.23, IVA 1524.42, total 9547.65 (ajuste de 1 centavo en la base)                 |
| 5   | Excluido: arroz $3.200 sin IVA                                                          | base 3200.00, sin impuestos                                                                              |
| 6   | Exento: IVA 0 % sobre $8.500                                                            | base 8500.00, IVA 0.00                                                                                   |
| 7   | Bolsa plástica: precio $73 con INC bolsas $73                                           | base 0.00, INC 73.00, total 73.00                                                                        |
| 8   | IBUA: 1.500 ml a $68 por 100 ml (`unitsPerItem` 15), precio sin impuestos $3.000        | IBUA 1020.00, total 4020.00                                                                              |
| 9   | Canasta: casos 1, IVA 5 % sobre $5.250, 5 y 7                                           | total 10903.00; resumen IVA 19 % (2000/380), IVA 5 % (5000/250), INC bolsas (1/73)                       |
| 10  | Vigencia de la bolsa: $70 hasta el 31 dic 2025, $73 desde el 1 ene 2026                 | 23:59:59 del 31 dic → $70; 00:00 del 1 ene → $73                                                         |
| 11  | Errores de la sección 5                                                                 | Lanza el código correspondiente                                                                          |
| 12  | El producto apunta a la bolsa de 2025 (`seriesCode` INC_BOLSA) y vende en marzo de 2026 | Se cobra la versión de $73                                                                               |
| 13  | $1.500 con IVA 19 %, ICUI 20 % y bolsa, precio incluido                                 | base 1026.62; IVA 195.06, ICUI 205.32, INC 73.00; total 1500.00                                          |
| 14  | Mitad hacia arriba: IVA 5 % sobre $0,50 sin impuestos                                   | IVA 0.03 (al par daría 0.02)                                                                             |
| 15  | 1,2345 × $1.000 con IVA 19 % incluido                                                   | bruto 1234.50; base 1037.40, IVA 197.10                                                                  |
| 16  | IBUA: 0,735 × 15 unidades a $68, sin impuestos                                          | taxableUnits 11.0250, IBUA 749.70                                                                        |
| 17  | Resumen con IVA 19 % de 2025 y de 2026 en dos líneas                                    | una sola entrada: base 3000.00, IVA 570.00                                                               |
| 18  | Tres líneas del caso 4 (regresión de la pregunta 7.3)                                   | resumen: base 24069.69, IVA 4573.26 (round(base × 19 %) daría 4573.24)                                   |
| 19  | Bolsa regalada (pregunta 7.2)                                                           | precio incluido $73 con descuento $73 → `PER_UNIT_EXCEEDS_PRICE`; sin impuestos con precio 0 → INC 73.00 |

## 7. Preguntas abiertas

1. **Asesor tributario:** confirmar que un minimercado que revende no cobra IBUA ni ICUI en su venta (son monofásicos).
2. **Asesor tributario:** si la bolsa plástica se cobra, ¿lleva IVA? ¿El INC de bolsas forma parte de la base del IVA? Hoy el motor los trata por separado. Y una bolsa regalada, ¿causa INC? Hoy el resultado depende de la modalidad (caso 19): con precio incluido la venta falla y sin precio incluido se cobra el INC.
3. **Proveedor fiscal:** con precio incluido no siempre existe una base que cumpla a la vez `base + IVA = precio` e `IVA = round(base × tarifa)`. Por ejemplo, en el caso 4 el IVA sobre la base ajustada daría 1524.41, no 1524.42. ¿La DIAN tolera 1 centavo por línea? ¿Y en el `TaxSubtotal` del documento, donde la diferencia se acumula por tarifa (caso 18: 0.02 con tres líneas; 0.63 con cien)? Si no lo tolera, la alternativa es dejar la base y el IVA exactos y llevar la diferencia al redondeo del documento (`PayableRoundingAmount` del UBL).
   - **Hallazgo del 28 dic 2026 (anexo, §8.2):** las reglas DEAX07, DEAS07 y DEAU06 comparan con `round()` de XPath, que redondea a pesos enteros. No es una tolerancia de un centavo: un impuesto bien redondeado a centavos falla cuando el valor exacto cae entre `k + 0.495` y `k + 0.5`. Ejemplo: $72 con IVA 19 % incluido da base 60.50 e IVA 11.50, y DEAX07 compara `round(11.50) = 12` con `round(11.495) = 11`. `fiscal-co` valida con esa misma regla y rechaza ese caso (`docs/specs/fiscal.md` §2). La pregunta sigue abierta: falta saber cómo aplica la DIAN la regla y qué hace la caja en ese caso.
   - **Segundo hallazgo del 28 dic 2026:** los anexos del tiquete y de la factura declaran una holgura de ±2.00 en los valores monetarios, que cubriría estas diferencias. Sus reglas de validación no la mencionan, así que no se da por hecha. También piden aproximar al par (`round-half-to-even`), y el motor aproxima el 5 hacia arriba (`docs/specs/fiscal.md` §6).
4. ~~**Esquema:** cómo saber la sucesora de una tarifa.~~ **Resuelta el 28 nov 2026:** campo opcional `TaxRate.seriesCode` (migración expand) y `resolveAssignedRate` (regla 8).
5. **Proyecto de ley 224 de 2026:** propone derogar los impuestos saludables. Si se aprueba, basta cerrar la vigencia de esas tarifas; no hay cambio de código.
