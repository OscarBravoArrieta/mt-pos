import {
  MobileBackendConfigError,
  validateMobileBackendUrl,
} from './backend-url';

describe('validateMobileBackendUrl', () => {
  it('acepta HTTPS y HTTP solo hacia el equipo de desarrollo', () => {
    expect(
      validateMobileBackendUrl('https://api.ejemplo.co/api/graphql').href,
    ).toBe('https://api.ejemplo.co/api/graphql');
    expect(
      validateMobileBackendUrl('http://localhost:3000/api/graphql').hostname,
    ).toBe('localhost');
  });

  it.each([
    'http://api.ejemplo.co/api/graphql',
    'http://192.168.1.10:3000/api/graphql',
    'http://10.0.2.2:3000/api/graphql',
    'https://usuario:clave@api.ejemplo.co/api/graphql',
    'no es una url',
  ])('rechaza %s', (raw) => {
    expect(() => validateMobileBackendUrl(raw)).toThrow(
      MobileBackendConfigError,
    );
  });
});
