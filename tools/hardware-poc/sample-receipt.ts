// Tiquete de ejemplo de la prueba de hardware. Los textos llegan ya formateados,
// como los entregaría la app (i18n y motor de impuestos). El QR lleva una URL
// de ejemplo: el contenido fiscal real (CUDE) es de fiscal-co.
import type { ReceiptDocument } from '@mt-pos/pos-hardware';

export const SAMPLE_RECEIPT: ReceiptDocument = {
  header: [
    'Minimercado La Esquina',
    'NIT 900.123.456-7',
    'Calle 10 # 5-23, Bogotá',
  ],
  title: 'Documento equivalente electrónico POS',
  details: ['No. POS-1001', 'Fecha 07/12/2026 10:15', 'Cajero: Ana Muñoz'],
  lines: [
    {
      description: 'Café de Colombia molido 500 g',
      quantity: '2',
      unitPrice: '$ 18.900',
      total: '$ 37.800',
    },
    {
      description: 'Pan tajado',
      quantity: '1',
      unitPrice: '$ 6.500',
      total: '$ 6.500',
    },
    {
      description: 'Queso campesino',
      quantity: '0,750 kg',
      unitPrice: '$ 24.000',
      total: '$ 18.000',
    },
  ],
  totals: [
    { label: 'Subtotal', value: '$ 56.050' },
    { label: 'IVA 19 %', value: '$ 6.250' },
    { label: 'TOTAL', value: '$ 62.300', emphasis: true },
  ],
  payments: [
    { label: 'Efectivo', value: '$ 70.000' },
    { label: 'Cambio', value: '$ 7.700' },
  ],
  footer: [
    'CUDE: 5e1f0c0d3f2a (ejemplo)',
    'Gracias por su compra, ¡vuelva pronto!',
  ],
  qr: 'https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=5e1f0c0d3f2a',
};
