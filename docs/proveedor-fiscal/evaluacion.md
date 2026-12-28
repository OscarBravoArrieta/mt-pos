# Evaluación de proveedores fiscales (uso interno)

No se envía a los proveedores. Acompaña a [cuestionario.md](cuestionario.md), que es el texto para enviar, y a [asesor-tributario.md](asesor-tributario.md). Candidatos y criterios de partida en `docs/arquitectura.md` §4.

Estado: cuestionario preparado el 28 dic 2026; sin enviar. El criterio de descarte, el orden de peso (§3) y los volúmenes de la pregunta 3.1 se aprobaron ese día.

## 1. Cómo usarlo

1. Completar los campos entre corchetes del cuestionario. Los volúmenes de la pregunta 3.1 son supuestos nuestros: no hay cifras de las tiendas del piloto.
2. Enviar el mismo texto a Bilidox, Habbiles y The Factory HKA. Enviar las preguntas del asesor al mismo tiempo: varias se cruzan (§4).
3. Descartar con la parte 1. Pedir la demostración solo a quien la pase.
4. Anotar cada respuesta en la tabla del §3 con su evidencia. Vale más un XML aceptado por la DIAN que un «sí» por correo.
5. Registrar la elección en `docs/arquitectura.md` §8, y lo que se aclare del anexo en `docs/specs/fiscal.md`.

**Secretos.** Si un proveedor manda un PIN, una clave o una credencial de pruebas, va al secret manager. Nunca a este documento, al repositorio ni a un log (regla 13).

## 2. Qué cambia en el diseño según la respuesta

### Requisitos indispensables

| Pregunta                   | Respuesta que necesitamos                                    | Si la respuesta es otra                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.1 Habilitación           | Figura en el listado de la DIAN con esa razón social         | Se descarta                                                                                                                                                                                                        |
| 1.2 Documentos             | a, b, c y d en producción                                    | Sin tiquete, nota de ajuste o factura se descarta: el MVP los exige                                                                                                                                                |
| 1.3 CUDE propio            | Lo transmite sin cambiarlo; ideal, recibe nuestro XML        | Si lo recalcula distinto, el tiquete impreso no coincide con el de la DIAN: se descarta. Si solo recibe datos, el adaptador de `FiscalGateway` los traduce y compara los CUDE antes de dar el envío por bueno      |
| 1.4 Secreto                | Lo entrega para cada caja                                    | Sin el secreto no hay CUDE sin red: se descarta, salvo que nuestro software se registre como propio del comercio (hoy no es el modelo elegido). Si es la clave técnica, se pasa en `cudeKey` y no cambia el código |
| 1.5 Venta del día anterior | La DIAN la acepta como tiquete normal                        | Si no, toda venta que cruce la medianoche sin transmitirse va por contingencia: la caja no lo sabe al imprimir y hay que diseñarlo (§4)                                                                            |
| 1.6 Contingencia 07        | Soportada por API, con la misma numeración y el CUDE impreso | Con numeración aparte, cada caja necesita un segundo rango y saber que está sin red antes de numerar. Si el CUDE cambia, el tiquete de contingencia no debe imprimir CUDE ni QR                                    |
| 1.7 Ambiente de pruebas    | Antes del contrato, con tiquete y nota                       | Sin él no se puede cerrar la prueba de concepto fiscal                                                                                                                                                             |

### Reglas de la DIAN

La respuesta depende de la DIAN y no del proveedor: si dos se contradicen, decide el ambiente de habilitación. Que un proveedor responda con un XML aceptado es buena señal de su experiencia con el tiquete POS.

| Pregunta           | Qué hace hoy el código                                         | Si la respuesta es otra                                                                                                                          |
| ------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2.1 Código 999     | Lo usa en los productos sin GTIN                               | Hay que clasificar esos productos con UNSPSC: dato nuevo en el catálogo, migración expand y pantalla en app-admin                                |
| 2.2 Redondeo       | Rechaza la venta de $72 antes de imprimir                      | Si la DIAN tolera un centavo, se relaja la validación. Si no, el flujo de venta debe ajustar la base o el IVA (`motor-impuestos.md`, pregunta 3) |
| 2.3 Bolsas         | No suma las unidades a la base (DEAU04)                        | Cambia la validación y el valor de la base imponible en `fiscal-co`                                                                              |
| 2.4 Estructura     | Sin prefijo, dentro de `PuntoVenta`, con tilde                 | Cambios puntuales en `pos-ticket.ts`. Si el correo es obligatorio, se exige al registrar el comercio                                             |
| 2.5 QR             | «CUDE:»; la nota apunta al tiquete                             | Una línea en cada caso                                                                                                                           |
| 2.6 Comprador      | Número de 1 a 13 dígitos                                       | Cambia la validación y la pantalla de cliente                                                                                                    |
| 2.7 Nota de ajuste | Numeración propia; `NumberingRange` pide resolución y vigencia | Si la define el comercio, esas columnas deben admitir nulo para las notas. Si la nota debe esperar al tiquete, la cola respeta ese orden         |

### API y operación

| Pregunta         | Qué necesitamos                                           | Por qué                                                                 |
| ---------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| 2.8 Credenciales | Una por comercio, o una nuestra con el comercio explícito | Se guardan cifradas o como referencia al secret manager (regla 13)      |
| 2.9 Repetidos    | Idempotencia por número o CUDE                            | El backend reintenta. Sin ella, hay que consultar antes de cada reenvío |
| 2.10 Estado      | Webhook firmado; si no, consulta                          | Actualiza `FiscalDocument.status` y la alerta de las 48 horas           |
| 2.11 Rechazos    | Reenvío con el mismo número                               | Define la bandeja de errores. Los documentos no se editan (regla 2)     |
| 2.12 Volumen     | Sin exigir orden entre cajas; lotes o un límite alto      | Los consecutivos son por terminal y no se coordinan (regla 6)           |
| 2.13 Caída DIAN  | Lo maneja el proveedor sin cambiar el CUDE                | El tiquete ya está impreso                                              |
| 2.14 Alta        | Casi todo por API                                         | La meta del MVP es dejar un cliente operando en un día                  |
| 2.15 Certificado | Lo custodia el proveedor                                  | Se eligió este modelo para no guardar certificados de los comercios     |

## 3. Comparación

Marcar **C** (cumple), **P** (cumple en parte), **N** (no cumple) o **?** (sin respuesta), con la evidencia. Una **N** en la parte 1 descarta al proveedor.

| Criterio                            | Bilidox | Habbiles | The Factory HKA |
| ----------------------------------- | ------- | -------- | --------------- |
| **Fecha de envío / respuesta**      |         |          |                 |
| 1.1 Habilitación vigente            |         |          |                 |
| 1.2 Tiquete, nota, factura y notas  |         |          |                 |
| 1.3 Conserva nuestro CUDE           |         |          |                 |
| 1.4 Entrega el secreto por caja     |         |          |                 |
| 1.5 Venta del día anterior          |         |          |                 |
| 1.6 Contingencia 07                 |         |          |                 |
| 1.7 Ambiente de pruebas             |         |          |                 |
| 2.1 a 2.7 Conoce las reglas del POS |         |          |                 |
| 2.8 a 2.10 API, repetidos y estado  |         |          |                 |
| 2.11 a 2.13 Rechazos y caídas       |         |          |                 |
| 2.14 Alta de comercios por API      |         |          |                 |
| 2.15 Certificado incluido           |         |          |                 |
| 2.17 Seguridad y datos personales   |         |          |                 |
| 3.1 Precio con 150.000 documentos   |         |          |                 |
| 3.2 a 3.4 Otros costos y contrato   |         |          |                 |
| 3.5 y 3.6 Disponibilidad y soporte  |         |          |                 |
| 3.7 y 3.8 Conservación y salida     |         |          |                 |
| Demostración: casos superados de 9  |         |          |                 |

Entre los que pasen la parte 1 este es el orden de peso: demostración, contingencia, alta de comercios, precio.

## 4. Riesgo que hay que resolver primero: la contingencia

`docs/arquitectura.md` §4 trata toda caída de internet como contingencia, con tiquete impreso con CUDE y QR. Al preparar estas preguntas se encontró que el anexo (§15, Suplemento C) no describe eso:

- **Tipo 07, falla del emisor (§15.1).** Durante la falla se expide un documento **físico**, y después se transcribe a uno electrónico. Pide además una **carta firmada por el representante legal** a la DIAN para declarar el inconveniente o su superación.
- **Tipo 08, falla de la DIAN (§15.2).** Mantiene prefijo y número, pero solo aplica cuando el servicio de la DIAN responde con error. No cubre a una tienda sin internet.
- **Las notas de ajuste no tienen contingencia** y usan la numeración que establece el facturador. Una devolución sin internet solo se transmite al volver la red.
- **La factura electrónica tiene el mismo problema** (tipo 03, §12.1 de su anexo), y su transcripción lleva CUDE en vez de CUFE. Hasta tener respuesta, la caja no debe emitir facturas sin red (`docs/specs/fiscal.md` §6).

Pedir una carta por cada corte de internet de cada tienda no es viable. Por eso la pregunta clave es si una venta sin red puede transmitirse después como tiquete normal:

| Si la DIAN…                                 | Entonces                                                                                                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| la acepta aunque pase la medianoche         | La caja no necesita distinguir contingencia. Es el mejor caso                                                         |
| la acepta solo si se transmite el mismo día | Contingencia solo para lo que cruce la medianoche. Hay que definir qué pasa con el tiquete ya impreso                 |
| exige contingencia para toda venta sin red  | Hay que rediseñar el flujo sin red de `arquitectura.md` §4: numeración, contenido del tiquete y declaración a la DIAN |

Se cruza con las preguntas 1 a 5 del asesor y las 1.5 y 1.6 del cuestionario. No se cambia el diseño hasta tener las respuestas.
