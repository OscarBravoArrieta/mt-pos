import { withMigrationLockTimeout } from './lock-timeout';

const options = (url: string | undefined) =>
  new URL(url ?? '').searchParams.get('options');

describe('withMigrationLockTimeout', () => {
  it('agrega -c lock_timeout=10s a la URL directa', () => {
    const url = withMigrationLockTimeout(
      'postgresql://user:secret@ep-x.neon.tech/neondb?sslmode=require&sslaccept=strict',
    );
    expect(options(url)).toBe('-c lock_timeout=10s');
    // Conserva lo demás: credenciales, base y TLS.
    const parsed = new URL(url ?? '');
    expect(parsed.username).toBe('user');
    expect(parsed.password).toBe('secret');
    expect(parsed.pathname).toBe('/neondb');
    expect(parsed.searchParams.get('sslmode')).toBe('require');
    expect(parsed.searchParams.get('sslaccept')).toBe('strict');
  });

  it('suma la opción a un options que ya existe', () => {
    const url = withMigrationLockTimeout(
      'postgresql://u:p@localhost:5432/db?options=-c%20search_path%3Dpublic',
    );
    expect(options(url)).toBe('-c search_path=public -c lock_timeout=10s');
  });

  it('no toca una URL que ya fija lock_timeout', () => {
    const original =
      'postgresql://u:p@localhost:5432/db?options=-c%20lock_timeout%3D30s';
    expect(withMigrationLockTimeout(original)).toBe(original);
  });

  it('sin URL devuelve undefined', () => {
    expect(withMigrationLockTimeout(undefined)).toBeUndefined();
    expect(withMigrationLockTimeout('')).toBeUndefined();
  });

  it('acepta otro tope', () => {
    expect(
      options(withMigrationLockTimeout('postgresql://u:p@h/db', '5s')),
    ).toBe('-c lock_timeout=5s');
  });
});
