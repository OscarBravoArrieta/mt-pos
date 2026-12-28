# Prueba de concepto fiscal: resultados

Criterio (`docs/arquitectura.md` §8): **emitir un tiquete POS electrónico y una factura a través del proveedor elegido, en el ambiente de habilitación de la DIAN, incluido un documento en contingencia transmitido después.**

**Estado: paso 1 superado (7 de diciembre de 2026) y paso 2a hecho (28 de diciembre de 2026). El paso 2b y el 3 esperan al proveedor tecnológico.**

| Paso | Qué cubre                                                                   | Necesita                          | Estado    |
| ---- | --------------------------------------------------------------------------- | --------------------------------- | --------- |
| 1    | CUDE, huella del software y URL del QR, calculados en la caja sin red       | El anexo técnico de la DIAN       | Superado  |
| 2a   | XML UBL del tiquete POS y texto completo del QR                             | El anexo técnico de la DIAN       | Hecho     |
| 2b   | `FiscalGateway` contra el proveedor                                         | Proveedor elegido y su ambiente   | Pendiente |
| 3    | Tiquete y factura en habilitación; un documento en contingencia transmitido | Proveedor, rango y PIN de pruebas | Pendiente |

## 1. Fuente normativa

- Anexo Técnico de documento equivalente electrónico v1.0, Resolución DIAN 000165 de 2023 ([PDF de la DIAN](https://www.dian.gov.co/impuestos/factura-electronica/Documents/Anexo-Tecnico-Documento-Equivalente-Electronico-V1-0-final.pdf)):
  - §14.1.3 y §14.1.4: fórmula del CUDE y XPath de cada campo;
  - §14.1.5: ejemplo con hash;
  - §14.3 y §14.4: QR y sus URL;
  - §14.5: huella del software;
  - §16.1.1: ambientes;
  - §8.2: reglas del tiquete POS, incluido el consumidor final `222222222222`.
- La compilación de la Resolución 000227 de 2025 (Anexo T5.2) trae la misma fórmula.

```text
CUDE = SHA-384(NumFac + FecFac + HorFac + ValFac + "01" + ValIva + "04" + ValInc
               + "03" + ValIca + ValTot + NitOFE + NumAdq + Software-PIN + TipoAmbiente)
```

## 2. Lo que se construyó

**`libs/shared/fiscal-co`** (`platform:agnostic`): da el mismo resultado en la caja y en el backend.

- `computeCude(documento, secreto)` valida cada campo y falla con `FiscalError`.
  - Los mensajes de error no incluyen el secreto ni la identificación del comprador.
  - Los tres tributos (IVA, INC, ICA) son obligatorios: olvidar uno no se confunde con una venta exenta.
- `FiscalSecret`: el PIN va en un objeto aparte de los datos del documento. Al serializarlo o convertirlo en texto sale `[REDACTED]`, así no termina en un evento de sync ni en un log.
  - La cadena que entra al hash (`buildCudeSeed`) no se exporta desde la librería, porque contiene el secreto.
- `computeSoftwareSecurityCode`: `SHA-384(Id Software + Pin + NroDocumento)`.
- `dianQrUrl`: URL de consulta del documento, en habilitación o en producción.
- `toColombiaIssueDateTime`: fecha y hora fiscal en UTC-5, a partir de un instante que recibe como parámetro (el código no lee el reloj).
- Hash con `@noble/hashes` 2.4.0. Se fijó esa versión porque la 2.5.0 salió el 6 de diciembre de 2026, un día antes. La librería es JavaScript puro: no depende de `node:crypto` ni de Web Crypto, que es asíncrona.

## 3. Resultados

**16 pruebas de 16.**

- El ejemplo oficial del anexo (§14.1.5) se reproduce byte a byte: la cadena y el hash `907e4444…7681168`.
- Hay casos propios para:
  - un tiquete POS con IVA y consumidor final;
  - el impuesto al consumo (04) a fin de día;
  - los tres tributos distintos de cero, para fijar el orden 01, 04, 03.
- Todos se contrastan con el SHA-384 de OpenSSL (Node).
- Las validaciones rechazan:
  - montos con separadores de miles, signo, más de dos decimales o ceros a la izquierda, y montos que llegan como `number`;
  - fechas imposibles y horas sin `-05:00`;
  - NIT con puntos o con guion (un dígito de verificación pegado sin guion no se puede detectar);
  - un comprador que no sea numérico de 1 a 13 dígitos (§8.2);
  - un ambiente desconocido. Sin esa validación, el CUDE saldría sin el último carácter y el rechazo llegaría al transmitir.
- El módulo compila en modo estricto y se empaqueta para navegador sin `crypto` de Node. En un paquete CommonJS para Node da el mismo hash oficial.

## 4. Hallazgos

1. **El anexo es ambiguo sobre el secreto del CUDE del POS.**
   - La fórmula (§14.1.3) usa el **PIN del software**.
   - §14.2 se titula "Localización de la clave técnica (Documento equivalente POS)" y dice que la DIAN recupera "el rango autorizado y la clave técnica" para "aplicar el algoritmo de cálculo del CUDE".
   - Se implementó la fórmula tal como está escrita. Hay que confirmarlo con el proveedor y en habilitación: si la DIAN valida con la clave técnica, solo cambia el secreto que entra al hash.
2. **Calcular el CUDE sin red exige tener el secreto en la caja.**
   - El PIN (o la clave técnica) tiene que estar en cada terminal: cifrado en SQLCipher y nunca en logs ni en eventos de sync (regla 13).
   - Si integramos un proveedor tecnológico, el software registrado ante la DIAN suele ser el del proveedor y el PIN es suyo. Por eso la pregunta "¿acepta el CUDE calculado en la caja?" se vuelve más concreta: **¿nos entrega el PIN o la clave técnica para cada caja, o registra nuestro software como propio del comercio?**
3. **El anexo dice "decimales truncados", pero el código rechaza en vez de truncar.**
   - El motor de impuestos siempre entrega dos decimales. Un valor con más indica un error aguas arriba y no debe llegar al XML.
   - Ojo: la DIAN trunca al recalcular, así que truncar también daría un CUDE válido. Se rechaza para detectar el error, no porque truncar falle.
4. **El comprador debe ser numérico de 1 a 13 dígitos** (`CompanyID`, tipo N, §8.2). Un pasaporte alfanumérico se rechaza en la caja, antes de imprimir; si no, el rechazo llegaría al transmitir, con el cliente ya ido. Cómo se identifica a un comprador extranjero queda como pregunta para el proveedor.
5. **La hora fiscal se fija en `-05:00`.** Colombia no tiene horario de verano, y el anexo exige la hora de Colombia (§8.2, `IssueTime`). La caja ya bloquea la venta si su reloj difiere del servidor en más de 5 minutos (`specs/protocolo-sync.md`, «Reloj»).
6. **La contingencia del anexo no es la que supone el diseño (28 dic 2026).** Para una falla del emisor (tipo 07, §15.1) pide un documento físico, transcribirlo después y una carta del representante legal a la DIAN. Hay que saber si una venta sin internet puede transmitirse después como tiquete normal. Detalle y consecuencias en `docs/proveedor-fiscal/evaluacion.md` §4.

## 5. Revisión fiscal (revisor-fiscal)

- **Confirmado contra el anexo:**
  - el orden 01, 04, 03;
  - los ambientes 1 y 2;
  - `CUDE-SHA384`;
  - las URL del QR;
  - la huella del software;
  - el ejemplo oficial.
- Ningún archivo menciona al proveedor (regla 9) ni trae tarifas (regla 10).
- **Corregido:**
  - el ambiente desconocido;
  - el secreto separado y redactado;
  - `buildCudeSeed` fuera de la API;
  - el comprador limitado a N 1-13;
  - los montos que llegan como `number`;
  - los tributos obligatorios;
  - la identificación del comprador fuera de los mensajes;
  - el error de fecha como `FiscalError`;
  - el número del documento validado igual en el CUDE y en la huella.
  - También hay pruebas nuevas: los tres tributos, el contraste con OpenSSL en todos los casos y los errores de la huella.
- **Sin cambio:** un NIT con dígito de verificación pegado sin guion no se puede detectar sin recibir el DV aparte. Se valida cuando el NIT del emisor se configure en el alta del comercio.

## 6. Pendiente

Las preguntas de esta lista están reunidas, listas para enviar, en `docs/proveedor-fiscal/`: `cuestionario.md` (proveedores), `asesor-tributario.md` y `evaluacion.md` (interno: qué cambia según cada respuesta y tabla para comparar).

- [ ] **Al proveedor:** si el CUDE del POS va con el PIN del software o con la clave técnica (hallazgo 1), y quién es dueño de ese secreto (hallazgo 2). Se suma a las preguntas de `arquitectura.md` §4.
- [ ] **Al proveedor:** cómo se identifica a un comprador extranjero en el tiquete POS (hallazgo 4), y si el PIN tiene un formato fijo.
- [ ] **Al asesor tributario:** la numeración en contingencia (sigue abierta).
- [x] **Paso 2a** (28 dic 2026): XML UBL del tiquete POS (`buildPosTicket`) con `cbc:UUID` y `@schemeName = CUDE-SHA384`, y el contenido completo del QR (§14.3). Diseño, validaciones y ambigüedades del anexo en `docs/specs/fiscal.md`.
- [ ] **Al proveedor y en habilitación:** las ambigüedades del XML (`docs/specs/fiscal.md` §3): namespace y forma de `FabricanteSoftware` e `InformacionCajaVenta` (la tabla se contradice sobre `PuntoVenta`), etiqueta «CUDE:» del QR, literales con tilde, DEAV06 sin descuento y la línea de bolsas sin `TaxableAmount` (DEAX05).
- [ ] **Al proveedor y en habilitación:** cómo aplica la DIAN `round()` en DEAX07 y DEAS07. Un impuesto bien redondeado puede rechazarse ($72 con IVA 19 % incluido); antes de conectar el XML a la venta hay que decidir qué hace la caja en ese caso (`docs/specs/fiscal.md` §2).
- [x] **Factura electrónica** (28 dic 2026): XML y CUFE (`buildElectronicInvoice`), según el anexo de factura v1.9; reproduce el ejemplo oficial de §11.2.1. Diseño, decisiones y hallazgos en `docs/specs/fiscal.md` §6.
- [ ] **Al proveedor y al asesor:** si una factura emitida sin red vale como tipo 01 o debe ir por contingencia (tipo 03). Bloquea la factura sin red (`docs/specs/fiscal.md` §6).
- [ ] **Al proveedor:** si la DIAN aplica la holgura de ±2.00 que declaran los dos anexos (`docs/specs/fiscal.md` §6).
- [ ] **Paso 2b:** `FiscalGateway` contra el proveedor elegido.
- [ ] **Tributos pendientes en el XML:** ICA (03), IBUA (34) y retenciones; y la columna `Tax.dianCode` con el flujo de venta.
- [ ] **Almacén del secreto en la caja:** columna cifrada en la base local. Lo sincroniza el backend desde el secret manager, nunca desde la interfaz.
- [x] **Nota de ajuste** (28 dic 2026): XML de la nota de tipo crédito (`buildPosAdjustmentNote`); reproduce el ejemplo oficial de §14.1.5. Diseño y pendientes del flujo de devolución en `docs/specs/fiscal.md` §5.
- [ ] **Al proveedor:** en la nota, a qué documento apunta la URL del QR (NAAB36) y si su numeración necesita autorización de la DIAN (`docs/specs/fiscal.md` §5).
- [ ] **Al proveedor:** si la DIAN acepta el código interno (esquema 999) en productos sin código de barras (`docs/specs/fiscal.md` §3, punto 10).
- [ ] **Al proveedor:** con qué fecha firma. La DIAN rechaza un documento cuya fecha de emisión no es la de la firma (DEAD09e, NAAD09c), y una venta sin internet puede firmarse al día siguiente (`docs/specs/fiscal.md` §3).
