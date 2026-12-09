import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
} from './env-single-tenant.resolver';
import { withVerifiedSsl } from './tenant-connection';

// URL de ejemplo, no real.
const SAMPLE =
  'postgresql://user:secret@ep-ejemplo-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

describe('withVerifiedSsl', () => {
  it('fija sslmode=verify-full y conserva los demás parámetros', () => {
    const url = new URL(withVerifiedSsl(SAMPLE));
    expect(url.searchParams.get('sslmode')).toBe('verify-full');
    expect(url.searchParams.get('channel_binding')).toBe('require');
    expect(url.hostname).toBe('ep-ejemplo-pooler.us-east-2.aws.neon.tech');
  });

  it('lo agrega si la URL no trae sslmode', () => {
    const url = new URL(withVerifiedSsl('postgresql://u:p@h/db'));
    expect(url.searchParams.get('sslmode')).toBe('verify-full');
  });
});

describe('EnvSingleTenantResolver', () => {
  it('devuelve la URL del tenant de prueba con SSL verificado', async () => {
    const resolver = new EnvSingleTenantResolver({
      TENANT_DATABASE_URL: SAMPLE,
    });
    const url = await resolver.resolveDatabaseUrl(POC_TENANT_ID);
    expect(new URL(url).searchParams.get('sslmode')).toBe('verify-full');
  });

  it('rechaza un tenant desconocido', async () => {
    const resolver = new EnvSingleTenantResolver({
      TENANT_DATABASE_URL: SAMPLE,
    });
    await expect(resolver.resolveDatabaseUrl('otro')).rejects.toThrow(
      'Tenant desconocido',
    );
  });

  it('falla con un mensaje claro si falta la variable, sin mostrar valores', async () => {
    const resolver = new EnvSingleTenantResolver({});
    await expect(resolver.resolveDatabaseUrl(POC_TENANT_ID)).rejects.toThrow(
      'Falta TENANT_DATABASE_URL',
    );
  });
});

describe('withVerifiedSsl', () => {
  it('no toca una base local (Docker, sin TLS)', () => {
    for (const host of ['localhost:5432', '127.0.0.1', '[::1]:5432']) {
      const url = `postgresql://a:b@${host}/db`;
      expect(withVerifiedSsl(url)).toBe(url);
    }
  });

  it('un host que solo empieza por localhost no cuenta como local', () => {
    const url = new URL(
      withVerifiedSsl('postgresql://a:b@localhost.evil.example/db'),
    );
    expect(url.searchParams.get('sslmode')).toBe('verify-full');
  });
});
