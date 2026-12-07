import { decodeEscPos } from '../testing';
import { drawerPulseBytes, EscPosBuilder, EscPosError } from './escpos';
import {
  GENERIC_58MM,
  GENERIC_80MM,
  type PrinterProfile,
} from './printer-profile';
import { encodeText } from './text-encoding';

const hex = (bytes: Uint8Array | number[]) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

describe('encodeText', () => {
  it('codifica tildes, ñ, ¿ ¡ y € en CP858', () => {
    expect(hex(encodeText('áéíóúÁÉÍÓÚñÑüÜ¿¡€°', 'cp858'))).toBe(
      'a0 82 a1 a2 a3 b5 90 d6 e0 e9 a4 a5 81 9a a8 ad d5 f8',
    );
  });

  it('codifica tildes, ñ y € en Windows-1252', () => {
    expect(hex(encodeText('áÑ€¿', 'cp1252'))).toBe('e1 d1 80 bf');
  });

  it('normaliza tildes compuestas (NFD) antes de codificar', () => {
    expect(encodeText('á', 'cp858')).toEqual([0xa0]);
  });

  it('translitera lo que no está en la página y pone ? a lo demás', () => {
    expect(String.fromCharCode(...encodeText('ãõ✓', 'cp858'))).toBe('ao?');
  });

  it('elimina caracteres de control: un nombre no puede inyectar comandos', () => {
    // ESC p 0 25 abriría el cajón; GS V 66 cortaría el papel. Quitar los
    // bytes de control (ESC, NUL, EM, GS, LF, DEL) los deja como texto inofensivo.
    const name = 'Arroz\x1bp\x00\x19\x1dVB\nX\x7f';
    expect(String.fromCharCode(...encodeText(name, 'cp858'))).toBe('ArrozpVBX');
  });
});

describe('EscPosBuilder', () => {
  it('init reinicia y elige la tabla de códigos del perfil', () => {
    expect(hex(new EscPosBuilder(GENERIC_80MM).init().build())).toBe(
      '1b 40 1b 74 13',
    );
    const cp1252: PrinterProfile = {
      ...GENERIC_80MM,
      codePage: { name: 'cp1252', escTable: 16 },
    };
    expect(hex(new EscPosBuilder(cp1252).init().build())).toBe(
      '1b 40 1b 74 10',
    );
  });

  it('formato: alineación, negrita, tamaño, avance y salto de línea', () => {
    const bytes = new EscPosBuilder(GENERIC_80MM)
      .align('center')
      .bold(true)
      .size(2, 2)
      .line('Ñ')
      .feed(3)
      .build();
    expect(hex(bytes)).toBe('1b 61 01 1b 45 01 1d 21 11 a5 0a 1b 64 03');
  });

  it('rechaza tamaños de carácter fuera de 1 a 8', () => {
    expect(() => new EscPosBuilder(GENERIC_80MM).size(0, 1)).toThrow(
      EscPosError,
    );
    expect(() => new EscPosBuilder(GENERIC_80MM).size(1, 9)).toThrow(
      EscPosError,
    );
  });

  it('QR nativo modelo 2 con GS ( k', () => {
    const bytes = new EscPosBuilder(GENERIC_80MM)
      .qr('ABC', { moduleSize: 6 })
      .build();
    expect(hex(bytes)).toBe(
      [
        '1d 28 6b 04 00 31 41 32 00', // modelo 2
        '1d 28 6b 03 00 31 43 06', // módulo 6
        '1d 28 6b 03 00 31 45 31', // corrección M
        '1d 28 6b 06 00 31 50 30 41 42 43', // guardar "ABC" (3 + 3)
        '1d 28 6b 03 00 31 51 30', // imprimir
      ].join(' '),
    );
  });

  it('QR: la longitud usa dos bytes (pL pH) para datos largos', () => {
    const data = 'x'.repeat(300);
    const decoded = decodeEscPos(
      new EscPosBuilder(GENERIC_80MM).qr(data).build(),
      {
        width: 48,
      },
    );
    expect(decoded.qrPrinted).toEqual([data]);
  });

  it('QR: rechaza vacío, no ASCII y demasiado largo', () => {
    const b = new EscPosBuilder(GENERIC_80MM);
    expect(() => b.qr('')).toThrow(EscPosError);
    expect(() => b.qr('café')).toThrow(EscPosError);
    expect(() => b.qr('x'.repeat(2954))).toThrow(EscPosError);
  });

  it('QR: falla si la impresora no lo soporta', () => {
    const noQr: PrinterProfile = { ...GENERIC_58MM, qr: 'none' };
    expect(() => new EscPosBuilder(noQr).qr('ABC')).toThrow(/no soporta QR/);
  });

  it('corte parcial, total o solo avance según el perfil', () => {
    expect(hex(new EscPosBuilder(GENERIC_80MM).cut().build())).toBe(
      '1d 56 42 03',
    );
    const full: PrinterProfile = { ...GENERIC_80MM, cut: 'full' };
    expect(hex(new EscPosBuilder(full).cut().build())).toBe('1d 56 41 03');
    const none: PrinterProfile = { ...GENERIC_80MM, cut: 'none' };
    expect(hex(new EscPosBuilder(none).cut().build())).toBe('1b 64 04');
  });

  it('pulso del cajón en unidades de 2 ms', () => {
    expect(hex(drawerPulseBytes(GENERIC_80MM))).toBe(
      '1b 40 1b 74 13 1b 70 00 32 fa',
    );
  });
});
