import { useRef, useSyncExternalStore } from 'react';

export interface Store<S> {
  get(): S;
  set(patch: Partial<S> | ((s: S) => Partial<S>)): void;
  sub(f: () => void): () => void;
  <T>(pick: (s: S) => T): T;
}

/** 선택자 기반 상태 구독 */
export function create<S extends object>(init: S): Store<S> {
  let s = init;
  const subs = new Set<() => void>();
  const sub = (f: () => void) => {
    subs.add(f);
    return () => void subs.delete(f);
  };
  const use = <T,>(pick: (s: S) => T): T => {
    const last = useRef<{ v: T } | null>(null);
    return useSyncExternalStore(sub, () => {
      const v = pick(s);
      if (last.current && same(last.current.v, v)) return last.current.v;
      last.current = { v };
      return v;
    });
  };
  return Object.assign(use, {
    get: () => s,
    set(patch: Partial<S> | ((s: S) => Partial<S>)) {
      s = { ...s, ...(typeof patch === 'function' ? patch(s) : patch) };
      for (const f of [...subs]) f();
    },
    sub,
  });
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/** 내용이 같은 배열 및 객체 재생성에 따른 반복 렌더링 방지 */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  if (plain(a) && plain(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && Object.is(a[k], b[k]));
  }
  return false;
}
