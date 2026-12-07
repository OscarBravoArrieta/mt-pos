import { createBridgeHardwarePort, toBridgeError } from './hardware-bridge';
import { PrinterError } from './hardware-port';

describe('toBridgeError', () => {
  it('no deja cruzar host ni puerto en errores de conexión', () => {
    for (const kind of ['offline', 'timeout', 'uncertain'] as const) {
      const result = toBridgeError(
        new PrinterError(kind, 'connect ECONNREFUSED 192.168.1.50:9100'),
      );
      expect(result).toMatchObject({ ok: false, kind });
      expect(result.ok || result.message).not.toMatch(/192\.168|9100/);
    }
  });

  it('conserva el mensaje de las validaciones', () => {
    expect(
      toBridgeError(new PrinterError('invalid', 'printerId inválido')),
    ).toEqual({ ok: false, kind: 'invalid', message: 'printerId inválido' });
  });

  it('un error desconocido sale como offline genérico', () => {
    const result = toBridgeError(new Error('EACCES /dev/usb/lp0'));
    expect(result).toMatchObject({ ok: false, kind: 'offline' });
    expect(result.ok || result.message).not.toContain('/dev');
  });
});

describe('createBridgeHardwarePort', () => {
  it('convierte el resultado del puente en PrinterError con su tipo', async () => {
    const port = createBridgeHardwarePort({
      listPrinters: async () => ({ ok: true, value: [] }),
      print: async () => ({
        ok: false,
        kind: 'uncertain',
        message: 'La conexión se cortó',
      }),
    });
    await expect(port.listPrinters()).resolves.toEqual([]);
    await expect(
      port.print('caja', new Uint8Array([27, 64])),
    ).rejects.toMatchObject({ name: 'PrinterError', kind: 'uncertain' });
  });
});
