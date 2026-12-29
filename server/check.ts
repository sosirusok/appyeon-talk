import { clean } from '../shared/rules.js';
import { Fail } from './db.js';

type Check<T> = (x: unknown) => T;
const bad = (): never => {
  throw new Fail('bad');
};

export const str =
  (min: number, max: number): Check<string> =>
  (x) =>
    typeof x === 'string' && x.length >= min && x.length <= max ? x : bad();

/** 정규화 후 빈 문자열 거부 */
export const text =
  (max: number, o: { lines?: boolean; empty?: boolean } = {}): Check<string> =>
  (x) => {
    if (typeof x !== 'string' || x.length > max * 12 + 100) return bad();
    const s = clean(x, max, o.lines);
    return s || o.empty ? s : bad();
  };

export const int =
  (min: number, max: number): Check<number> =>
  (x) =>
    typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : bad();

export const bool: Check<boolean> = (x) => (typeof x === 'boolean' ? x : bad());

export const one =
  <const T extends string>(...list: T[]): Check<T> =>
  (x) =>
    list.includes(x as T) ? (x as T) : bad();

export const uuid: Check<string> = (x) =>
  typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x) ? x : bad();

export const id: Check<number> = int(1, Number.MAX_SAFE_INTEGER);

export const opt =
  <T>(c: Check<T>): Check<T | undefined> =>
  (x) =>
    x === undefined ? undefined : c(x);

export const nil =
  <T>(c: Check<T>): Check<T | null> =>
  (x) =>
    x === null ? null : c(x);

export const list =
  <T>(c: Check<T>, max: number): Check<T[]> =>
  (x) =>
    Array.isArray(x) && x.length <= max ? x.map(c) : bad();

export const any: Check<unknown> = (x) => x;

type Shape = Record<string, Check<unknown>>;
type Out<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> };

/** 허용된 필드만 반환 */
export function take<S extends Shape>(raw: unknown, shape: S): Out<S> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad();
  const o = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(shape)) {
    const v = shape[k]!(Object.hasOwn(o, k) ? o[k] : undefined);
    if (v !== undefined) out[k] = v;
  }
  return out as Out<S>;
}
