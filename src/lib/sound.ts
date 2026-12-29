import { buzz, save } from './util';

/** Web Audio 효과음 */
let ctx: AudioContext | null = null;
export const soundOn = () => save.get<boolean>('sound') ?? true;
export const setSound = (on: boolean) => {
  save.set('sound', on);
  for (const f of ears) f();
};

const ears = new Set<() => void>();
function audio(): AudioContext | null {
  if (!soundOn()) return null;
  try {
    if (!ctx) {
      ctx = new AudioContext();
      ctx.onstatechange = () => ears.forEach((f) => f());
    }
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}
// 사용자 입력 시 중단된 오디오 컨텍스트 재개
for (const k of ['pointerup', 'touchend', 'click', 'keydown']) {
  addEventListener(k, () => void (ctx?.state !== 'running' && audio()), { capture: true, passive: true });
}

/** 알림음 재생 가능 여부 */
export const audible = () => !soundOn() || ctx?.state === 'running';
export function onAudible(f: () => void) {
  ears.add(f);
  audio();
  return () => void ears.delete(f);
}

/** 재생 차단 중 발생한 알림음은 대기열에서 제외 */
function play(f: (a: AudioContext, t: number) => void) {
  const a = audio();
  if (!a) return;
  if (a.state === 'running') return f(a, a.currentTime + 0.01);
  const at = Date.now();
  a.resume().then(
    () => Date.now() - at < 600 && f(a, a.currentTime + 0.01),
    () => {},
  );
}

function tone(a: AudioContext, hz: number, at: number, len: number, vol: number, type: OscillatorType = 'sine') {
  const o = a.createOscillator();
  const v = a.createGain();
  o.type = type;
  o.frequency.value = hz;
  v.gain.setValueAtTime(0, at);
  v.gain.linearRampToValueAtTime(vol, at + 0.006);
  v.gain.exponentialRampToValueAtTime(0.0001, at + len);
  o.connect(v).connect(a.destination);
  o.start(at);
  o.stop(at + len + 0.02);
}

/** 입장음 */
export const chime = () =>
  play((a, t) => {
    for (const [hz, at] of [
      [784, 0],
      [622, 0.34],
    ] as const) {
      tone(a, hz, t + at, 0.9, 0.16);
      tone(a, hz * 2, t + at, 0.5, 0.05);
      tone(a, hz * 3, t + at, 0.22, 0.02);
    }
  });

const last = new Map<string, number>();
/** 연속 알림의 중복 재생 방지 */
function busy(k: string, ms: number) {
  const t = performance.now();
  if (t - (last.get(k) ?? -ms) < ms) return true;
  last.set(k, t);
  return false;
}

/** 새 개인 메시지 */
export function ding(gap = 250) {
  if (busy('ding', gap)) return;
  buzz(18);
  play((a, t) => {
    tone(a, 1320, t, 0.09, 0.1, 'triangle');
    tone(a, 1760, t + 0.06, 0.16, 0.09, 'triangle');
  });
}

/** 유리잔 부딪는 소리 */
export function clink() {
  if (busy('clink', 110)) return;
  buzz([14, 40, 22]);
  play((a, t) => {
    for (const [hz, vol, len] of [
      [2637, 0.09, 0.55],
      [3951, 0.06, 0.42],
      [5274, 0.035, 0.3],
      [6644, 0.02, 0.18],
    ] as const) {
      tone(a, hz, t, len, vol);
      tone(a, hz * 1.013, t + 0.045, len * 0.8, vol * 0.6);
    }
  });
}

/** 직원 호출음 3회 재생 */
export function bell() {
  if (busy('bell', 700)) return;
  buzz([60, 60, 60]);
  play((a, t) => {
    for (let i = 0; i < 3; i++) {
      tone(a, 1175, t + i * 0.24, 0.2, 0.22, 'triangle');
      tone(a, 1568, t + i * 0.24 + 0.09, 0.22, 0.2, 'triangle');
    }
  });
}
