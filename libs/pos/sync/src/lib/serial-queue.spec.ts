import { createSerialQueue } from './serial-queue';

describe('createSerialQueue', () => {
  it('corre las tareas de a una, en orden, aunque una falle', async () => {
    const serial = createSerialQueue();
    const log: string[] = [];
    const step =
      (name: string, fail = false) =>
      async () => {
        log.push(`${name}:inicio`);
        await new Promise((r) => setTimeout(r, 5));
        log.push(`${name}:fin`);
        if (fail) throw new Error(name);
        return name;
      };
    const results = await Promise.allSettled([
      serial(step('a')),
      serial(step('b', true)),
      serial(step('c')),
    ]);
    expect(log).toEqual([
      'a:inicio',
      'a:fin',
      'b:inicio',
      'b:fin',
      'c:inicio',
      'c:fin',
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
  });
});
