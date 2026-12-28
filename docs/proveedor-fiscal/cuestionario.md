# Cuestionario técnico para proveedores tecnológicos

**Empresa que consulta:** [nombre] · **Contacto:** [nombre, correo, teléfono] · **Responder antes del:** [fecha]

## Quiénes somos y qué buscamos

Desarrollamos un software de punto de venta (POS) en la nube para minimercados, tiendas y droguerías en Colombia. Buscamos un proveedor tecnológico habilitado que firme, transmita a la DIAN y conserve los documentos electrónicos de nuestros clientes. Cada comercio es un facturador distinto, con su propio NIT y varias cajas.

**Lo que hace particular nuestro caso: la caja vende sin internet.**

1. La caja calcula los impuestos, arma el XML, calcula el CUDE e imprime el tiquete con su QR en el momento de la venta, haya o no conexión.
2. Cada caja numera con su propio prefijo y rango autorizado.
3. Cuando hay conexión, nuestro servidor les envía el documento. Puede ser segundos después de la venta, o al día siguiente.
4. Ustedes firman, transmiten y nos devuelven la respuesta de la DIAN.

Las referencias «§» y los códigos de regla (como DEAD09e) son del Anexo Técnico de documento equivalente electrónico v1.0, Resolución DIAN 000165 de 2023.

## Cómo responder

- Conteste cada pregunta con **Sí**, **No** o **Depende**, y una explicación corta.
- Si puede, agregue la evidencia: un enlace a la documentación, un XML de ejemplo o la respuesta de la DIAN.
- Si no conoce la respuesta, díganos «No lo sabemos». Nos sirve más que una suposición.
- Empiece por la parte 1. Si alguna respuesta es «No», avísenos antes de seguir con las demás.

## Parte 1. Requisitos indispensables

**1.1 Habilitación.** ¿Con qué razón social y NIT figuran en el listado de proveedores tecnológicos autorizados de la DIAN, y hasta qué fecha está vigente su habilitación?

**1.2 Documentos.** ¿Cuáles de estos documentos emiten hoy en producción por API?

- a) Tiquete POS electrónico (tipo 20).
- b) Nota de ajuste de tipo crédito al tiquete POS (tipo 94).
- c) Factura electrónica de venta.
- d) Notas crédito y débito de la factura.

**1.3 CUDE calculado en la caja.** El CUDE ya está impreso cuando ustedes reciben el documento.

- a) ¿Aceptan el documento con nuestro CUDE y lo transmiten sin cambiarlo?
- b) ¿Reciben el XML UBL que armamos nosotros, o solo datos (por ejemplo, JSON) con los que ustedes arman el XML?
- c) Si ustedes arman el XML, ¿cómo se garantiza que su CUDE sea idéntico al impreso? Si no coincide, ¿rechazan el documento antes de transmitirlo?
- d) ¿Lo mismo aplica al CUFE de la factura electrónica?

**1.4 Secreto para calcular el CUDE.** La fórmula de §14.1.3 usa el PIN del software, pero §14.2 menciona la clave técnica del rango.

- a) ¿Cuál de los dos usan en producción para el tiquete POS?
- b) ¿A nombre de quién queda registrado el software ante la DIAN: de ustedes, nuestro o del comercio?
- c) ¿Nos entregan ese secreto para calcular el CUDE en cada caja sin conexión? ¿Con qué condiciones de custodia?
- d) ¿El secreto es distinto por comercio, o el mismo para todos sus clientes? ¿Cómo se cambia si se ve comprometido?

No incluya ningún PIN ni clave real en sus respuestas.

**1.5 Ventas hechas sin internet.** Un comercio vende a las 8:00 p. m. sin conexión y recibimos el documento a las 7:00 a. m. del día siguiente. Las reglas DEAD09e (tiquete) y NAAD09c (nota) rechazan el documento si la fecha de emisión no es la fecha de firma.

- a) ¿Con qué fecha y hora queda firmado ese documento (`SigningTime`)?
- b) ¿La DIAN lo acepta como tiquete normal (tipo 20), o tiene que ir como contingencia (tipo 07)?
- c) ¿Han transmitido documentos así en producción? ¿Qué respondió la DIAN?
- d) Si el documento se emite y se transmite el mismo día, pero horas después, ¿pasa sin problema?

**1.6 Contingencia por parte del emisor (tipo 07, §15.1).** El anexo pide expedir un documento físico y transmitir después su información, dentro de las 48 horas siguientes a superar el inconveniente.

- a) ¿Lo soportan por API para el tiquete POS? ¿Qué campos cambian frente al tiquete normal?
- b) ¿Qué numeración lleva: la misma autorizada para el tiquete electrónico o un rango de contingencia aparte?
- c) El tiquete ya se entregó impreso con CUDE y QR. ¿Se conserva ese CUDE al transmitir, o cambia por ser otro tipo de documento?
- d) El anexo pide una carta firmada por el representante legal para declarar el inconveniente. En la práctica, ¿se exige por cada caída de internet de una tienda? ¿Ustedes la gestionan?
- e) ¿Y la factura electrónica? Si la caja la emite sin internet, con su CUFE y su QR impresos, ¿se transmite después como factura normal (tipo 01), o tiene que ir como tipo 03 (anexo de factura v1.9, §12.1)?

**1.7 Ambiente de pruebas.** ¿Nos dan acceso a un ambiente de pruebas conectado al de habilitación de la DIAN, antes de firmar contrato? ¿Incluye el tiquete POS y su nota de ajuste?

## Parte 2. Preguntas técnicas

### Reglas de la DIAN en las que el anexo no es claro

**2.1 Productos sin código de barras.** Un minimercado vende frutas, verduras y productos a granel sin GTIN. §16.9 admite el código interno (`schemeID` 999), pero las tablas de §8.1 (DEAZ13) y de la nota (§8.12.1) dicen que se rechaza una codificación distinta de UNSPSC o GTIN.

- a) ¿La DIAN acepta hoy el código 999 en el tiquete POS y en la nota de ajuste?
- b) Si no lo acepta, ¿qué usan sus clientes para esos productos?

**2.2 Redondeo.** Las reglas DEAX07 y DEAS07 comparan con `round()` a pesos enteros. Ejemplo: un producto de $72 con IVA del 19 % incluido da una base de 60.50 y un IVA de 11.50. Al recalcular, 60.50 × 19 % = 11.495. La regla compara 12 con 11. El mismo anexo declara una holgura de ±2.00 en los valores monetarios («Holgura en los valores monetarios»), pero las reglas no la mencionan.

- a) ¿La DIAN rechaza ese documento, lo notifica o lo acepta?
- b) ¿Qué tolerancia aplica de verdad (¿la holgura de ±2.00?), por línea y en el total por tarifa?
- c) ¿Qué ajuste recomiendan cuando el precio al público incluye el IVA?

**2.3 Bolsas plásticas.** El impuesto de bolsas (tributo 22) se cobra por unidad.

- a) ¿Nos comparten un XML aceptado que tenga una línea de bolsas junto a líneas con IVA?
- b) En la línea de bolsas no informamos `TaxableAmount`, como en los ejemplos oficiales de la factura, para que DEAU04 no sume las unidades a la base imponible. En el resumen sí informamos las unidades. ¿La DIAN acepta así el tiquete y la nota de ajuste, aunque sea con notificación (DEAX05, NAAX05)?

**2.4 Estructura del XML del tiquete.** ¿Nos comparten un XML de tiquete POS y uno de nota de ajuste, ya aceptados por la DIAN y con los datos anonimizados? Con ellos resolvemos estas dudas:

- a) Si `FabricanteSoftware`, `PuntoVenta` e `InformacionCajaVenta` llevan prefijo de namespace, y si `InformacionCajaVenta` va dentro de `PuntoVenta` (la tabla se contradice).
- b) Si los literales `UbicaciónCaja` y `CódigoVenta` llevan tilde.
- c) Si el correo del emisor (DEAJ71) y los beneficios del comprador (DEPD11 a DEPD14) son obligatorios.
- d) Si un emisor no responsable de IVA puede informar el tributo ZZ, en el tiquete y en la nota (DEAJ40, NAAJ40).

**2.5 Código QR.**

- a) En el tiquete, ¿la etiqueta del texto es «CUDE:» o «CUFE:»?
- b) En la nota de ajuste, ¿la URL apunta al tiquete corregido o a la propia nota (NAAB36)?

**2.6 Comprador.**

- a) ¿Qué datos exige la DIAN como mínimo cuando el comprador se identifica en el tiquete POS?
- b) ¿Cómo se informa a un extranjero con pasaporte alfanumérico, si el campo es numérico?

**2.7 Nota de ajuste.**

- a) ¿Su numeración necesita autorización de la DIAN, o la define el comercio? ¿Puede haber una numeración por caja?
- b) ¿Se puede hacer una nota a un tiquete de consumidor final?
- c) ¿Qué pasa si la nota llega antes de que la DIAN acepte el tiquete que corrige?

### API y operación

**2.8 API.** ¿Es REST o SOAP? ¿Cómo se autentica? ¿Una sola credencial nuestra sirve para todos los comercios o hay una por comercio? Comparta el enlace a la documentación y la política de cambios de versión.

**2.9 Envíos repetidos.** Si se corta la conexión y enviamos dos veces el mismo documento, ¿se transmite una sola vez? ¿Con qué dato lo identifican? ¿Podemos consultar un documento por su número o su CUDE?

**2.10 Estado de los documentos.** ¿Avisan el resultado por webhook, o hay que consultarlo? ¿Los avisos van firmados y se reintentan? ¿Entregan la respuesta completa de la DIAN, con el código de cada regla?

**2.11 Rechazos.** El cliente ya se fue con su tiquete impreso. Si la DIAN rechaza el documento, ¿se puede corregir y volver a enviar con el mismo número? ¿Y si la corrección cambia el CUDE?

**2.12 Orden y volumen.** ¿Los documentos de una caja deben llegar en orden de consecutivo? Al volver la conexión podemos enviar cientos de documentos juntos: ¿qué límites de peticiones tienen y permiten envío por lotes?

**2.13 Caída de la DIAN (tipo 08, §15.2).** Si el servicio que falla es el de la DIAN, ¿ustedes manejan los reintentos y el cambio a tipo 08? Ese cambio ocurre después de imprimir el tiquete: ¿modifica el CUDE?

**2.14 Alta de comercios.** ¿Qué pasos se pueden hacer por API: registro, set de pruebas, consulta de rangos autorizados y paso a producción? ¿Qué pasos le quedan al comercio en el portal de la DIAN, y cuánto tarda el proceso completo?

**2.15 Certificado de firma.** ¿Quién lo compra, lo guarda y lo renueva? ¿Está incluido en el precio? ¿Qué pasa con los documentos si se vence?

**2.16 Entrega al comprador.** Si el comprador pide el documento por correo, ¿lo envían ustedes? ¿Se puede desactivar para enviarlo nosotros?

**2.17 Seguridad y datos personales.** ¿Dónde se alojan los datos? ¿Qué certificaciones de seguridad tienen vigentes? ¿Cómo aíslan la información de cada comercio y cómo tratan los datos personales de los compradores?

## Parte 3. Condiciones comerciales

**3.1 Precio por volumen.** Un minimercado emite miles de tiquetes al mes. Cotice el precio por documento en estos escenarios:

| Comercios | Documentos al mes por comercio | Documentos al mes en total | Precio por documento |
| --------- | ------------------------------ | -------------------------- | -------------------- |
| 5         | 3.000                          | 15.000                     |                      |
| 50        | 3.000                          | 150.000                    |                      |
| 200       | 3.000                          | 600.000                    |                      |

Son escenarios para comparar precios, no un compromiso de volumen.

**3.2 Qué se cobra.** ¿Se cobran los documentos rechazados, los reenvíos, las notas y las pruebas? ¿Los paquetes se comparten entre comercios? ¿Vencen?

**3.3 Costos fijos.** ¿Hay cargos de activación, mensualidad, certificado, soporte o mínimo de consumo? ¿Por comercio o para toda la cuenta?

**3.4 Modelo de contrato.** ¿Tienen un plan para casas de software? ¿El contrato y la factura son con nosotros o con cada comercio?

**3.5 Disponibilidad.** ¿Qué disponibilidad mensual garantizan por contrato y qué compensación hay si no se cumple? Comparta el historial de los últimos 12 meses.

**3.6 Soporte.** ¿Qué horario y tiempos de respuesta tienen, incluidos noches, domingos y festivos? ¿Hay un contacto técnico durante la integración?

**3.7 Conservación.** ¿Cuánto tiempo guardan el XML firmado y la respuesta de la DIAN? ¿Los podemos descargar en cualquier momento por API?

**3.8 Salida.** Si cambiamos de proveedor, ¿cómo se exportan todos los documentos, en qué plazo y con qué costo? ¿Hay permanencia mínima?

**3.9 Referencias.** ¿Qué otro software POS integra hoy el tiquete electrónico con ustedes? ¿Podemos hablar con ellos?

## Parte 4. Casos para la demostración

Nos gustaría ver estos casos en su ambiente de pruebas, con la respuesta de la DIAN en cada uno. Podemos enviarles antes los XML.

| Caso | Qué se envía                                                                                    | Qué queremos ver                                     |
| ---- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1    | Tiquete a consumidor final, con IVA del 19 %, IVA del 5 % y un producto excluido                | La DIAN lo acepta con el mismo CUDE que calculamos   |
| 2    | Tiquete con un producto a granel sin código de barras (código interno 999) y una bolsa plástica | Si se acepta, y con qué notificaciones               |
| 3    | Tiquete con un producto de $72 e IVA del 19 % incluido                                          | Cómo se aplica la regla de redondeo                  |
| 4    | Tiquete emitido el día anterior sin conexión                                                    | Con qué fecha se firma y qué responde la DIAN        |
| 5    | El mismo tiquete por contingencia (tipo 07)                                                     | Numeración, CUDE y campos adicionales                |
| 6    | Nota de ajuste por devolución parcial del caso 1                                                | La DIAN la acepta y el QR abre el documento correcto |
| 7    | Factura electrónica a un comprador con NIT                                                      | La DIAN la acepta con el mismo CUFE que calculamos   |
| 8    | El tiquete del caso 1, enviado dos veces                                                        | Se transmite una sola vez                            |
| 9    | Un tiquete con un error a propósito                                                             | Cómo se informa el rechazo y cómo se corrige         |

## Documentos que agradecemos adjuntar

- Documentación de la API.
- Un XML aceptado de tiquete POS y uno de nota de ajuste, anonimizados.
- Modelo de contrato y acuerdo de nivel de servicio.
- Cotización con los escenarios de la pregunta 3.1.
