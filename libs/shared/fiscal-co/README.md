# shared-fiscal-co

Fiscal Colombia: XML UBL del tiquete POS electrónico (documento equivalente), de su nota de ajuste y de la factura electrónica de venta, CUDE y CUFE, huella del software y QR de la DIAN. Es TypeScript puro (`platform:agnostic`): da el mismo resultado en la caja, sin red, y en el backend.

```ts
import {
  computeCude,
  dianQrUrl,
  toColombiaIssueDateTime,
  FINAL_CONSUMER_ID,
  FiscalSecret,
} from '@mt-pos/shared-fiscal-co';

const { issueDate, issueTime } = toColombiaIssueDateTime(soldAt);
const cude = computeCude(
  {
    documentNumber: 'POS1001',
    issueDate,
    issueTime,
    lineExtensionAmount: '52356.00',
    taxes: { iva: '9944.64', inc: '0.00', ica: '0.00' },
    payableAmount: '62300.64',
    issuerNit: '900123456',
    buyerId: FINAL_CONSUMER_ID,
    environment: 'testing',
  },
  FiscalSecret.softwarePin(pinFromEncryptedStore),
);
const qr = dianQrUrl(cude, 'testing');
```

Para el tiquete completo, `buildPosTicket` arma el XML sin firmar y calcula el CUDE y el texto del QR:

```ts
const { xml, cude, qrText } = buildPosTicket(ticketDocument, {
  softwarePin: FiscalSecret.softwarePin(pin),
  cudeKey: FiscalSecret.softwarePin(pin),
});
```

Para corregir o anular un tiquete emitido, `buildPosAdjustmentNote` arma la nota de ajuste de tipo crédito. Recibe el número, el CUDE y la fecha del tiquete, el concepto y las líneas que se devuelven, en valores positivos:

```ts
const note = buildPosAdjustmentNote(noteDocument, secrets);
```

Si el cliente pide factura, `buildElectronicInvoice` arma la factura electrónica. Usa el rango de facturación y su clave técnica, y exige el correo del emisor y del comprador:

```ts
const { xml, cufe, qrText } = buildElectronicInvoice(invoiceDocument, {
  softwarePin: FiscalSecret.softwarePin(pin),
  technicalKey: FiscalSecret.technicalKey(rangeTechnicalKey),
});
```

- Los valores son strings decimales, nunca `number`: montos con hasta 2 decimales, cantidades hasta 4, precio unitario hasta 6 y tarifas hasta 4 (con 2 significativos).
- El secreto (`FiscalSecret`) va aparte de los datos del documento. Al serializarlo o convertirlo en texto sale `[REDACTED]`.
- Diseño, validaciones y ambigüedades del anexo: `docs/specs/fiscal.md`. Fuente y hallazgos: `docs/pruebas-de-concepto/fiscal.md`.
- Pruebas: `npx nx test shared-fiscal-co`.
