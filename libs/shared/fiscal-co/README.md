# shared-fiscal-co

Fiscal Colombia: CUDE del documento equivalente electrónico (tiquete POS), huella del software y URL del QR de la DIAN. Es TypeScript puro (`platform:agnostic`): da el mismo resultado en la caja, sin red, y en el backend.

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

- Los valores monetarios son strings con hasta dos decimales, tal como van en el XML. Nunca `number`.
- El secreto (`FiscalSecret`) va aparte de los datos del documento. Al serializarlo o convertirlo en texto sale `[REDACTED]`.
- Fuente y hallazgos: `docs/pruebas-de-concepto/fiscal.md`.
- Pruebas: `npx nx test shared-fiscal-co`.
