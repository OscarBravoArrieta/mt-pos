import { createHash } from 'node:crypto';
import { toColombiaIssueDateTime } from './colombia-time';
import {
  buildCudeSeed,
  computeCude,
  type CudeDocument,
  type DianEnvironment,
  FINAL_CONSUMER_ID,
} from './cude';
import { dianQrUrl } from './dian-qr';
import { FiscalError } from './fiscal-error';
import { FiscalSecret } from './fiscal-secret';
import { computeSoftwareSecurityCode } from './software-security-code';

// Implementación independiente (OpenSSL de Node) para contrastar @noble/hashes.
const nodeSha384 = (value: string) =>
  createHash('sha384').update(value, 'utf8').digest('hex');

const pin = (value: string) => FiscalSecret.softwarePin(value);

/**
 * Ejemplo oficial: Anexo Técnico de documento equivalente electrónico v1.0
 * (Resolución DIAN 000165 de 2023), §14.1.5, páginas 1425-1426. Es una nota
 * de ajuste; usa la misma fórmula que el documento equivalente (§14.1.3).
 */
const OFFICIAL_EXAMPLE: CudeDocument = {
  documentNumber: '8110007871',
  issueDate: '2019-01-12',
  issueTime: '07:00:00-05:00',
  lineExtensionAmount: '5000.00',
  taxes: { iva: '950.00', inc: '0.00', ica: '0.00' },
  payableAmount: '5950.00',
  issuerNit: '900373076',
  buyerId: '8355990',
  environment: 'production',
};
const OFFICIAL_PIN = pin('12301');

/** Tiquete POS del piloto: minimercado, consumidor final, ambiente de pruebas. */
const POS_TICKET: CudeDocument = {
  documentNumber: 'POS1001',
  issueDate: '2026-12-07',
  issueTime: '10:15:30-05:00',
  lineExtensionAmount: '52356.00',
  taxes: { iva: '9944.64', inc: '0.00', ica: '0.00' },
  payableAmount: '62300.64',
  issuerNit: '900123456',
  buyerId: FINAL_CONSUMER_ID,
  environment: 'testing',
};
const PILOT_PIN = pin('75315');

/** Impuesto al consumo (04) a fin de día; valores sin decimales completos. */
const RESTAURANT: CudeDocument = {
  documentNumber: 'SETP990000001',
  issueDate: '2026-01-31',
  issueTime: '23:59:59-05:00',
  lineExtensionAmount: '1000',
  taxes: { iva: '0', inc: '80', ica: '0.00' },
  payableAmount: '1080.0',
  issuerNit: '800123456',
  buyerId: '10203040',
  environment: 'production',
};
const RESTAURANT_PIN = pin('abc-123-PIN');

/** Los tres tributos distintos de cero: comprueba el orden 01, 04, 03. */
const ALL_TAXES: CudeDocument = {
  documentNumber: 'POS2048',
  issueDate: '2026-12-07',
  issueTime: '18:40:00-05:00',
  lineExtensionAmount: '100000.00',
  taxes: { iva: '19000.00', inc: '8000.00', ica: '966.00' },
  payableAmount: '127966.00',
  issuerNit: '900123456',
  buyerId: '1020304050',
  environment: 'testing',
};

/** Ejecuta `run` y devuelve el `FiscalError` que lanza. */
function fiscalErrorOf(run: () => unknown): FiscalError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(FiscalError);
    return error as FiscalError;
  }
  throw new Error('Se esperaba un FiscalError');
}

describe('computeCude', () => {
  it('reproduce el ejemplo oficial del anexo byte a byte', () => {
    expect(buildCudeSeed(OFFICIAL_EXAMPLE, OFFICIAL_PIN)).toBe(
      '81100078712019-01-1207:00:00-05:005000.0001950.00040.00030.005950.009003730768355990123011',
    );
    expect(computeCude(OFFICIAL_EXAMPLE, OFFICIAL_PIN)).toBe(
      '907e4444decc9e59c160a2fb3b6659b33dc5b632a5008922b9a62f83f757b1c448e47f5867f2b50dbdb96f48c7681168',
    );
  });

  it('tiquete POS con IVA, consumidor final y ambiente de pruebas', () => {
    expect(buildCudeSeed(POS_TICKET, PILOT_PIN)).toBe(
      'POS10012026-12-0710:15:30-05:0052356.00019944.64040.00030.0062300.64900123456222222222222753152',
    );
    expect(computeCude(POS_TICKET, PILOT_PIN)).toBe(
      '01ef9fd3a12581c30fd2699994f163689b9cbee3de9655db36b81a8a42d0a0fd59de77e1a1a549e45200a6fec2d3b5d1',
    );
  });

  it('impuesto al consumo (04) en su posición y valores completados a 2 decimales', () => {
    expect(buildCudeSeed(RESTAURANT, RESTAURANT_PIN)).toBe(
      'SETP9900000012026-01-3123:59:59-05:001000.00010.000480.00030.001080.0080012345610203040abc-123-PIN1',
    );
    expect(computeCude(RESTAURANT, RESTAURANT_PIN)).toBe(
      '17507960e30308bf6092e418bbf786ce21c75f382b8e0e8604ce99866ff39271174a81563f2ed3c4e114e3db2af8dc25',
    );
  });

  it('IVA, INC e ICA van en el orden 01, 04, 03', () => {
    expect(buildCudeSeed(ALL_TAXES, PILOT_PIN)).toBe(
      'POS20482026-12-0718:40:00-05:00100000.000119000.00048000.0003966.00127966.009001234561020304050753152',
    );
    expect(computeCude(ALL_TAXES, PILOT_PIN)).toBe(
      '1948a661fe1cad8bb4439c53fd820d4b7192d632b4f1b6b4ea53b62a8f18be07d654d59e7368c32f4c62a0e526b6e06e',
    );
  });

  it('coincide con otra implementación de SHA-384', () => {
    const cases: [CudeDocument, FiscalSecret][] = [
      [OFFICIAL_EXAMPLE, OFFICIAL_PIN],
      [POS_TICKET, PILOT_PIN],
      [RESTAURANT, RESTAURANT_PIN],
      [ALL_TAXES, PILOT_PIN],
    ];
    for (const [doc, secret] of cases) {
      expect(computeCude(doc, secret)).toBe(
        nodeSha384(buildCudeSeed(doc, secret)),
      );
    }
  });

  it('rechaza montos que el XML no llevaría igual', () => {
    const invalid: unknown[] = [
      '1.234', // más de 2 decimales: error del motor de impuestos
      '1,000.00',
      '1.000,00',
      '$1000',
      '-5.00',
      '007.00',
      '1e3',
      '',
      ' 10.00',
      5950, // number: nunca para dinero
      undefined,
    ];
    for (const value of invalid) {
      const doc = { ...POS_TICKET, payableAmount: value } as CudeDocument;
      expect(fiscalErrorOf(() => computeCude(doc, PILOT_PIN)).code).toBe(
        'INVALID_AMOUNT',
      );
    }
    const noTaxes = {
      ...POS_TICKET,
      taxes: undefined,
    } as unknown as CudeDocument;
    expect(fiscalErrorOf(() => computeCude(noTaxes, PILOT_PIN)).code).toBe(
      'INVALID_AMOUNT',
    );
    const missingIva = {
      ...POS_TICKET,
      taxes: { inc: '0.00', ica: '0.00' },
    } as unknown as CudeDocument;
    expect(fiscalErrorOf(() => computeCude(missingIva, PILOT_PIN)).code).toBe(
      'INVALID_AMOUNT',
    );
  });

  it('rechaza fecha, hora, número, identificaciones y ambiente mal formados', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ issueDate: '2026-02-30' }, 'INVALID_DATE'],
      [{ issueDate: '07/12/2026' }, 'INVALID_DATE'],
      [{ issueTime: '10:15:30' }, 'INVALID_TIME'],
      [{ issueTime: '10:15:30Z' }, 'INVALID_TIME'],
      [{ issueTime: '24:00:00-05:00' }, 'INVALID_TIME'],
      [{ documentNumber: 'POS-1001' }, 'INVALID_DOCUMENT_NUMBER'],
      [{ issuerNit: '900.123.456' }, 'INVALID_IDENTIFICATION'],
      [{ issuerNit: '900123456-7' }, 'INVALID_IDENTIFICATION'],
      [{ buyerId: '' }, 'INVALID_IDENTIFICATION'],
      [{ buyerId: 'AB1234567' }, 'INVALID_IDENTIFICATION'], // §8.2: tipo N
      [{ buyerId: '12345678901234' }, 'INVALID_IDENTIFICATION'], // más de 13
      [{ buyerId: 1020304050 }, 'INVALID_IDENTIFICATION'],
      [{ environment: 'prod' }, 'INVALID_ENVIRONMENT'],
      [{ environment: '2' }, 'INVALID_ENVIRONMENT'],
      [{ environment: 'toString' }, 'INVALID_ENVIRONMENT'],
    ];
    for (const [patch, code] of cases) {
      const doc = { ...POS_TICKET, ...patch } as CudeDocument;
      expect(fiscalErrorOf(() => computeCude(doc, PILOT_PIN)).code).toBe(code);
    }
  });

  it('los errores no revelan la identificación del comprador', () => {
    const doc = { ...POS_TICKET, buyerId: '1020304050 ' };
    expect(
      fiscalErrorOf(() => computeCude(doc, PILOT_PIN)).message,
    ).not.toContain('1020304050');
  });
});

describe('FiscalSecret', () => {
  it('no se filtra al serializar ni al convertir en texto', () => {
    const secret = pin('75315');
    const payload = { ...POS_TICKET, secret };
    expect(JSON.stringify(payload)).not.toContain('75315');
    expect(`${secret}`).toBe('[REDACTED]');
    expect(String(secret)).toBe('[REDACTED]');
  });

  it('rechaza un PIN vacío, con espacios o que no es texto, sin repetirlo', () => {
    for (const value of ['', 'pin secreto', 12301]) {
      const error = fiscalErrorOf(() => pin(value as string));
      expect(error.code).toBe('INVALID_SOFTWARE_CREDENTIAL');
      expect(error.message).not.toContain('secreto"');
      expect(error.message).not.toContain('pin secreto');
    }
  });
});

describe('computeSoftwareSecurityCode', () => {
  const input = {
    softwareId: 'fe8d9a3b-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
    documentNumber: 'POS1001',
  };

  it('SHA-384(Id Software + Pin + NroDocumento)', () => {
    const code = computeSoftwareSecurityCode(input, PILOT_PIN);
    expect(code).toBe(
      '0869d996a02284553e9e1ec334cc9bf516c2ad466b0a90b52c4859971d664fddcb06e162180936324aa9c712ceac774e',
    );
    expect(code).toBe(
      nodeSha384(input.softwareId + '75315' + input.documentNumber),
    );
  });

  it('valida el número igual que el CUDE y el id del software', () => {
    expect(
      fiscalErrorOf(() =>
        computeSoftwareSecurityCode(
          { ...input, documentNumber: 'POS-1001' },
          PILOT_PIN,
        ),
      ).code,
    ).toBe('INVALID_DOCUMENT_NUMBER');
    expect(
      fiscalErrorOf(() =>
        computeSoftwareSecurityCode({ ...input, softwareId: '' }, PILOT_PIN),
      ).code,
    ).toBe('INVALID_SOFTWARE_CREDENTIAL');
  });
});

describe('dianQrUrl', () => {
  const cude = computeCude(POS_TICKET, PILOT_PIN);

  it('usa el catálogo de habilitación o de producción', () => {
    expect(dianQrUrl(cude, 'testing')).toBe(
      `https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${cude}`,
    );
    expect(dianQrUrl(cude, 'production')).toBe(
      `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${cude}`,
    );
  });

  it('rechaza algo que no es un CUDE o un ambiente desconocido', () => {
    expect(
      fiscalErrorOf(() => dianQrUrl(cude.toUpperCase(), 'testing')).code,
    ).toBe('INVALID_CUDE');
    expect(fiscalErrorOf(() => dianQrUrl('abc', 'testing')).code).toBe(
      'INVALID_CUDE',
    );
    expect(
      fiscalErrorOf(() => dianQrUrl(cude, 'prod' as DianEnvironment)).code,
    ).toBe('INVALID_ENVIRONMENT');
  });
});

describe('toColombiaIssueDateTime', () => {
  it('convierte a UTC-5, también cuando cambia el día', () => {
    expect(toColombiaIssueDateTime(new Date('2026-12-07T15:15:30Z'))).toEqual({
      issueDate: '2026-12-07',
      issueTime: '10:15:30-05:00',
    });
    // 02:30 UTC del 1 de enero aún es 31 de diciembre en Colombia.
    expect(toColombiaIssueDateTime(new Date('2027-01-01T02:30:00Z'))).toEqual({
      issueDate: '2026-12-31',
      issueTime: '21:30:00-05:00',
    });
  });

  it('descarta los milisegundos y rechaza instantes inválidos', () => {
    expect(
      toColombiaIssueDateTime(new Date('2026-12-07T15:15:30.999Z')).issueTime,
    ).toBe('10:15:30-05:00');
    expect(
      fiscalErrorOf(() => toColombiaIssueDateTime(new Date('x'))).code,
    ).toBe('INVALID_DATE');
  });
});
