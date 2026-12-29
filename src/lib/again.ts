declare global {
  interface Window {
    /** 외부 스크립트 실패 시에도 실행되는 인라인 함수 */
    again?: (max: number) => boolean;
  }
}

/** 새로고침 횟수 제한(분당 max회) */
export const reopen = (max = 1) => document.visibilityState === 'visible' && !!window.again?.(max);

/** 탭별 세션 저장소 */
export const tab = {
  get<T>(k: string): T | null {
    try {
      return JSON.parse(sessionStorage.getItem(`tt.${k}`) ?? 'null') as T | null;
    } catch {
      return null;
    }
  },
  set(k: string, v: unknown) {
    try {
      if (v === null) sessionStorage.removeItem(`tt.${k}`);
      else sessionStorage.setItem(`tt.${k}`, JSON.stringify(v));
    } catch {
      /* 저장소 접근 불가 */
    }
  },
};

/** 모바일 탭 종료 대비 화면 비활성화 시 저장 */
export function onHide(f: () => void) {
  addEventListener('pagehide', f);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && f());
}
