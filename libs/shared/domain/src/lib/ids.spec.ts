import { isUuid, isUuidV7, newId } from './ids';

describe('newId', () => {
  it('genera UUIDv7', () => {
    expect(isUuidV7(newId())).toBe(true);
  });

  it('dentro de un mismo proceso, genera ids únicos y ordenados aunque compartan milisegundo', () => {
    // El orden no se garantiza entre procesos ni si el reloj retrocede:
    // el orden de los eventos sale de outbox.local_seq, no del id.
    const ids = Array.from({ length: 2000 }, () => newId());
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('isUuidV7 e isUuid', () => {
  it('isUuidV7 rechaza otras versiones y valores mal formados', () => {
    expect(isUuidV7('0193a3e0-7c2a-4f1b-9c3d-123456789abc')).toBe(false); // v4
    expect(isUuidV7('0193A3E0-7C2A-7F1B-9C3D-123456789ABC')).toBe(false); // mayúsculas
    expect(isUuidV7('no-es-un-uuid')).toBe(false);
  });

  it('isUuid acepta cualquier versión, pero no texto ni mayúsculas', () => {
    expect(isUuid('0193a3e0-7c2a-4f1b-9c3d-123456789abc')).toBe(true); // v4
    expect(isUuid(newId())).toBe(true);
    expect(isUuid('caja-1')).toBe(false);
    expect(isUuid('0193A3E0-7C2A-4F1B-9C3D-123456789ABC')).toBe(false);
  });
});
