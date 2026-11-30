// Casos reales de docs/specs/motor-impuestos.md §6. El número de cada prueba
// corresponde a la tabla de la spec.
import { calculateDocument } from './calculate-document';
import { calculateLine } from './calculate-line';
import { TaxEngineError, type TaxEngineErrorCode } from './errors';
import {
  colombiaStartOfDay,
  resolveAssignedRate,
  resolveRate,
} from './resolve-rate';
import type { TaxLineInput, TaxRateData } from './types';

const from2025 = colombiaStartOfDay('2025-01-01');
const from2026 = colombiaStartOfDay('2026-01-01');

function percentRate(id: string, taxCode: string, rate: string): TaxRateData {
  return {
    id,
    taxId: `tax-${taxCode}`,
    taxCode,
    kind: taxCode === 'IVA' ? 'VAT' : 'CONSUMPTION',
    name: `${taxCode} ${rate} %`,
    calculation: 'PERCENT',
    rate,
    validFrom: from2025,
  };
}

const IVA_19 = percentRate('iva-19', 'IVA', '19');
const IVA_5 = percentRate('iva-5', 'IVA', '5');
const IVA_0 = percentRate('iva-0', 'IVA', '0');

const BAG_2025: TaxRateData = {
  id: 'bolsa-2025',
  taxId: 'tax-INC_BOLSA',
  taxCode: 'INC_BOLSA',
  kind: 'CONSUMPTION',
  name: 'INC bolsas plásticas 2025',
  calculation: 'PER_UNIT',
  amountPerUnit: '70',
  unitBasis: 'unidad',
  seriesCode: 'INC_BOLSA',
  validFrom: from2025,
  validTo: from2026,
};
const BAG_2026: TaxRateData = {
  ...BAG_2025,
  id: 'bolsa-2026',
  name: 'INC bolsas plásticas 2026',
  amountPerUnit: '73',
  validFrom: from2026,
  validTo: null,
};
const IBUA_68: TaxRateData = {
  id: 'ibua-68',
  taxId: 'tax-IBUA',
  taxCode: 'IBUA',
  kind: 'HEALTHY',
  name: 'IBUA 9 g o más',
  calculation: 'PER_UNIT',
  amountPerUnit: '68',
  unitBasis: '100ml',
  validFrom: from2026,
};

const line = (overrides: Partial<TaxLineInput>): TaxLineInput => ({
  quantity: '1',
  unitPrice: '0',
  priceIncludesTax: true,
  taxes: [],
  ...overrides,
});

function expectTaxError(fn: () => unknown, code: TaxEngineErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(TaxEngineError);
    expect((error as TaxEngineError).code).toBe(code);
    return;
  }
  throw new Error(`Se esperaba TaxEngineError ${code}`);
}

describe('calculateLine', () => {
  it('1. $2.380 con IVA 19 % incluido', () => {
    const r = calculateLine(
      line({ unitPrice: '2380', taxes: [{ rate: IVA_19 }] }),
    );
    expect(r).toMatchObject({
      gross: '2380.00',
      base: '2000.00',
      taxTotal: '380.00',
      total: '2380.00',
    });
    expect(r.taxes).toEqual([
      {
        taxId: 'tax-IVA',
        taxCode: 'IVA',
        kind: 'VAT',
        rateId: 'iva-19',
        calculation: 'PERCENT',
        rate: '19.0000',
        amountPerUnit: null,
        base: '2000.00',
        taxableUnits: null,
        amount: '380.00',
      },
    ]);
  });

  it('2. $2.000 + IVA 19 % con precio sin impuestos', () => {
    const r = calculateLine(
      line({
        unitPrice: '2000',
        priceIncludesTax: false,
        taxes: [{ rate: IVA_19 }],
      }),
    );
    expect(r).toMatchObject({
      base: '2000.00',
      taxTotal: '380.00',
      total: '2380.00',
    });
  });

  it('3. 2 × $2.380 con descuento de $476', () => {
    const r = calculateLine(
      line({
        quantity: '2',
        unitPrice: '2380',
        discount: '476',
        taxes: [{ rate: IVA_19 }],
      }),
    );
    expect(r).toMatchObject({
      gross: '4760.00',
      discount: '476.00',
      base: '3600.00',
      taxTotal: '684.00',
      total: '4284.00',
    });
  });

  it('4. pesado 0,735 kg × $12.990: el centavo sobrante se ajusta en la base', () => {
    const r = calculateLine(
      line({
        quantity: '0.735',
        unitPrice: '12990',
        taxes: [{ rate: IVA_19 }],
      }),
    );
    expect(r).toMatchObject({
      gross: '9547.65',
      base: '8023.23',
      taxTotal: '1524.42',
      total: '9547.65',
    });
  });

  it('5. excluido: sin IVA asignado no hay desglose', () => {
    const r = calculateLine(line({ unitPrice: '3200' }));
    expect(r).toMatchObject({
      base: '3200.00',
      taxTotal: '0.00',
      total: '3200.00',
      taxes: [],
    });
  });

  it('6. exento: IVA 0 % aparece con valor 0', () => {
    const r = calculateLine(
      line({ unitPrice: '8500', taxes: [{ rate: IVA_0 }] }),
    );
    expect(r).toMatchObject({
      base: '8500.00',
      taxTotal: '0.00',
      total: '8500.00',
    });
    expect(r.taxes[0]).toMatchObject({
      rate: '0.0000',
      base: '8500.00',
      amount: '0.00',
    });
  });

  it('7. bolsa plástica de $73 con INC bolsas $73', () => {
    const r = calculateLine(
      line({ unitPrice: '73', taxes: [{ rate: BAG_2026 }] }),
    );
    expect(r).toMatchObject({
      base: '0.00',
      taxTotal: '73.00',
      total: '73.00',
    });
    expect(r.taxes[0]).toMatchObject({
      amountPerUnit: '73.0000',
      base: '1.00',
      amount: '73.00',
    });
  });

  it('8. IBUA: 1.500 ml a $68 por 100 ml, precio sin impuestos', () => {
    const r = calculateLine(
      line({
        unitPrice: '3000',
        priceIncludesTax: false,
        taxes: [{ rate: IBUA_68, unitsPerItem: '15' }],
      }),
    );
    expect(r).toMatchObject({
      base: '3000.00',
      taxTotal: '1020.00',
      total: '4020.00',
    });
    expect(r.taxes[0]).toMatchObject({ base: '15.00', amount: '1020.00' });
  });

  it('el desglose respeta el orden de las tarifas recibidas', () => {
    const r = calculateLine(
      line({
        unitPrice: '1000',
        taxes: [{ rate: BAG_2026 }, { rate: IVA_19 }],
      }),
    );
    expect(r.taxes.map((t) => t.taxCode)).toEqual(['INC_BOLSA', 'IVA']);
    expect(r.total).toBe('1000.00');
  });
});

describe('calculateDocument', () => {
  it('9. canasta mixta: totales y resumen por impuesto y tarifa', () => {
    const doc = calculateDocument([
      line({ unitPrice: '2380', taxes: [{ rate: IVA_19 }] }),
      line({ unitPrice: '5250', taxes: [{ rate: IVA_5 }] }),
      line({ unitPrice: '3200' }),
      line({ unitPrice: '73', taxes: [{ rate: BAG_2026 }] }),
    ]);
    expect(doc).toMatchObject({
      gross: '10903.00',
      base: '10200.00',
      taxTotal: '703.00',
      total: '10903.00',
    });
    expect(doc.taxSummary).toEqual([
      expect.objectContaining({
        taxCode: 'IVA',
        rate: '19.0000',
        base: '2000.00',
        amount: '380.00',
      }),
      expect.objectContaining({
        taxCode: 'IVA',
        rate: '5.0000',
        base: '5000.00',
        amount: '250.00',
      }),
      expect.objectContaining({
        taxCode: 'INC_BOLSA',
        amountPerUnit: '73.0000',
        base: '1.00',
        amount: '73.00',
      }),
    ]);
  });

  it('el total del documento es la suma de las líneas, sin recalcular', () => {
    // Tres líneas de $1.000 con IVA 19 %: cada una redondea su base por separado.
    const doc = calculateDocument(
      [1, 2, 3].map(() =>
        line({ unitPrice: '1000', taxes: [{ rate: IVA_19 }] }),
      ),
    );
    expect(doc.lines[0]).toMatchObject({ base: '840.34', taxTotal: '159.66' });
    expect(doc).toMatchObject({
      base: '2521.02',
      taxTotal: '478.98',
      total: '3000.00',
    });
  });
});

describe('resolveRate', () => {
  const bagSeries = [BAG_2025, BAG_2026];

  it('10. la bolsa cambia de $70 a $73 a la medianoche del 1 de enero en Colombia', () => {
    expect(
      resolveRate(bagSeries, new Date('2025-12-31T23:59:59-05:00'))
        .amountPerUnit,
    ).toBe('70');
    expect(
      resolveRate(bagSeries, new Date('2026-01-01T00:00:00-05:00'))
        .amountPerUnit,
    ).toBe('73');
  });

  it('la medianoche UTC del 1 de enero todavía es 2025 en Colombia', () => {
    expect(resolveRate(bagSeries, new Date('2026-01-01T00:00:00Z')).id).toBe(
      'bolsa-2025',
    );
  });

  it('11. sin tarifa vigente o con vigencias superpuestas, falla', () => {
    expectTaxError(
      () => resolveRate(bagSeries, new Date('2024-06-01T12:00:00-05:00')),
      'NO_RATE_IN_EFFECT',
    );
    expectTaxError(
      () =>
        resolveRate(
          [BAG_2025, { ...BAG_2026, validFrom: from2025 }],
          new Date('2025-06-01T12:00:00-05:00'),
        ),
      'OVERLAPPING_RATES',
    );
  });
});

describe('resolveAssignedRate (seriesCode)', () => {
  const loaded = [IVA_19, IVA_5, BAG_2025, BAG_2026];

  it('12. el producto apunta a la bolsa de 2025 y en 2026 se cobra la de $73', () => {
    const at = new Date('2026-03-15T10:00:00-05:00');
    expect(resolveAssignedRate(BAG_2025, loaded, at).id).toBe('bolsa-2026');
    expect(
      resolveAssignedRate(
        BAG_2026,
        loaded,
        new Date('2025-12-31T18:00:00-05:00'),
      ).id,
    ).toBe('bolsa-2025');
  });

  it('sin seriesCode usa la tarifa asignada y no la mezcla con otras del mismo impuesto', () => {
    const at = new Date('2026-03-15T10:00:00-05:00');
    expect(resolveAssignedRate(IVA_5, loaded, at).id).toBe('iva-5');
  });

  it('sin seriesCode y fuera de vigencia, falla', () => {
    const expired = { ...IVA_19, validTo: from2026 };
    expectTaxError(
      () =>
        resolveAssignedRate(
          expired,
          loaded,
          new Date('2026-03-15T10:00:00-05:00'),
        ),
      'NO_RATE_IN_EFFECT',
    );
  });
});

describe('11. errores', () => {
  it('rechaza valores que no son decimales o cantidades no positivas', () => {
    expectTaxError(
      () => calculateLine(line({ unitPrice: '1e3' })),
      'INVALID_AMOUNT',
    );
    expectTaxError(
      () => calculateLine(line({ unitPrice: 'NaN' })),
      'INVALID_AMOUNT',
    );
    expectTaxError(
      () => calculateLine(line({ quantity: '0', unitPrice: '100' })),
      'INVALID_AMOUNT',
    );
    expectTaxError(
      () => calculateLine(line({ unitPrice: '-1' })),
      'INVALID_AMOUNT',
    );
  });

  it('rechaza un descuento mayor que el bruto', () => {
    expectTaxError(
      () => calculateLine(line({ unitPrice: '100', discount: '100.01' })),
      'DISCOUNT_EXCEEDS_GROSS',
    );
  });

  it('rechaza impuestos por unidad mayores que el precio con impuestos incluidos', () => {
    expectTaxError(
      () =>
        calculateLine(line({ unitPrice: '50', taxes: [{ rate: BAG_2026 }] })),
      'PER_UNIT_EXCEEDS_PRICE',
    );
  });

  it('rechaza tarifas incompletas', () => {
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: { ...IVA_19, rate: null } }],
          }),
        ),
      'INVALID_RATE',
    );
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: { ...BAG_2026, amountPerUnit: null } }],
          }),
        ),
      'INVALID_RATE',
    );
  });

  it('rechaza el mismo impuesto dos veces en una línea', () => {
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: IVA_19 }, { rate: IVA_5 }],
          }),
        ),
      'DUPLICATE_TAX',
    );
  });
});

// -----------------------------------------------------------------------------
// Revisión de revisor-fiscal (30 nov 2026): casos límite y regresiones.
// -----------------------------------------------------------------------------

const ICUI_20: TaxRateData = {
  ...percentRate('icui-20', 'ICUI', '20'),
  kind: 'HEALTHY',
};
const IVA_19_2026: TaxRateData = {
  ...IVA_19,
  id: 'iva-19-2026',
  validFrom: from2026,
};

describe('casos límite de calculateLine', () => {
  it('13. varias tarifas porcentuales y una por unidad en la misma línea', () => {
    const r = calculateLine(
      line({
        unitPrice: '1500',
        taxes: [{ rate: IVA_19 }, { rate: ICUI_20 }, { rate: BAG_2026 }],
      }),
    );
    expect(r).toMatchObject({
      base: '1026.62',
      taxTotal: '473.38',
      total: '1500.00',
    });
    expect(r.taxes.map((t) => t.amount)).toEqual(['195.06', '205.32', '73.00']);
  });

  it('14. redondea mitad hacia arriba, no al par: 5 % de $0,50 es $0,03', () => {
    const r = calculateLine(
      line({
        unitPrice: '0.50',
        priceIncludesTax: false,
        taxes: [{ rate: IVA_5 }],
      }),
    );
    expect(r.taxTotal).toBe('0.03');
  });

  it('el bruto también redondea mitad hacia arriba: 0,5 × $0,05 = $0,03', () => {
    expect(
      calculateLine(line({ quantity: '0.5', unitPrice: '0.05' })).gross,
    ).toBe('0.03');
  });

  it('15. cantidad con 4 decimales y precio incluido', () => {
    const r = calculateLine(
      line({
        quantity: '1.2345',
        unitPrice: '1000',
        taxes: [{ rate: IVA_19 }],
      }),
    );
    expect(r).toMatchObject({
      gross: '1234.50',
      base: '1037.40',
      taxTotal: '197.10',
      total: '1234.50',
    });
  });

  it('precio 0 y descuento igual al bruto con IVA: todo en cero', () => {
    for (const input of [
      line({ unitPrice: '0', taxes: [{ rate: IVA_19 }] }),
      line({ unitPrice: '2380', discount: '2380', taxes: [{ rate: IVA_19 }] }),
    ]) {
      expect(calculateLine(input)).toMatchObject({
        base: '0.00',
        taxTotal: '0.00',
        total: '0.00',
      });
    }
  });

  it('19. bolsa regalada: hoy depende de la modalidad (pregunta abierta §7.2)', () => {
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '73',
            discount: '73',
            taxes: [{ rate: BAG_2026 }],
          }),
        ),
      'PER_UNIT_EXCEEDS_PRICE',
    );
    const free = calculateLine(
      line({
        unitPrice: '0',
        priceIncludesTax: false,
        taxes: [{ rate: BAG_2026 }],
      }),
    );
    expect(free).toMatchObject({
      base: '0.00',
      taxTotal: '73.00',
      total: '73.00',
    });
  });

  it('precio sin impuestos con descuento, y con IVA más bolsa', () => {
    expect(
      calculateLine(
        line({
          quantity: '2',
          unitPrice: '2000',
          discount: '400',
          priceIncludesTax: false,
          taxes: [{ rate: IVA_19 }],
        }),
      ),
    ).toMatchObject({ base: '3600.00', taxTotal: '684.00', total: '4284.00' });
    expect(
      calculateLine(
        line({
          unitPrice: '1000',
          priceIncludesTax: false,
          taxes: [{ rate: IVA_19 }, { rate: BAG_2026 }],
        }),
      ),
    ).toMatchObject({ base: '1000.00', taxTotal: '263.00', total: '1263.00' });
  });
});

describe('unidades gravadas a 4 decimales (taxableUnits)', () => {
  it('16. IBUA con cantidad fraccionaria: taxableUnits × valor reproduce el impuesto', () => {
    const r = calculateLine(
      line({
        quantity: '0.735',
        unitPrice: '2000',
        priceIncludesTax: false,
        taxes: [{ rate: IBUA_68, unitsPerItem: '15' }],
      }),
    );
    expect(r.taxes[0]).toMatchObject({
      taxableUnits: '11.0250',
      base: '11.03', // compatibilidad con cajas anteriores
      amount: '749.70',
    });
  });

  it('bolsa con cantidad de 4 decimales', () => {
    const r = calculateLine(
      line({
        quantity: '1.2345',
        unitPrice: '100',
        taxes: [{ rate: BAG_2026 }],
      }),
    );
    expect(r.taxes[0]).toMatchObject({
      taxableUnits: '1.2345',
      amount: '90.12',
    });
  });

  it('las unidades se redondean a 4 decimales antes de calcular el valor', () => {
    const r = calculateLine(
      line({
        quantity: '1.2345',
        unitPrice: '1000',
        priceIncludesTax: false,
        taxes: [{ rate: IBUA_68, unitsPerItem: '3.3' }],
      }),
    );
    // 1,2345 × 3,3 = 4,07385 → 4,0739; 4,0739 × 68 = 277,0252 → 277,03
    expect(r.taxes[0]).toMatchObject({
      taxableUnits: '4.0739',
      amount: '277.03',
    });
  });

  it('los impuestos porcentuales no llevan taxableUnits', () => {
    const r = calculateLine(
      line({ unitPrice: '2380', taxes: [{ rate: IVA_19 }] }),
    );
    expect(r.taxes[0].taxableUnits).toBeNull();
  });
});

describe('resumen del documento', () => {
  it('17. agrupa líneas de la misma tarifa, aunque sean versiones distintas del IVA 19 %', () => {
    const doc = calculateDocument([
      line({ unitPrice: '2380', taxes: [{ rate: IVA_19 }] }),
      line({ unitPrice: '1190', taxes: [{ rate: IVA_19_2026 }] }),
    ]);
    expect(doc.taxSummary).toEqual([
      expect.objectContaining({
        taxCode: 'IVA',
        rate: '19.0000',
        base: '3000.00',
        taxableUnits: null,
        amount: '570.00',
      }),
    ]);
  });

  it('suma las unidades gravadas de los impuestos por unidad', () => {
    const doc = calculateDocument([
      line({ unitPrice: '73', taxes: [{ rate: BAG_2026 }] }),
      line({ quantity: '2', unitPrice: '73', taxes: [{ rate: BAG_2026 }] }),
    ]);
    expect(doc.taxSummary).toEqual([
      expect.objectContaining({ taxableUnits: '3.0000', amount: '219.00' }),
    ]);
  });

  it('18. regresión §7.3: el ajuste de centavos se acumula en el resumen por tarifa', () => {
    const doc = calculateDocument(
      [1, 2, 3].map(() =>
        line({
          quantity: '0.735',
          unitPrice: '12990',
          taxes: [{ rate: IVA_19 }],
        }),
      ),
    );
    // round(24069,69 × 19 %) = 4573,24, pero la suma de las líneas da 4573,26.
    expect(doc.taxSummary[0]).toMatchObject({
      base: '24069.69',
      amount: '4573.26',
    });
  });
});

describe('vigencias: casos límite', () => {
  it('excluye tarifas con borrado lógico', () => {
    const wrong = {
      ...BAG_2026,
      id: 'bolsa-2026-error',
      amountPerUnit: '7300',
      deletedAt: from2026,
    };
    const at = new Date('2026-03-15T10:00:00-05:00');
    expect(resolveRate([BAG_2026, wrong], at).id).toBe('bolsa-2026');
    expectTaxError(() => resolveRate([wrong], at), 'NO_RATE_IN_EFFECT');
  });

  it('rechaza una fecha de venta inválida con INVALID_DATE', () => {
    expectTaxError(
      () => resolveRate([BAG_2026], new Date('x')),
      'INVALID_DATE',
    );
  });

  it('ignora una tarifa borrada aunque tenga una vigencia inválida', () => {
    const broken = {
      ...BAG_2026,
      id: 'bolsa-rota',
      validTo: from2025,
      deletedAt: from2026,
    };
    expect(
      resolveRate([BAG_2026, broken], new Date('2026-03-15T10:00:00-05:00')).id,
    ).toBe('bolsa-2026');
  });

  it('una tarifa asignada borrada con seriesCode resuelve a la otra versión de la serie', () => {
    const deleted2025 = { ...BAG_2025, deletedAt: from2026 };
    expect(
      resolveAssignedRate(
        deleted2025,
        [deleted2025, BAG_2026],
        new Date('2026-03-15T10:00:00-05:00'),
      ).id,
    ).toBe('bolsa-2026');
  });

  it('rechaza una tarifa con validFrom inválida', () => {
    expectTaxError(
      () =>
        resolveRate(
          [{ ...BAG_2026, validFrom: new Date('x') }],
          new Date('2026-03-15T10:00:00-05:00'),
        ),
      'INVALID_RATE',
    );
  });

  it('rechaza una tarifa con validTo igual o anterior a validFrom', () => {
    expectTaxError(
      () =>
        resolveRate(
          [{ ...BAG_2026, validTo: from2026 }],
          new Date('2026-03-15T10:00:00-05:00'),
        ),
      'INVALID_RATE',
    );
  });

  it('resolveAssignedRate no mezcla impuestos distintos con el mismo seriesCode', () => {
    const iva = { ...IVA_19, seriesCode: 'S1', validTo: from2026 };
    const inc8: TaxRateData = {
      ...percentRate('inc-8', 'INC', '8'),
      seriesCode: 'S1',
      validFrom: from2026,
    };
    expectTaxError(
      () =>
        resolveAssignedRate(
          iva,
          [iva, inc8],
          new Date('2026-03-15T10:00:00-05:00'),
        ),
      'NO_RATE_IN_EFFECT',
    );
  });

  it('colombiaStartOfDay rechaza fechas que no existen o mal escritas', () => {
    expectTaxError(() => colombiaStartOfDay('2026-02-30'), 'INVALID_DATE');
    expectTaxError(() => colombiaStartOfDay('2026-1-1'), 'INVALID_DATE');
    expect(colombiaStartOfDay('2026-02-28').toISOString()).toBe(
      '2026-02-28T05:00:00.000Z',
    );
  });
});

describe('errores: escala, retenciones y tarifas inválidas', () => {
  it('rechaza más decimales de los que guarda cada columna', () => {
    expectTaxError(
      () => calculateLine(line({ quantity: '0.73549', unitPrice: '12990' })),
      'INVALID_AMOUNT',
    );
    expectTaxError(
      () => calculateLine(line({ quantity: '1000', unitPrice: '0.125' })),
      'INVALID_AMOUNT',
    );
    expectTaxError(
      () => calculateLine(line({ unitPrice: '100', discount: '10.005' })),
      'INVALID_AMOUNT',
    );
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: { ...IVA_19, rate: '8.33333' } }],
          }),
        ),
      'INVALID_RATE',
    );
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: { ...BAG_2026, amountPerUnit: '73.00001' } }],
          }),
        ),
      'INVALID_RATE',
    );
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: BAG_2026, unitsPerItem: '1.23456' }],
          }),
        ),
      'INVALID_RATE',
    );
  });

  it('rechaza retenciones hasta la fase 2', () => {
    const rete: TaxRateData = {
      ...percentRate('rete-2.5', 'RTEFTE', '2.5'),
      kind: 'WITHHOLDING',
    };
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '1000',
            priceIncludesTax: false,
            taxes: [{ rate: rete }],
          }),
        ),
      'INVALID_RATE',
    );
  });

  it('rechaza tarifa negativa, unitsPerItem 0 o no numérico, y descuento negativo', () => {
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: { ...IVA_19, rate: '-19' } }],
          }),
        ),
      'INVALID_RATE',
    );
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: BAG_2026, unitsPerItem: '0' }],
          }),
        ),
      'INVALID_RATE',
    );
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '100',
            taxes: [{ rate: BAG_2026, unitsPerItem: 'abc' }],
          }),
        ),
      'INVALID_RATE',
    );
    expectTaxError(
      () => calculateLine(line({ unitPrice: '100', discount: '-1' })),
      'INVALID_AMOUNT',
    );
  });

  it('rechaza dos tarifas por unidad del mismo impuesto en una línea', () => {
    expectTaxError(
      () =>
        calculateLine(
          line({
            unitPrice: '200',
            taxes: [{ rate: BAG_2025 }, { rate: BAG_2026 }],
          }),
        ),
      'DUPLICATE_TAX',
    );
  });
});
