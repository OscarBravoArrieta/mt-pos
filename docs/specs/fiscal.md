# Módulo fiscal: documentos electrónicos de la DIAN

Parte de la arquitectura (`docs/arquitectura.md` §4, «DIAN sin internet»). Resultados de la prueba de concepto en `docs/pruebas-de-concepto/fiscal.md`. Código en `libs/shared/fiscal-co` (`platform:agnostic`, `domain:fiscal`): corre igual en la caja y en el backend.

Fuente normativa: Anexo Técnico de documento equivalente electrónico v1.0 (Resolución DIAN 000165 de 2023). Las referencias «§» de este documento y del código son de ese anexo, salvo en la factura (§6), que sigue el Anexo Técnico de factura electrónica de venta v1.9.

## 1. Qué hace la librería y qué no

- **Calcula en la caja, sin red:** el CUDE (§14.1), la huella del software (§14.5), la URL y el texto del QR (§14.3 y §14.4), el XML UBL del tiquete POS (§8.2), el de su nota de ajuste (§8.12.1) y el de la factura electrónica con su CUFE (§6 de este documento).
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

| Parte                | Valores                                                                                                                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encabezado           | `UBL 2.1`, `CustomizationID` 10, `ProfileID` «DIAN 2.1: Documento Equivalente POS», `InvoiceTypeCode` 20, `COP`                                                                                                             |
| `DianExtensions`     | resolución (número, vigencia, prefijo, rango), país, proveedor y software, huella, DIAN (800197268-4), QR                                                                                                                   |
| `FabricanteSoftware` | obligatoria: `NombreApellido`, `RazonSocial` (opcional), `NombreSoftware`                                                                                                                                                   |
| `PuntoVenta`         | `InformacionCajaVenta`: `PlacaCaja`, `UbicaciónCaja`, `Cajero`, `TipoCaja`, `CódigoVenta` y `SubTotal` (el valor sin impuestos)                                                                                             |
| Emisor               | tipo de persona, nombre comercial, dirección física y fiscal con códigos DANE, NIT con DV, `TaxLevelCode` (O-13, O-15, O-23, O-47, R-99-PN), tributo, prefijo y matrícula                                                   |
| Adquiriente          | sin comprador: consumidor final `222222222222`, tipo 13, «Consumidor Final», tributo ZZ «No aplica». Con comprador: número de 1 a 13 dígitos (hallazgo 4) y DV si es NIT                                                    |
| `PaymentMeans`       | `ID` 1 (contado: DEAN02 rechaza otro valor) y el medio de pago de §16.8.2                                                                                                                                                   |
| `TaxTotal`           | uno por tributo, ordenados por identificador; dentro, un `TaxSubtotal` por tarifa                                                                                                                                           |
| `InvoiceLine`        | cantidad y unidad (§16.14), descuento de la línea (`AllowanceCharge`), impuestos, descripción, código interno (esquema 999, con `schemeName`) o GTIN (esquema 010, justificado a 14 dígitos). Uno de los dos es obligatorio |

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

### Bolsas: las unidades solo van en el resumen

Aprobado el 28 dic 2026 para los tres documentos (tiquete, nota y factura). La línea de bolsas informa el valor por unidad y el impuesto, pero no `TaxableAmount`; el resumen del documento sí informa las unidades.

- **Por qué:** DEAU04 (NAAU04, FAU04) suma la `TaxableAmount` de las líneas. Si la línea informa ahí sus unidades, la DIAN las suma como pesos y la base no cuadra: en el tiquete de prueba, `round(21905.36)` frente a `round(21903.36)`.
- **Por qué se puede omitir en la línea:** su ausencia es una notificación, no un rechazo (DEAX05, NAAX05, FAX05), y el impuesto por unidad se comprueba con la cantidad de la línea (DEAX07, NAAX07). Los ejemplos oficiales de la factura lo omiten.
- **Por qué va en el resumen:** ahí es obligatorio (DEAS05, NAAS05, FAS05), y DEAS07 lo usa para comprobar el impuesto.
- **Queda por probar en habilitación:** la tabla de campos marca `TaxableAmount` como 1..1 en la línea. Se espera un documento aceptado con notificación.

### Validaciones

Todas fallan con `FiscalError` antes de imprimir: un rechazo al transmitir llegaría con el cliente ya ido. Los mensajes no repiten la identificación ni el nombre del comprador.

| Regla          | Qué se comprueba                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| DEAB07, DEAB08 | la fecha de emisión está dentro de la vigencia de la resolución                                                                          |
| DEAD05         | el consecutivo está dentro del rango                                                                                                     |
| DEAX07, DEAS07 | `round(impuesto) = round(base × tarifa / 100)`; por unidad, `round(impuesto) = round(valor por unidad × unidades)`                       |
| DEAV06         | `round(valor de la línea) = round(precio × cantidad − descuento)`                                                                        |
| DEBE06         | el descuento no supera su base                                                                                                           |
| DEAZ09         | cada línea lleva código interno o GTIN (corregido el 28 dic 2026: antes se aceptaba sin código)                                          |
| DEAZ10         | el GTIN tiene 8, 12, 13 o 14 dígitos y su dígito de control es correcto                                                                  |
| DEAJ09, DEAJ12 | el municipio empieza por el código de su departamento                                                                                    |
| DEAS01, DEAX01 | un mismo tributo y tarifa no se repite                                                                                                   |
| Resumen        | cada fila de `taxSubtotals` es la suma **exacta** de las líneas con ese tributo y tarifa, y no sobra ni falta ninguna                    |
| DEAU02         | el valor bruto es la suma **exacta** de las líneas                                                                                       |
| DEAU04         | `round(base imponible) = round(suma de las bases por porcentaje del primer TaxTotal de cada línea)`                                      |
| DEAU06, DEAU14 | `round(valor con tributos) = round(bruto + tributos)` y `round(a pagar) = round(valor con tributos)` (sin cargos ni descuentos globales) |

- **`round()` redondea a pesos enteros, no da una tolerancia de un centavo.** (El anexo declara aparte una holgura de ±2.00 que sus reglas no aplican: ver §6, «Hallazgos que también afectan al tiquete».) Las reglas del anexo usan sintaxis de XPath 2.0 (`every … satisfies`); `fiscal-co` aplica `round()` como `floor(x + 0.5)` con aritmética decimal exacta. No se sabe si la DIAN calcula en `double`: en los casos de exactamente `.5` el resultado podría diferir. Hay que confirmarlo en habilitación.
- **Consecuencia (revisión fiscal del 28 dic 2026):** un impuesto bien redondeado a centavos falla cuando el valor exacto cae entre `k + 0.495` y `k + 0.5`. Ejemplo: $72 con IVA 19 % incluido. El motor da base 60.50 e IVA `round(11.495) = 11.50`, pero DEAX07 compara `round(11.50) = 12` con `round(11.495) = 11`, y la venta se rechaza (`pos-ticket.spec.ts` lo documenta). En el resumen (DEAS07) la diferencia se acumula por tarifa, así que la probabilidad crece con el tamaño del tiquete.
- **Pendiente del flujo de venta:** qué hace la caja cuando `fiscal-co` rechaza una venta que el motor calculó bien. Puede que el anexo se aplique así y la caja deba ajustar la base o el impuesto antes de armar el XML, o puede que la DIAN no lo aplique así. Se decide con la respuesta del proveedor y la habilitación, antes de conectar `buildPosTicket` a la venta (pregunta 3 de `motor-impuestos.md`).
- Las sumas del resumen y del valor bruto se exigen exactas, más estrictas que la DIAN, porque el motor de impuestos suma sin redondear.
- **Tarifas del motor:** `percent` y `perUnitAmount` admiten los 4 decimales con que el motor copia la tarifa (`Decimal(9,4)`, p. ej. `19.0000`), pero se rechazan si traen cifras significativas después de la segunda: el XML lleva 2.
- **Listas cerradas:** la librería no trae las listas de unidades (§16.14) ni de municipios (§16.15.3), solo revisa el formato. La unidad sale de `UnitOfMeasure.dianCode` y el municipio se elige al registrar la sucursal: esas dos pantallas deben ofrecer solo códigos de la lista.
- La aritmética usa `BigInt` escalado a 6 decimales (`fixed-decimal.ts`): sin `number` y sin dependencias.

### Fuera de alcance

- **Contingencia** (`InvoiceTypeCode` 07 u 08, `CustomizationID` 20): espera la respuesta del asesor tributario sobre la numeración en contingencia. Lo que pide el anexo (§15) y por qué puede cambiar el flujo sin red: `docs/proveedor-fiscal/evaluacion.md` §4.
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
7. **`TaxableAmount` de las bolsas (DEAU04, DEAX05).** La tabla lo marca 1..1 en la línea, pero informarlo descuadra la base. Se omite (§2, «Bolsas»). Además, la tabla suma en DEAU04 solo el primer tributo de cada línea y la validación (§10.2) los suma todos; con bolsas en su propia línea, las dos lecturas dan lo mismo.
8. **Contacto del consumidor final.** `cac:Contact` es 1..1 para el adquiriente y el correo es opcional para el consumidor final: se envía el grupo vacío.

9. **Fecha de firma igual a la de emisión (DEAD09e en el tiquete, NAAD09c en la nota).** La DIAN rechaza si `IssueDate` no es la fecha de la firma. La firma la pone el proveedor al recibir el documento: una venta sin internet que se sincroniza al día siguiente quedaría firmada con otra fecha. Es una pregunta para el proveedor (¿con qué fecha firma?) y puede obligar a pasar esos documentos por contingencia.
10. **Código interno, esquema 999.** §16.9 lo admite, pero la tabla de la nota (NAAZ12) y la estructura común de §8.1 (DEAZ13) dicen que se rechaza una codificación distinta de UNSPSC o GTIN. Si la DIAN aplica la tabla, se rechazaría toda línea sin código de barras. Es la pregunta más importante para un minimercado: frutas, verduras y productos a granel no tienen GTIN.
11. **Correo del emisor (DEAJ71).** La validación del tiquete lo marca como rechazo si no se informa; aquí es opcional. En la nota es solo notificación.
12. **Beneficios del comprador (DEPD11 a DEPD14).** La validación los marca como obligatorios y la tabla como 0..1. No se envían.

## 4. Pruebas

`pos-ticket.spec.ts`, con un tiquete de minimercado (gaseosa con IVA 19 % y GTIN, arroz excluido, café con IVA 5 % y descuento, dos bolsas):

- **Coherencia con el anexo:** con `@xmldom/xmldom` y `xpath` (solo en pruebas) se leen del XML los campos del CUDE con las XPath de §14.1.4, se recalcula el SHA-384 con OpenSSL y debe dar `cbc:UUID`. El texto del QR se compara con los campos de §14.3 leídos del mismo XML.
- Encabezado, orden de los elementos, extensiones, emisor, consumidor final, comprador con NIT, agrupación de tributos, líneas, escape de `&` y `<`, determinismo y secretos.
- Bolsas: la base imponible cumple DEAU04 con las dos lecturas del anexo.
- El límite de `round()`: $72 con IVA 19 % incluido se rechaza aunque el motor lo calcule bien.
- Tarifas con los 4 decimales del motor, `null` tratado como ausente y secretos que faltan.
- Rechazos: cada regla de la tabla de validaciones, tributos no soportados, comprador alfanumérico, consumidor final escrito como comprador, numeración, medio de pago, caracteres de control y montos como `number`.

## 5. XML de la nota de ajuste (`buildPosAdjustmentNote`)

Hecho el 28 dic 2026. Es la forma de corregir o anular un tiquete ya emitido: los documentos fiscales no se editan (regla 2).

```ts
buildPosAdjustmentNote(doc: PosAdjustmentNoteDocument, { softwarePin, cudeKey }) → { xml, cude, qrText }
```

Funciona igual que `buildPosTicket`: calcula lo que no puede contradecirse, valida el resto y sale sin firmar. Las dos funciones comparten las partes del XML (`pos-ubl-parts.ts`) y la validación de montos (`checkAmounts`). Las reglas de montos son las mismas del §2; en el anexo cambian de prefijo (DEAX07 → NAAX07, DEAV06 → NAAV06…). También hereda el límite de `round()` descrito allí.

### Diferencias con el tiquete

| Parte               | En la nota                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encabezado          | raíz `CreditNote`, `CustomizationID` 20, `CreditNoteTypeCode` 94, `ProfileID` «DIAN 2.1: Nota de ajuste crédito al documento equivalente»                         |
| Extensiones         | solo `DianExtensions` y el lugar de la firma. Sin resolución (`InvoiceControl`), sin `FabricanteSoftware` y sin `PuntoVenta`                                      |
| Numeración          | prefijo y consecutivo propios. La librería no valida rango ni vigencia, porque el XML no los lleva                                                                |
| Concepto            | `DiscrepancyResponse`: 1 devolución parcial, 2 anulación, 3 rebaja o descuento, 4 ajuste de precio, 5 otros (§16.6), con una explicación de 20 a 5000 caracteres  |
| Tiquete corregido   | `BillingReference/InvoiceDocumentReference`: número, CUDE, fecha y tipo 20. La fecha del tiquete no puede ser posterior a la de la nota (NABG06)                  |
| Adquiriente         | lleva `TaxLevelCode` (NAAK26): obligatorio si el comprador se identifica con NIT; `R-99-PN` para el consumidor final y para quien se identifica sin NIT           |
| Líneas              | `CreditNoteLine` con `CreditedQuantity`, en valores positivos. El XSD pone los tributos **antes** del descuento, al revés que en `InvoiceLine`                    |
| Línea en valor cero | exige `referencePrice`, el valor comercial (`PricingReference`, NAAW01 y NAAW03). Pasa con un regalo o con una bolsa sin precio. En las demás líneas no se admite |

### Decisiones

Aprobadas el 28 dic 2026: las decisiones 1 y 4, la URL del QR (punto 1 de las ambigüedades) y el valor por defecto de `TaxLevelCode` (tabla anterior).

1. **Solo la nota de tipo crédito (94).** Cubre devolución, anulación, rebaja y ajuste de precio hacia abajo. La de tipo débito (`DebitNote`, 93, §8.12.2) aumenta el valor de una venta; un minimercado puede hacer otra venta. Se construye si aparece el caso.
2. **La nota es por diferencias.** Las líneas llevan lo que se devuelve o se rebaja, no el tiquete corregido.
3. **La hora no se compara, solo la fecha.** El tiquete pudo salir de otra caja con el reloj unos minutos adelantado.
4. **La explicación de menos de 20 caracteres se rechaza.** El anexo da la longitud pero no una regla de rechazo. Se exige porque la escribe una persona y se puede corregir en el momento. La pantalla puede ofrecer textos completos por concepto.

### Lo que le toca al flujo de devolución

La librería no conoce el tiquete original, solo su referencia. Quien la llame debe comprobar:

- que el adquiriente es el mismo del tiquete (NABG01);
- que una anulación (concepto 2) cubre el tiquete completo: la librería no puede detectar una parcial;
- que la suma de las notas no supera el tiquete, en cantidades y en valor, y que un tiquete anulado no recibe otra nota;
- que cada caja numera sus notas sin coordinarse con las demás (regla 6). `NumberingRange` exige hoy resolución y vigencia, que el XML de la nota no lleva: §15.1 habla de «la numeración establecida por el facturador» para las notas, lo que apunta a que no se autoriza; falta confirmarlo con el proveedor;
- qué hacer si el tiquete original todavía no se ha transmitido: NABG04 rechaza la nota si el CUDE referenciado no existe en la DIAN. La cola debe transmitir primero el tiquete.

### Ambigüedades del anexo

1. **URL del QR (NAAB36).** La tabla pide en `sts:QRCode` la URL con el CUDE «del documento referenciado», y da una XPath que no existe en una nota (`creditnoteDocumentReference`). La validación (§10.12.1) solo exige que el QR esté informado. Se sigue la tabla: la URL apunta al tiquete, y el QR impreso lleva esa misma URL (§14.3) con el CUDE de la nota en su campo. Si el proveedor confirma que debe apuntar a la nota, cambia una línea.
2. **Identificación del adquiriente (NAAK25).** La tabla dice que se rechaza si el tipo no es 31 (NIT), lo que impediría hacerle una nota al consumidor final. La regla de validación solo comprueba el DV cuando el tipo es 31. Se sigue la regla de validación.
3. **Dirección fiscal del adquiriente (NAAK28).** La tabla la pide si el adquiriente es responsable; la validación no la incluye. No se envía.
4. **`ProfileID`.** Trae un espacio sobrante, al final en la tabla y al inicio en la validación. Se toma por errata. El mensaje de error escribe «credito» sin tilde; se usa «crédito», como en la regla.
5. **`CustomizationID` en `BillingReference` (NABG01).** Menciona un código 21 que no está en §16.4.2. Se usa 20.
6. **Tributo del emisor (NAAJ40).** En la nota es rechazo; en el tiquete (DEAJ40), notificación. Una tienda no responsable de IVA que informa ZZ podría vender y no poder hacer notas. ZZ está en la lista de §16.5.5, así que debería pasar: se prueba en habilitación.
7. **Longitudes mínimas.** La tabla da mínimos para la descripción del ítem (5), el nombre del adquiriente (5) y el motivo del descuento (10), sin regla de rechazo. No se exigen: «Pan» es un nombre válido y nadie lo corrige en la caja. En la explicación y las notas sí (decisión 4).
8. **`sts:InvoiceSource`.** Las reglas NAAB14 a NAAB17 lo llaman `sts:CreditNoteSource`; la tabla, `InvoiceSource`. Se sigue la tabla; son notificaciones.

### Pruebas

`pos-adjustment-note.spec.ts`:

- **Ejemplo oficial:** una nota completa con los datos de §14.1.5 da el hash publicado en el anexo.
- El CUDE recalculado desde el XML con las XPath de §14.1.6 y OpenSSL.
- La referencia de la nota coincide, campo por campo, con el XML del tiquete que corrige.
- Bolsas: la base imponible cumple NAAU04 con las dos lecturas del anexo.
- Encabezado, orden de elementos, extensiones, consumidor final y comprador con NIT, precio de referencia, QR, determinismo y secretos.
- Rechazos: tiquete ausente o posterior, CUDE mal formado, concepto, explicación corta, numeración, línea en cero, línea sin código, montos y secretos.

**Validación contra el esquema.** El 28 dic 2026 se validaron con `xmllint` y el XSD oficial de UBL 2.1 (OASIS) dos notas y dos tiquetes, con un elemento de relleno en el lugar de la firma: los cuatro son válidos. Fue una comprobación manual; el XSD no está en el repositorio.

## 6. XML de la factura electrónica (`buildElectronicInvoice`)

Hecho el 28 dic 2026. El cliente siempre puede pedir factura en vez de tiquete, así que la caja debe emitir los dos documentos. La función trabaja sin red, pero **falta saber si una factura hecha sin red es válida** (ver «Pregunta que bloquea la factura sin red»).

```ts
buildElectronicInvoice(doc: ElectronicInvoiceDocument, { softwarePin, technicalKey }) → { xml, cufe, qrText }
```

Fuente: Anexo Técnico de factura electrónica de venta **v1.9** (Resolución DIAN 000165 de 2023) y las tablas de la caja de herramientas de la DIAN (V1.9 – v2026-2). En esta sección, «§» y las reglas `F…` son de ese anexo.

Funciona igual que `buildPosTicket` y comparte con él las partes del XML (`pos-ubl-parts.ts`) y la validación de montos (`checkAmounts`). Las reglas de montos son las del §2 con otro prefijo (DEAX07 → FAX07, DEAV06 → FAV06…), incluido el límite de `round()`.

### Diferencias con el tiquete

| Parte               | En la factura                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encabezado          | `ProfileID` «DIAN 2.1: Factura Electrónica de Venta», `CustomizationID` 10, `InvoiceTypeCode` 01                                                        |
| Código único        | CUFE (`CUFE-SHA384`): la fórmula del CUDE con la **clave técnica del rango** en vez del PIN (§11.2). Cada rango nuevo trae otra clave                   |
| Extensiones         | `DianExtensions`, con la resolución, y el lugar de la firma. Sin `FabricanteSoftware` ni `PuntoVenta`                                                   |
| Numeración          | rango de **facturación**, distinto del rango del tiquete                                                                                                |
| Emisor              | correo obligatorio (FAJ71). Admite también las responsabilidades O-48 (IVA) y O-49 (no responsable de IVA)                                              |
| Adquiriente         | agrega `PartyLegalEntity` (FAK42), `TaxLevelCode` y, si se conoce, la dirección fiscal. Correo obligatorio (FAK55). Sin comprador, consumidor final     |
| Documento comprador | colombianos (11, 12, 13, 31, 91): 3 a 15 dígitos sin ceros a la izquierda. De extranjeros (21, 22, 41, 42, 47, 48, 50): 3 a 20 letras y dígitos (FAK21) |
| Línea en valor cero | exige `referencePrice`, igual que la nota (FAW01, FAW03)                                                                                                |
| QR                  | los mismos campos, con la etiqueta «CUFE:» (§11.7). Tamaño mínimo impreso: 2 cm                                                                         |

### Decisiones

Aprobadas el 28 dic 2026:

1. **Solo de contado.** El anexo admite crédito (`PaymentMeans/ID` 2 con fecha de vencimiento, FAN04). Se agrega con los fiados, en la fase 2.
2. **Sin correo no hay factura a un comprador identificado.** La validación rechaza la factura (FAK55); la tabla de §6.1 habla de notificación. Se sigue la más estricta porque la caja puede pedir el correo en el momento, y un rechazo llegaría con el cliente ya ido. Quien no quiera dar su correo recibe un tiquete.
3. **Las bolsas no informan unidades en la línea.** FAU04 suma la `TaxableAmount` del primer tributo de cada línea. Si la línea de bolsas informa ahí sus unidades, la DIAN las suma como pesos y la base no cuadra. Los ejemplos oficiales con tributos por unidad (bolsas, IBUA, licores, plásticos) omiten ese dato en la línea, y su ausencia es solo una notificación (FAX05). En el resumen sí va: FAS05 lo exige y FAS07 lo usa.
4. **Con NIT y sin responsabilidades, no se informa `TaxLevelCode`.** Es una notificación (FAK26). No se supone R-99-PN, porque podría ser falso. Sin NIT, R-99-PN.

### Pregunta que bloquea la factura sin red

Para una falla del facturador, el anexo (§12.1, tipo 03) pide lo mismo que en el tiquete: factura de talonario o papel, una carta firmada a la DIAN y transcripción en las 48 horas siguientes. Y agrega una diferencia: esa transcripción no lleva CUFE con la clave técnica, sino **CUDE con el PIN** (§11.4). El tipo 04 solo cubre fallas de la DIAN.

Si la DIAN exige el tipo 03 para una caja sin internet, el número y el CUFE impresos en una factura tipo 01 no servirían. Es la misma duda del tiquete (`docs/proveedor-fiscal/evaluacion.md` §4). Hasta tener respuesta del proveedor y del asesor, **el flujo de venta no debe habilitar la factura sin red**; el tiquete sigue igual.

### Lo que le toca al flujo de venta

- **Dos rangos por caja:** uno para tiquetes y otro para facturas, cada uno con su resolución (regla 6).
- **Dos secretos por caja:** el PIN y la clave técnica del rango de facturación, cifrados en la base local (regla 13). La clave cambia cada vez que se asigna un rango.
- **La ficha del cliente** guarda tipo y número de documento, nombre, tipo de persona, correo y, si las da, responsabilidades y dirección.

### Ambigüedades del anexo

1. **FAU04.** El texto de la validación (§8.2) suma las bases de **todos** los tributos de la línea; la tabla (§6.1) y el validador de la DIAN, solo las del **primero**. Se sigue la tabla: con IVA e ICUI en una misma línea, los ejemplos oficiales cuentan la base una sola vez.
2. **`TaxableAmount` por unidad.** La tabla lo marca 1..1 en la línea y los ejemplos lo omiten (decisión 3).
3. **Fecha de firma (FAD09e).** El mismo problema del tiquete (§3, punto 9): se rechaza si la firma no es del día de la emisión. Una factura hecha sin internet a última hora puede firmarse al día siguiente.
4. **Identificación con letras.** `CompanyID` las admite para extranjeros (FAK21), pero `PartyIdentification/ID` figura como numérico (FAK62). Se envía el mismo valor en los dos.
5. **`ProfileID`.** Trae un espacio inicial que se toma por errata, como en el tiquete.
6. **Consumidor final sin correo (FAK51, FAK55).** La validación los marca como rechazo sin excepción; la tabla dice que el correo es opcional para el consumidor final. Se sigue la tabla y se envía `cac:Contact` vacío, que el validador de la DIAN notifica (IND5) sin rechazar.
7. **Ceros a la izquierda en documentos de extranjeros (FAK21).** La tabla los prohíbe sin excepción. Un pasaporte puede empezar por cero y quitarlo cambiaría el número, así que se acepta.
8. **Descuentos (FBE06, FBE08).** El mensaje de FBE08 rechaza un descuento mayor que el valor total de la factura: una factura de una sola línea con más de la mitad de descuento lo incumpliría. El de FBE06 habla de comparar el descuento con base × porcentaje, pero su texto dice «Sin Validación». No se validan; se prueban en habilitación.
9. **Regalo de un producto gravado (FAX05).** La base debe ser el valor comercial, y el ejemplo oficial cobra IVA sobre ella. La librería admite esa forma, pero no la exige: también acepta impuesto cero. Es una pregunta para el asesor.
10. **Bolsas e ICUI en una misma línea sin IVA.** El primer tributo sería el de bolsas (22) y FAU04 no contaría la base del ICUI. No se espera en un minimercado: las bolsas van en su propia línea.

### Hallazgos que también afectan al tiquete

La revisión de este anexo dejó datos nuevos sobre `buildPosTicket` y `buildPosAdjustmentNote`. Solo el primero cambió su XML.

- **Bolsas (DEAU04).** Los ejemplos oficiales son de la factura, pero la regla está escrita igual. Aplicado también al tiquete y a la nota (§2, «Bolsas»).
- **Tolerancia.** Los dos anexos tienen un apartado, «Holgura en los valores monetarios», que permite un error de ±2.00, y de ±5.00 en el IVA que se aproxima al múltiplo de $10. Con esa holgura, la venta de $72 del §2 pasaría. Pero ni el texto de las reglas ni el validador publicado la aplican: comparan con `round()` sin margen. Se mantiene la validación estricta hasta confirmarlo con el proveedor.
- **Redondeo.** Los anexos piden aproximar al par (`round-half-to-even`), mientras que las reglas usan `round()` y el motor de impuestos aproxima el 5 hacia arriba (`motor-impuestos.md` §7, pregunta 3).
- **Código interno (999).** La tabla 13.3.5 vigente de la factura lo admite. Es un buen indicio para el tiquete (§3, punto 10), no una respuesta.

### Pruebas

`electronic-invoice.spec.ts`:

- **Ejemplo oficial:** una factura completa con los datos de §11.2.1 da el CUFE publicado en el anexo.
- El CUFE recalculado desde el XML con OpenSSL, y la base imponible comprobada con la fórmula literal de FAU04.
- Encabezado, orden de elementos, extensiones, comprador con NIT, consumidor final, pasaporte con letras, precio de referencia, QR, determinismo y secretos.
- Rechazos: correos, identificación, numeración, línea en cero, totales, pagos y secretos.

**Validación externa (manual, 28 dic 2026; los archivos de la DIAN no están en el repositorio).** Dos facturas, con un elemento de relleno en el lugar de la firma:

- **Esquema:** válidas con `xmllint` contra el `UBL-Invoice-2.1.xsd` de la caja de herramientas.
- **Validador (Schematron) de la DIAN:** es de 2019, anterior al anexo 1.9, así que no reemplaza la habilitación. Detectó el problema de las bolsas, ya corregido. En la factura de prueba quedan estos avisos, que no son errores nuestros:
  - falta la firma, que la pone el proveedor;
  - no conoce el `ProfileID` de la versión 1.9 ni la responsabilidad O-48, que sí están en el anexo y las tablas vigentes;
  - notifica el código 1 del precio de referencia, que la tabla 13.3.10 vigente trae así.
