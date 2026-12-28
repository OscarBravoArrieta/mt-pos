# Módulo fiscal: documentos electrónicos de la DIAN

Parte de la arquitectura (`docs/arquitectura.md` §4, «DIAN sin internet»). Resultados de la prueba de concepto en `docs/pruebas-de-concepto/fiscal.md`. Código en `libs/shared/fiscal-co` (`platform:agnostic`, `domain:fiscal`): corre igual en la caja y en el backend.

Fuente normativa: Anexo Técnico de documento equivalente electrónico v1.0 (Resolución DIAN 000165 de 2023). Las referencias «§» de este documento y del código son de ese anexo.

## 1. Qué hace la librería y qué no

- **Calcula en la caja, sin red:** el CUDE (§14.1), la huella del software (§14.5), la URL y el texto del QR (§14.3 y §14.4) y el XML UBL del tiquete POS (§8.2).
- **No firma ni transmite.** La firma (`ds:Signature`) y el envío a la DIAN los hace el proveedor tecnológico, detrás de `FiscalGateway` (regla 9). Ningún archivo de la librería nombra al proveedor.
- **No calcula impuestos.** Los montos vienen del motor de impuestos (`libs/shared/tax`, `docs/specs/motor-impuestos.md`). La librería valida que cumplan las reglas de la DIAN y rechaza con `FiscalError` si no las cumplen; nunca corrige en silencio.
- **Los secretos viajan aparte** (`FiscalSecret`): al serializarlos sale `[REDACTED]`, y ni el XML ni los mensajes de error los contienen (regla 13).

## 2. XML del tiquete POS (`buildPosTicket`)

Aprobado el 28 dic 2026 (paso 2a de la prueba fiscal).

```ts
buildPosTicket(doc: PosTicketDocument, { softwarePin, cudeKey }) → { xml, cude, qrText }
```

- **Lo calcula la función, nunca lo recibe:**
  - el CUDE (`cbc:UUID`), la URL del QR (`sts:QRCode`) y la huella (`sts:SoftwareSecurityCode`);
  - `IssueDate` e `IssueTime`, que salen solo de `toColombiaIssueDateTime(issuedAt)`;
  - el número del documento (prefijo + consecutivo), los ID de línea y `LineCountNumeric`;
  - los DV de los NIT (emisor, proveedor, DIAN, comprador con NIT).
  - Así, el CUDE, el XML y el QR impreso no pueden contradecirse.
- **Dos secretos:** `softwarePin` para la huella y `cudeKey` para el CUDE. Hoy los dos son el PIN del software (§14.1.3). Si el proveedor confirma que el CUDE del POS usa la clave técnica del rango (§14.2; hallazgo 1 de la prueba fiscal), se pasa esa en `cudeKey` sin cambiar el código.
- **Salida:** XML UTF-8, compacto (sin sangría), determinista y sin firmar. El último `UBLExtension` va vacío para la firma del proveedor.
- **`qrText`:** un campo por línea (`NumFac`, `FecFac`, `HorFac`, `NitFac`, `DocAdq`, `ValFac`, `ValIva`, `ValOtroIm`, `ValTolFac`, `CUDE`) y la URL al final. `ValOtroIm` suma todos los tributos distintos de 01. Es el texto que `libs/pos/hardware` imprime en el QR.

### Contenido

| Parte                | Valores                                                                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encabezado           | `UBL 2.1`, `CustomizationID` 10, `ProfileID` «DIAN 2.1: Documento Equivalente POS», `InvoiceTypeCode` 20, `COP`                                                            |
| `DianExtensions`     | resolución (número, vigencia, prefijo, rango), país, proveedor y software, huella, DIAN (800197268-4), QR                                                                  |
| `FabricanteSoftware` | obligatoria: `NombreApellido`, `RazonSocial` (opcional), `NombreSoftware`                                                                                                  |
| `PuntoVenta`         | `InformacionCajaVenta`: `PlacaCaja`, `UbicaciónCaja`, `Cajero`, `TipoCaja`, `CódigoVenta` y `SubTotal` (el valor sin impuestos)                                            |
| Emisor               | tipo de persona, nombre comercial, dirección física y fiscal con códigos DANE, NIT con DV, `TaxLevelCode` (O-13, O-15, O-23, O-47, R-99-PN), tributo, prefijo y matrícula  |
| Adquiriente          | sin comprador: consumidor final `222222222222`, tipo 13, «Consumidor Final», tributo ZZ «No aplica». Con comprador: número de 1 a 13 dígitos (hallazgo 4) y DV si es NIT   |
| `PaymentMeans`       | `ID` 1 (contado: DEAN02 rechaza otro valor) y el medio de pago de §16.8.2                                                                                                  |
| `TaxTotal`           | uno por tributo, ordenados por identificador; dentro, un `TaxSubtotal` por tarifa                                                                                          |
| `InvoiceLine`        | cantidad y unidad (§16.14), descuento de la línea (`AllowanceCharge`), impuestos, descripción, código interno (esquema 999) o GTIN (esquema 010, justificado a 14 dígitos) |

El orden de los elementos sigue las secuencias del XSD de UBL 2.1, porque la DIAN valida contra el esquema.

### Tributos soportados

| Id  | Nombre     | Cálculo    |
| --- | ---------- | ---------- |
| 01  | IVA        | porcentaje |
| 04  | INC        | porcentaje |
| 22  | INC Bolsas | por unidad |
| 35  | ICUI       | porcentaje |

Los demás se rechazan con `UNSUPPORTED_TAX` hasta que se diseñen: ICA (03) tiene su propia regla de porcentaje (por mil, §16.5.2 nota ***), IBUA (34) otra fórmula por unidad (nota ****) y las retenciones van en `WithholdingTaxTotal`, que solo aplica a autorretenedores.

**Adaptador del flujo de venta.** El motor de impuestos nombra distinto los campos (`rate`/`base` frente a `percent`/`taxableAmount`) y aplica el descuento sobre el precio con impuestos (motor, §4, regla 2), mientras que DEAV06 exige precio sin impuestos × cantidad − descuento sin impuestos. Cómo se derivan `unitPrice` (hasta 6 decimales) y `discount` con precio incluido, y cómo evitar la frontera de `round()` descrita abajo, queda para el flujo de venta.

**De dónde sale el identificador.** `fiscal-co` recibe el identificador de la DIAN ya resuelto. El motor de impuestos usa su propio `taxCode` (`IVA`, `INC_BOLSA`…). Cuando se construya el flujo de venta se agrega la columna `Tax.dianCode` (migración expand, regla 12): el identificador es un dato, no un mapa en el código (regla 10). Decidido el 28 dic 2026.

### Validaciones

Todas fallan con `FiscalError` antes de imprimir: un rechazo al transmitir llegaría con el cliente ya ido. Los mensajes no repiten la identificación ni el nombre del comprador.

| Regla          | Qué se comprueba                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| DEAB07, DEAB08 | la fecha de emisión está dentro de la vigencia de la resolución                                                                          |
| DEAD05         | el consecutivo está dentro del rango                                                                                                     |
| DEAX07, DEAS07 | `round(impuesto) = round(base × tarifa / 100)`; por unidad, `round(impuesto) = round(valor por unidad × unidades)`                       |
| DEAV06         | `round(valor de la línea) = round(precio × cantidad − descuento)`                                                                        |
| DEBE06         | el descuento no supera su base                                                                                                           |
| DEAS01, DEAX01 | un mismo tributo y tarifa no se repite                                                                                                   |
| Resumen        | cada fila de `taxSubtotals` es la suma **exacta** de las líneas con ese tributo y tarifa, y no sobra ni falta ninguna                    |
| DEAU02         | el valor bruto es la suma **exacta** de las líneas                                                                                       |
| DEAU04         | `round(base imponible) = round(suma de las bases por porcentaje del primer TaxTotal de cada línea)`                                      |
| DEAU06, DEAU14 | `round(valor con tributos) = round(bruto + tributos)` y `round(a pagar) = round(valor con tributos)` (sin cargos ni descuentos globales) |

- **`round()` redondea a pesos enteros, no da una tolerancia de un centavo.** Las reglas del anexo usan sintaxis de XPath 2.0 (`every … satisfies`); `fiscal-co` aplica `round()` como `floor(x + 0.5)` con aritmética decimal exacta. No se sabe si la DIAN calcula en `double`: en los casos de exactamente `.5` el resultado podría diferir. Hay que confirmarlo en habilitación.
- **Consecuencia (revisión fiscal del 28 dic 2026):** un impuesto bien redondeado a centavos falla cuando el valor exacto cae entre `k + 0.495` y `k + 0.5`. Ejemplo: $72 con IVA 19 % incluido. El motor da base 60.50 e IVA `round(11.495) = 11.50`, pero DEAX07 compara `round(11.50) = 12` con `round(11.495) = 11`, y la venta se rechaza (`pos-ticket.spec.ts` lo documenta). En el resumen (DEAS07) la diferencia se acumula por tarifa, así que la probabilidad crece con el tamaño del tiquete.
- **Pendiente del flujo de venta:** qué hace la caja cuando `fiscal-co` rechaza una venta que el motor calculó bien. Puede que el anexo se aplique así y la caja deba ajustar la base o el impuesto antes de armar el XML, o puede que la DIAN no lo aplique así. Se decide con la respuesta del proveedor y la habilitación, antes de conectar `buildPosTicket` a la venta (pregunta 3 de `motor-impuestos.md`).
- Las sumas del resumen y del valor bruto se exigen exactas, más estrictas que la DIAN, porque el motor de impuestos suma sin redondear.
- **Tarifas del motor:** `percent` y `perUnitAmount` admiten los 4 decimales con que el motor copia la tarifa (`Decimal(9,4)`, p. ej. `19.0000`), pero se rechazan si traen cifras significativas después de la segunda: el XML lleva 2.
- La aritmética usa `BigInt` escalado a 6 decimales (`fixed-decimal.ts`): sin `number` y sin dependencias.

### Fuera de alcance

- **Contingencia** (`InvoiceTypeCode` 07 u 08, `CustomizationID` 20): espera la respuesta del asesor tributario sobre la numeración en contingencia.
- **Nota de ajuste:** usa la misma fórmula del CUDE; falta su XML.
- **Cargos y descuentos del documento** (`AllowanceCharge` global), **moneda extranjera** y **retenciones**.
- **Persistencia:** guardar el XML como hecho inmutable en la base local y en la nube se diseña con el flujo de venta.
- **Tributo del emisor:** se admiten 01, 04, ZA y ZZ. DEAJ40 dice que para el emisor se usa 01 o 04, pero solo genera una notificación, no un rechazo; una tienda no responsable de IVA (R-99-PN) informaría ZZ. Se confirma en habilitación.

## 3. Ambigüedades del anexo

El anexo no trae un XML de ejemplo del tiquete POS, solo la tabla de §8.2. Estas decisiones se confirman con el proveedor o en habilitación:

1. **Extensiones sin namespace.** `FabricanteSoftware` e `InformacionCajaVenta` no tienen prefijo en la tabla. Se escriben sin prefijo, así que heredan el namespace por defecto de `Invoice`. Dentro de cada grupo van pares `Name`/`Value` en el orden de la tabla. `InformacionCajaVenta` va dentro de `PuntoVenta` (DEPD23), como `InformacionDelFabricanteDelSoftware` dentro de `FabricanteSoftware`. Ojo: la tabla dice que el padre de `InformacionCajaVenta` (DEPD24) es `ExtensionContent` y su XPath es `../ext:ExtensionContent/InformacionCajaVenta`, sin `PuntoVenta`. La tabla se contradice; es una pregunta concreta para el proveedor.
2. **Literales con tilde.** `UbicaciónCaja` y `CódigoVenta` se copian tal como están en el anexo.
3. **Etiqueta del QR.** Se usa «CUDE:». El ejemplo de §14.3 dice «CUFE:» (heredado de la factura) y la tabla dice «CUFE/CUDE».
4. **`sts:SoftwareID`.** La tabla escribe `softwareID`; se usa el nombre del esquema `Structures-2-1` de la DIAN, `SoftwareID`.
5. **`ProfileID`.** La tabla trae un espacio inicial (`" DIAN 2.1: …"`); se toma por errata.
6. **DEAV06 sin descuento.** La rama sin cargos ni descuentos está escrita sin `round()` (igualdad exacta entre el valor de la línea y precio × cantidad). Con precio incluido, el precio sin impuestos casi nunca da una igualdad exacta, así que se valida con `round()` como las demás ramas.
7. **DEAU04 con tributos por unidad: desvío consciente de la regla literal.** El XPath de la regla no es ambiguo: suma la `TaxableAmount` del primer `TaxTotal` de cada línea, y en una línea de bolsas ese es el tributo 22, con las unidades como `TaxableAmount`. `fiscal-co` no suma esas unidades como base. Si la DIAN aplica la regla literal, rechazaría un tiquete con bolsas (en las pruebas, `round(21905.36)` frente a `round(21903.36)`). Es una pregunta para el proveedor y para la habilitación.
8. **Contacto del consumidor final.** `cac:Contact` es 1..1 para el adquiriente y el correo es opcional para el consumidor final: se envía el grupo vacío.

## 4. Pruebas

`pos-ticket.spec.ts`, con un tiquete de minimercado (gaseosa con IVA 19 % y GTIN, arroz excluido, café con IVA 5 % y descuento, dos bolsas):

- **Coherencia con el anexo:** con `@xmldom/xmldom` y `xpath` (solo en pruebas) se leen del XML los campos del CUDE con las XPath de §14.1.4, se recalcula el SHA-384 con OpenSSL y debe dar `cbc:UUID`. El texto del QR se compara con los campos de §14.3 leídos del mismo XML.
- Encabezado, orden de los elementos, extensiones, emisor, consumidor final, comprador con NIT, agrupación de tributos, líneas, escape de `&` y `<`, determinismo y secretos.
- El límite de `round()`: $72 con IVA 19 % incluido se rechaza aunque el motor lo calcule bien.
- Tarifas con los 4 decimales del motor, `null` tratado como ausente y secretos que faltan.
- Rechazos: cada regla de la tabla de validaciones, tributos no soportados, comprador alfanumérico, consumidor final escrito como comprador, numeración, medio de pago, caracteres de control y montos como `number`.
