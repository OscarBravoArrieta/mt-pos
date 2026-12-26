import {
  DEFAULT_SCALE_LABEL_FORMAT,
  gs1CheckDigit,
  gs1LookupForms,
  hasValidGs1CheckDigit,
  isValidScaleLabelFormat,
  parseScaleLabel,
  type ScaleLabelFormat,
} from './barcode';

describe('dígito de control GS1', () => {
  it.each([
    // Ejemplos publicados por GS1 y en la documentación de cada simbología.
    ['EAN-13', '4006381333931'],
    ['EAN-13 con prefijo de Colombia (770)', '7702004003508'],
    ['EAN-8', '96385074'],
    ['UPC-A', '036000291452'],
  ])('%s %s es válido', (_name, code) => {
    expect(hasValidGs1CheckDigit(code)).toBe(true);
    expect(gs1CheckDigit(code.slice(0, -1))).toBe(Number(code.at(-1)));
  });

  it('detecta una lectura con un dígito cambiado', () => {
    expect(hasValidGs1CheckDigit('4006381333932')).toBe(false);
    expect(hasValidGs1CheckDigit('7702004003518')).toBe(false);
  });

  it('no acepta longitudes ni caracteres que no son GS1', () => {
    expect(hasValidGs1CheckDigit('12345')).toBe(false);
    expect(hasValidGs1CheckDigit('40063813339X1')).toBe(false);
    expect(() => gs1CheckDigit('12A')).toThrow();
  });
});

describe('formas de búsqueda', () => {
  it('un UPC-A también se busca como EAN-13 con 0 delante, y al revés', () => {
    expect(gs1LookupForms('036000291452')).toEqual([
      '036000291452',
      '0036000291452',
    ]);
    expect(gs1LookupForms('0036000291452')).toEqual([
      '0036000291452',
      '036000291452',
    ]);
  });

  it('los demás códigos se buscan tal cual', () => {
    expect(gs1LookupForms('4006381333931')).toEqual(['4006381333931']);
    expect(gs1LookupForms('INT-0042')).toEqual(['INT-0042']);
  });
});

describe('etiqueta de báscula', () => {
  it('formato por defecto: 2 + relleno + PLU 5 + gramos 5 + control', () => {
    // 2 0 01234 01250 8 → PLU 1234, 1.250 g.
    expect(
      parseScaleLabel('2001234012508', [DEFAULT_SCALE_LABEL_FORMAT]),
    ).toEqual({ format: DEFAULT_SCALE_LABEL_FORMAT, plu: 1234, value: 1250 });
  });

  it('gana el prefijo más largo: 28 trae precio y 2 peso', () => {
    const price: ScaleLabelFormat = {
      prefix: '28',
      pluLength: 5,
      valueLength: 5,
      valueKind: 'PRICE',
    };
    const formats = [DEFAULT_SCALE_LABEL_FORMAT, price];
    // 28 05670 00850 3 → PLU 5670, $850.
    expect(parseScaleLabel('2805670008503', formats)).toEqual({
      format: price,
      plu: 5670,
      value: 850,
    });
    expect(parseScaleLabel('2001234012508', formats)?.format).toBe(
      DEFAULT_SCALE_LABEL_FORMAT,
    );
  });

  it('PLU de 6 dígitos sin relleno', () => {
    const six: ScaleLabelFormat = {
      prefix: '2',
      pluLength: 6,
      valueLength: 5,
      valueKind: 'WEIGHT',
    };
    // 2 012345 12345 8.
    expect(parseScaleLabel('2012345123458', [six])).toMatchObject({
      plu: 12345,
      value: 12345,
    });
  });

  it('un código que no empieza con el prefijo, o que no es EAN-13, no es etiqueta', () => {
    const formats = [DEFAULT_SCALE_LABEL_FORMAT];
    expect(parseScaleLabel('7702004003508', formats)).toBeNull();
    expect(parseScaleLabel('20012340', formats)).toBeNull();
    expect(parseScaleLabel('', [])).toBeNull();
  });

  it('ignora formatos que no caben en 13 dígitos', () => {
    const tooLong: ScaleLabelFormat = {
      prefix: '29',
      pluLength: 6,
      valueLength: 6,
      valueKind: 'WEIGHT',
    };
    expect(isValidScaleLabelFormat(tooLong)).toBe(false);
    expect(isValidScaleLabelFormat(DEFAULT_SCALE_LABEL_FORMAT)).toBe(true);
    expect(parseScaleLabel('2912345612345', [tooLong])).toBeNull();
  });
});
