import { NeonApiError, NeonClient } from './neon-client';

interface Call {
  method: string;
  url: string;
  body?: unknown;
  auth: string | null;
}

/** `fetch` falso: responde según la ruta y registra las llamadas. */
function fakeFetch(
  routes: Record<string, (call: Call) => { status: number; body?: unknown }>,
) {
  const calls: Call[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const call: Call = {
      method,
      url,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get('Authorization'),
    };
    calls.push(call);
    const path = url
      .replace('https://console.neon.tech/api/v2', '')
      .split('?')[0];
    const route = routes[`${method} ${path}`];
    const { status, body } = route
      ? route(call)
      : { status: 404, body: { message: 'no' } };
    return new Response(body === undefined ? '' : JSON.stringify(body), {
      status,
    });
  };
  return { calls, fetch: impl as typeof fetch };
}

const client = (f: typeof fetch) =>
  new NeonClient({
    apiKey: 'napi_prueba',
    fetch: f,
    sleep: async () => undefined,
  });

describe('NeonClient', () => {
  it('exige la llave y la manda solo en el encabezado', async () => {
    expect(() => new NeonClient({ apiKey: ' ' })).toThrow('NEON_API_KEY');
    const { calls, fetch } = fakeFetch({
      'GET /projects/count': () => ({ status: 200, body: { count: 7 } }),
    });
    expect(await client(fetch).countProjects()).toBe(7);
    expect(calls[0].auth).toBe('Bearer napi_prueba');
    expect(calls[0].url).not.toContain('napi_');
  });

  it('busca por nombre exacto, paginando', async () => {
    let page = 0;
    const { calls, fetch } = fakeFetch({
      'GET /projects': () =>
        ++page === 1
          ? {
              status: 200,
              body: {
                projects: [{ id: 'p1', name: 'mtpos-abc-viejo' }],
                pagination: { cursor: 'c1' },
              },
            }
          : {
              status: 200,
              body: {
                projects: [{ id: 'p2', name: 'mtpos-abc' }],
                pagination: { cursor: 'c2' },
              },
            },
    });
    expect(await client(fetch).findProjectByName('mtpos-abc')).toEqual({
      id: 'p2',
      name: 'mtpos-abc',
    });
    expect(new URL(calls[1].url).searchParams.get('cursor')).toBe('c1');
  });

  it('devuelve null si no hay proyecto con ese nombre', async () => {
    const { fetch } = fakeFetch({
      'GET /projects': () => ({
        status: 200,
        body: { projects: [{ id: 'p1', name: 'mtpos-abc-2' }] },
      }),
    });
    expect(await client(fetch).findProjectByName('mtpos-abc')).toBeNull();
  });

  it('crea con Postgres 18 y el cómputo pedido, y descarta las cadenas de la respuesta', async () => {
    const { calls, fetch } = fakeFetch({
      'POST /projects': () => ({
        status: 201,
        body: {
          project: { id: 'p9', name: 'mtpos-x' },
          branch: { id: 'br-9' },
          connection_uris: [{ connection_uri: 'postgresql://u:secreta@h/db' }],
        },
      }),
    });
    const project = await client(fetch).createProject({
      name: 'mtpos-x',
      regionId: 'aws-us-east-2',
      minComputeUnits: 0.25,
      maxComputeUnits: 1,
    });
    expect(project).toEqual({ id: 'p9', name: 'mtpos-x', branchId: 'br-9' });
    expect(JSON.stringify(project)).not.toContain('secreta');
    expect(calls[0].body).toEqual({
      project: {
        name: 'mtpos-x',
        region_id: 'aws-us-east-2',
        pg_version: 18,
        default_endpoint_settings: {
          autoscaling_limit_min_cu: 0.25,
          autoscaling_limit_max_cu: 1,
        },
      },
    });
  });

  it('reconoce el 422 de límite de proyectos', async () => {
    const { fetch } = fakeFetch({
      'POST /projects': () => ({
        status: 422,
        body: {
          code: 'PROJECTS_LIMIT_EXCEEDED',
          message: 'organization projects limit of 100 exceeded',
        },
      }),
    });
    const error = await client(fetch)
      .createProject({
        name: 'x',
        regionId: 'r',
        minComputeUnits: 0.25,
        maxComputeUnits: 0.25,
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NeonApiError);
    expect((error as NeonApiError).isProjectsLimit).toBe(true);
    expect((error as NeonApiError).message).toContain(
      'PROJECTS_LIMIT_EXCEEDED',
    );
    // Otro 422 no es límite.
    expect(
      new NeonApiError(422, 'SPENDING_LIMIT', 'otro').isProjectsLimit,
    ).toBe(false);
  });

  it('reintenta 429 y 423', async () => {
    let n = 0;
    const { calls, fetch } = fakeFetch({
      'GET /projects/count': () =>
        ++n < 3
          ? { status: n === 1 ? 429 : 423 }
          : { status: 200, body: { count: 1 } },
    });
    expect(await client(fetch).countProjects()).toBe(1);
    expect(calls).toHaveLength(3);
  });

  it('limpia URLs y contraseñas de los errores', async () => {
    const { fetch } = fakeFetch({
      'GET /projects/p1/connection_uri': () => ({
        status: 500,
        body: {
          message:
            'falló postgresql://u:secreta@ep-1.us-east-2.aws.neon.tech/db "password":"secreta"',
        },
      }),
    });
    const error = (await client(fetch)
      .connectionUri('p1', true)
      .catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain('secreta');
    expect(error.message).not.toContain('neon.tech');
    expect(error.message).toContain('GET /projects/p1/connection_uri');
  });

  it('espera las operaciones y falla si una falla', async () => {
    let n = 0;
    const { fetch } = fakeFetch({
      'GET /projects/p1/operations': () => ({
        status: 200,
        body: {
          operations: [
            {
              action: 'start_compute',
              status: ++n < 2 ? 'running' : 'finished',
            },
          ],
        },
      }),
      'GET /projects/p2/operations': () => ({
        status: 200,
        body: { operations: [{ action: 'start_compute', status: 'failed' }] },
      }),
    });
    await expect(
      client(fetch).waitForOperations('p1'),
    ).resolves.toBeUndefined();
    await expect(client(fetch).waitForOperations('p2')).rejects.toThrow(
      'start_compute falló',
    );
  });
});
