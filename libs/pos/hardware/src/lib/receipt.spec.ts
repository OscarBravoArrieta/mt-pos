import { decodeEscPos } from '../testing';
import { columns, wrap } from './layout';
import {
  GENERIC_58MM,
  GENERIC_58MM_RASTER_QR,
  GENERIC_80MM,
  GENERIC_80MM_RASTER_QR,
  type PrinterProfile,
} from './printer-profile';
import { type ReceiptDocument, renderReceipt } from './receipt';

describe('layout', () => {
  it('wrap parte por palabras y corta palabras más largas que el ancho', () => {
    expect(wrap('Leche entera deslactosada', 12)).toEqual([
      'Leche entera',
      'deslactosada',
    ]);
    expect(wrap('ABCDEFGHIJ', 4)).toEqual(['ABCD', 'EFGH', 'IJ']);
    expect(wrap('', 10)).toEqual(['']);
  });

  it('columns alinea el valor a la derecha y baja de línea si no cabe', () => {
    expect(columns('Total', '$ 12.500', 20)).toEqual(['Total       $ 12.500']);
    expect(columns('Descripción muy larga', '$ 1.000', 16)).toEqual([
      'Descripción muy',
      'larga    $ 1.000',
    ]);
  });

  it('wrap rechaza anchos que no avanzan', () => {
    expect(() => wrap('Pan', 0)).toThrow(RangeError);
    expect(() => wrap('Pan', 1.5)).toThrow(RangeError);
  });

  it('wrap conserva la sangría inicial', () => {
    expect(wrap('  uno dos tres', 9)).toEqual(['  uno dos', '  tres']);
  });

  it('columns parte un valor más ancho que la línea sin desbordar', () => {
    const lines = columns('Ref', 'ABCDEFGHIJKL', 8);
    expect(lines).toEqual(['Ref', 'ABCDEFGH', '    IJKL']);
    expect(lines.every((l) => [...l].length <= 8)).toBe(true);
  });
});

// Tiquete de ejemplo: los textos llegan ya formateados (i18n y motor de impuestos).
const doc: ReceiptDocument = {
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
  footer: ['CUDE: 5e1f0c0d3f2a…', 'Gracias por su compra, ¡vuelva pronto!'],
  qr: 'https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=5e1f0c0d3f2a',
};

describe('renderReceipt', () => {
  it('imprime las marcas arriba y abajo del todo', () => {
    const { lines } = decodeEscPos(
      renderReceipt({ ...doc, marks: ['*** COPIA ***'] }, GENERIC_58MM),
      { width: GENERIC_58MM.charsPerLine },
    );
    const text = lines.map((l) => l.trim()).filter(Boolean);
    expect(text[0]).toBe('*** COPIA ***');
    expect(text.at(-1)).toBe('*** COPIA ***');
  });

  for (const profile of [
    GENERIC_80MM,
    GENERIC_58MM,
    GENERIC_80MM_RASTER_QR,
    GENERIC_58MM_RASTER_QR,
  ]) {
    it(`${profile.id}: ninguna línea pasa de ${profile.charsPerLine} caracteres`, () => {
      const ticket = decodeEscPos(renderReceipt(doc, profile), {
        width: profile.charsPerLine,
      });
      expect(ticket.unknown).toEqual([]);
      for (const line of ticket.lines) {
        expect([...line].length).toBeLessThanOrEqual(profile.charsPerLine);
      }
    });
  }

  it('imprime tildes, ñ y ¡ legibles, el QR y un corte', () => {
    const ticket = decodeEscPos(renderReceipt(doc, GENERIC_80MM), {
      width: 48,
    });
    const text = ticket.lines.join('\n');
    expect(text).toContain('Bogotá');
    expect(text).toContain('Cajero: Ana Muñoz');
    expect(text).toContain('Café de Colombia molido 500 g');
    expect(text).toContain('¡vuelva pronto!');
    expect(ticket.lines).toContain(
      '  0,750 kg x $ 24.000                   $ 18.000',
    );
    expect(ticket.qrPrinted).toEqual([doc.qr]);
    expect(ticket.cuts).toBe(1);
    expect(ticket.drawerPulses).toBe(0);
  });

  it('el total va en doble alto y vuelve al tamaño normal', () => {
    const ticket = decodeEscPos(renderReceipt(doc, GENERIC_80MM), {
      width: 48,
    });
    const sizes = ticket.events.filter((e) => e.type === 'size');
    expect(sizes).toEqual([
      { type: 'size', width: 1, height: 2 },
      { type: 'size', width: 1, height: 1 },
    ]);
  });

  it('un nombre de producto con comandos no abre el cajón ni corta', () => {
    const malicious: ReceiptDocument = {
      ...doc,
      lines: [{ ...doc.lines[0], description: 'Arroz\x1bp\x00\x19\x1dVB' }],
      qr: undefined,
    };
    const ticket = decodeEscPos(renderReceipt(malicious, GENERIC_80MM), {
      width: 48,
    });
    expect(ticket.drawerPulses).toBe(0);
    expect(ticket.cuts).toBe(1);
    expect(ticket.unknown).toEqual([]);
  });

  it('sin QR nativo, el QR sale como imagen y el resto del tiquete igual', () => {
    for (const [native, raster] of [
      [GENERIC_80MM, GENERIC_80MM_RASTER_QR],
      [GENERIC_58MM, GENERIC_58MM_RASTER_QR],
    ] as const) {
      const width = raster.charsPerLine;
      const withNative = decodeEscPos(renderReceipt(doc, native), { width });
      const ticket = decodeEscPos(renderReceipt(doc, raster), { width });
      expect(ticket.qrPrinted).toEqual([]);
      expect(ticket.rasterImages).toHaveLength(1);
      expect(ticket.unknown).toEqual([]);
      expect(ticket.cuts).toBe(1);
      // Mismo tiquete línea por línea; solo cambia cómo se imprime el QR.
      const trimmed = (lines: readonly string[]) => lines.map((l) => l.trim());
      expect(trimmed(ticket.lines)).toEqual(
        trimmed(withNative.lines).map((l) => (l === '[QR]' ? '[imagen]' : l)),
      );
    }
  });

  it('sin ningún QR, el tiquete sin QR igual se imprime', () => {
    const noQr: PrinterProfile = { ...GENERIC_58MM, qr: 'none' };
    expect(() => renderReceipt({ ...doc, qr: undefined }, noQr)).not.toThrow();
    expect(() => renderReceipt(doc, noQr)).toThrow(/no soporta QR/);
  });
});
