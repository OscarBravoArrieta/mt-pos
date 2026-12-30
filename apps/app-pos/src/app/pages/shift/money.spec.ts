import { formatAmount, parseAmount } from './money';

describe('parseAmount', () => {
  it.each([
    ['100000', '100000'],
    ['$ 100.000', '100000'],
    ['1.250.300,5', '1250300.5'],
    ['0', '0'],
  ])('%s → %s', (text, value) => expect(parseAmount(text)).toBe(value));

  it.each(['', '100.50', '1.00', '-5', '1,234', 'abc', '10.0000'])(
    'no adivina «%s»',
    (text) => expect(parseAmount(text)).toBeNull(),
  );
});

describe('formatAmount', () => {
  it.each([
    ['100000.00', '$ 100.000'],
    ['-1250.50', '-$ 1.250,50'],
    ['0.00', '$ 0'],
    ['999', '$ 999'],
  ])('%s → %s', (value, text) => expect(formatAmount(value)).toBe(text));
});
