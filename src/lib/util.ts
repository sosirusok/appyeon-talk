import { useEffect, useState } from 'react';

/** 서버 및 기기 간 시각 차이 */
let skew = 0;
export const setSkew = (serverNow: number) => void (skew = serverNow - Date.now());
export const now = () => Date.now() + skew;

export const cid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`);

export function clock(at: number): string {
  const d = new Date(at);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ago(at: number): string {
  const m = Math.floor((now() - at) / 60_000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}

export function span(mins: number): string {
  const all = Math.round(mins);
  const h = Math.floor(all / 60);
  const m = all % 60;
  return h ? (m ? `${h}시간 ${m}분` : `${h}시간`) : `${Math.max(1, m)}분`;
}

/** 주기적 렌더링 */
export function useTick(ms: number, on = true) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms, on]);
}

export const save = {
  get<T>(k: string): T | null {
    try {
      const v = localStorage.getItem(`tt.${k}`);
      return v === null ? null : (JSON.parse(v) as T);
    } catch {
      return null;
    }
  },
  set(k: string, v: unknown) {
    try {
      if (v === null || v === undefined) localStorage.removeItem(`tt.${k}`);
      else localStorage.setItem(`tt.${k}`, JSON.stringify(v));
    } catch {
      /* 저장소 접근 불가 시 메모리만 사용 */
    }
  },
};

/** 차단 및 중복 입장 판정용 기기 식별자 */
export function deviceId(): string {
  let d = save.get<string>('device');
  if (!d) {
    d = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    save.set('device', d);
  }
  return d;
}

export const buzz = (p: number | number[] = 12) => void navigator.vibrate?.(p);
