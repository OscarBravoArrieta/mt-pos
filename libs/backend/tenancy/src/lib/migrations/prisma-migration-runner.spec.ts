import { forSchemaEngine } from './prisma-migration-runner';

describe('forSchemaEngine', () => {
  it('traduce verify-full a require + sslaccept=strict y conserva lo demás', () => {
    const url = new URL(
      forSchemaEngine(
        'postgresql://app:secret@ep-x.us-east-2.aws.neon.tech/neondb?sslmode=verify-full&connect_timeout=30',
      ),
    );
    expect(url.searchParams.get('sslmode')).toBe('require');
    expect(url.searchParams.get('sslaccept')).toBe('strict');
    expect(url.searchParams.get('connect_timeout')).toBe('30');
    expect(url.password).toBe('secret');
  });

  it('endurece también un require suelto', () => {
    const url = new URL(
      forSchemaEngine('postgresql://a:b@h.example.com/db?sslmode=require'),
    );
    expect(url.searchParams.get('sslaccept')).toBe('strict');
  });

  it('deja igual una base local sin sslmode', () => {
    const local = 'postgresql://a:b@localhost:5432/t1?connect_timeout=30';
    expect(forSchemaEngine(local)).toBe(local);
  });
});
