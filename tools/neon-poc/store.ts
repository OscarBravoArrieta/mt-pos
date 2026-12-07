// Estado y resultados de la prueba en tools/neon-poc/.data/ (ignorado por git).
// Solo ids de proyecto y mediciones: nunca URLs ni contraseñas (regla 13).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DATA_DIR = join(import.meta.dirname, '.data');
export const PREFIX = 'mtpos-poc-';

export interface ProvisionedProject {
  readonly id: string;
  readonly name: string;
  readonly regionId: string;
  /** Respuesta de POST /projects. */
  readonly createMs: number;
  /** Hasta que terminan las operaciones (cómputo listo). */
  readonly readyMs: number;
  /** Primera consulta en el cómputo recién creado (conexión + SELECT 1). */
  readonly firstQueryMs: number;
}

export interface State {
  projects: ProvisionedProject[];
}

export function loadState(): State {
  const file = join(DATA_DIR, 'state.json');
  if (!existsSync(file)) return { projects: [] };
  return JSON.parse(readFileSync(file, 'utf8')) as State;
}

export function saveState(state: State): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(join(DATA_DIR, 'state.json'), JSON.stringify(state, null, 2));
}

/** Guarda el resultado de una medición con fecha en el nombre. */
export function saveResult(kind: string, result: unknown): string {
  mkdirSync(DATA_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(DATA_DIR, `${kind}-${stamp}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2));
  return file;
}

export interface Summary {
  readonly n: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
}

export function summarize(values: readonly number[]): Summary {
  if (!values.length) return { n: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const round = (v: number) => Math.round(v);
  return {
    n: sorted.length,
    min: round(sorted[0]),
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted[sorted.length - 1]),
    mean: round(sorted.reduce((s, v) => s + v, 0) / sorted.length),
  };
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name} en .env (ver .env.example)`);
  return value;
}
