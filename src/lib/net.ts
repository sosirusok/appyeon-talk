import type { AdminApi, Bye, ErrCode, EventKind, EventMap, GuestApi, OpenApi } from '../../shared/types';
import { reopen } from './again';

export class ApiError extends Error {
  constructor(
    public code: ErrCode | 'net' | 'photo' | 'push',
    public at?: number,
  ) {
    super(code);
  }
}

/** 재시도 가능한 일시 오류 */
export const shaky = (e: unknown) => e instanceof ApiError && ['net', 'server', 'setup'].includes(e.code);

/** 멱등 요청에 한해 secs초 동안 재시도 */
export async function insist<T>(f: () => Promise<T>, secs: number): Promise<T> {
  const end = Date.now() + secs * 1000;
  for (let rest = 700; ; rest = Math.min(rest * 1.5, 4000))
    try {
      return await f();
    } catch (e) {
      if (!shaky(e) || Date.now() + rest > end) throw e;
      await new Promise((ok) => setTimeout(ok, rest));
    }
}

type Kind = 'guest' | 'admin';
type In<A, M extends keyof A> = A[M] extends [infer I, unknown] ? I : never;
type Out<A, M extends keyof A> = A[M] extends [unknown, infer O] ? O : never;

/**
 * 방화벽 확인 페이지로 대체된 요청만 재전송.
 * 차단이 지속되면 페이지를 다시 로드해 인증 진행.
 */
export async function post<T>(path: string, headers: Record<string, string>, body: BodyInit, secs = 12): Promise<T> {
  for (const rest of [400, 1000, 2200, 0]) {
    const r = await fetch(path, { method: 'POST', headers, body, signal: AbortSignal.timeout(secs * 1000) }).catch(() => {
      throw new ApiError('net');
    });
    if (r.headers.get('x-vercel-mitigated') === 'challenge') {
      if (rest) await new Promise((ok) => setTimeout(ok, rest * (0.7 + Math.random() * 0.6)));
      continue;
    }
    const j = (await r.json().catch(() => ({ x: 'net' }))) as { a?: T; x?: ErrCode; at?: number };
    if (j.x) throw new ApiError(j.x, j.at);
    return j.a as T;
  }
  // 화면 전환 중 오류 무시
  if (reopen()) return new Promise(() => {});
  throw new ApiError('net');
}
const send = <T>(path: string, body: unknown) => post<T>(path, { 'content-type': 'application/json' }, JSON.stringify(body));

// 단일 요청. seatOnce는 좌석 토큰 필수
export const once = <M extends keyof OpenApi>(m: M, p: In<OpenApi, M>) => send<Out<OpenApi, M>>('/api/rpc', { k: 'guest', m, p });
export const seatOnce = <M extends keyof GuestApi>(t: string, m: M, p: In<GuestApi, M>) => send<Out<GuestApi, M>>('/api/rpc', { k: 'guest', m, p, t });
export const adminOnce = <M extends keyof AdminApi>(m: M, p: In<AdminApi, M>, t?: string) => send<Out<AdminApi, M>>('/api/rpc', { k: 'admin', m, p, t });

export type NetState = 'on' | 'wait' | 'off';
export interface Hooks<S> {
  snap(s: S): void;
  event<K extends EventKind>(k: K, d: EventMap[K]): void;
  bye(b: Bye): void;
  net(s: NetState): void;
}

interface Pending {
  ok(v: never): void;
  no(e: Error): void;
  m: string;
  p: unknown;
  timer: number;
}

/**
 * 실시간 연결 및 복구 정책
 * 재연결 시 마지막 수신 번호 이후부터 동기화.
 * 서버 교체 시 새 연결 확보 후 기존 연결 종료.
 * 응답 지연 시 HTTP 재전송. cid 기준 메시지 중복 방지.
 * WebSocket 사용 불가 시 2초 간격 폴링.
 */
export class Link<Api, S extends { seq: number }> {
  private ws: WebSocket | null = null;
  private dialing: WebSocket | null = null;
  private seq: number | null = null;
  private heard = 0;
  private tries = 0;
  private retry = 0;
  private poll = 0;
  private polling = false;
  private dog = 0;
  private n = 0;
  private wait = new Map<number, Pending>();
  private over = false;
  private state: NetState = 'wait';
  /** 퇴장 안내를 이미 받았는지 */
  private said = false;

  constructor(
    private kind: Kind,
    private token: string,
    private on: Hooks<S>,
  ) {}

  start() {
    addEventListener('online', this.back);
    addEventListener('offline', this.lost);
    addEventListener('pageshow', this.wake);
    addEventListener('pagehide', this.hide);
    document.addEventListener('visibilitychange', this.look);
    this.dog = window.setInterval(this.guard, 5000);
    this.dial();
  }

  stop() {
    this.over = true;
    removeEventListener('online', this.back);
    removeEventListener('offline', this.lost);
    removeEventListener('pageshow', this.wake);
    removeEventListener('pagehide', this.hide);
    document.removeEventListener('visibilitychange', this.look);
    clearInterval(this.dog);
    clearTimeout(this.retry);
    clearTimeout(this.poll);
    for (const w of [this.ws, this.dialing]) w?.close();
    this.ws = this.dialing = null;
    for (const p of this.wait.values()) p.no(new ApiError('gone'));
    this.wait.clear();
  }

  /** 퇴장 취소 등에 따른 전체 재동기화 */
  restart() {
    this.seq = null;
    this.drop();
    this.dial();
  }

  get live() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  call<M extends keyof Api & string>(m: M, p: In<Api, M>): Promise<Out<Api, M>> {
    if (!this.live) return send('/api/rpc', { k: this.kind, t: this.token, m, p });
    const id = ++this.n;
    return new Promise((ok, no) => {
      const timer = window.setTimeout(() => {
        // 응답 지연 시 연결 상태 확인
        this.resend(id);
        this.poke(true);
      }, 4000);
      this.wait.set(id, { ok: ok as (v: never) => void, no, m, p, timer });
      this.ws!.send(JSON.stringify(['r', id, m, p]));
    });
  }

  /** 재전송 대상에서 제외되는 신호 */
  hint<M extends keyof Api & string>(m: M, p: In<Api, M>) {
    if (this.live) this.ws!.send(JSON.stringify(['r', 0, m, p]));
  }

  // 연결

  private dial() {
    if (this.over || this.dialing) return;
    clearTimeout(this.retry);
    const ws = (this.dialing = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`));
    const slow = window.setTimeout(() => ws.close(), 9000);
    let ready = false;

    ws.onopen = () =>
      ws.send(JSON.stringify(['hello', { k: this.kind, t: this.token, since: this.seq ?? undefined, vis: document.visibilityState === 'visible' }]));

    ws.onmessage = (e: MessageEvent<string>) => {
      this.heard = Date.now();
      if (this.ws === ws) this.tell('on');
      const m = JSON.parse(e.data) as [string, ...never[]];
      if (!ready && (m[0] === 'snap' || m[0] === 'ok')) {
        ready = true;
        clearTimeout(slow);
        this.swap(ws);
      }
      this.take(ws, m);
    };

    ws.onclose = (e) => {
      clearTimeout(slow);
      if (this.dialing === ws) this.dialing = null;
      const mine = this.ws === ws;
      if (mine) this.ws = null;
      if (this.over) return;
      if (e.code === 4001) {
        if (!this.said) this.on.bye({ why: 'unknown' });
        return;
      }
      if (mine) {
        for (const id of [...this.wait.keys()]) this.resend(id);
        this.tell(navigator.onLine === false ? 'off' : 'wait');
        this.again(250);
      } else if (!this.ws) {
        this.tries++;
        this.tell(navigator.onLine === false ? 'off' : 'wait');
        if (this.tries === 3) void this.sync();
        this.again(Math.min(8000, 500 * 1.8 ** this.tries));
      }
    };
  }

  private swap(ws: WebSocket) {
    const old = this.ws;
    this.ws = ws;
    this.dialing = null;
    this.tries = 0;
    clearTimeout(this.poll);
    this.poll = 0;
    if (old) {
      // 기존 연결의 미수신 응답 대기
      window.setTimeout(() => old.close(1000), 1500);
    }
    this.tell('on');
  }

  private tell(s: NetState) {
    if (s === this.state) return;
    this.state = s;
    this.on.net(s);
  }

  /** 동시 재접속 분산을 위한 무작위 지연 */
  private again(ms: number) {
    clearTimeout(this.retry);
    this.retry = window.setTimeout(() => this.dial(), ms * (0.7 + Math.random() * 0.6));
  }

  private drop() {
    const old = this.ws;
    this.ws = null;
    if (old) {
      old.onclose = old.onmessage = null;
      old.close();
      for (const id of [...this.wait.keys()]) this.resend(id);
    }
  }

  private take(ws: WebSocket, m: [string, ...never[]]) {
    const [t, a, b, c] = m as [string, never, never, never];
    if (t === 'snap') {
      this.seq = (a as S).seq;
      this.on.snap(a);
    } else if (t === 'e') {
      const seq = a as number;
      if (seq && this.seq !== null && seq <= this.seq) return;
      if (seq) this.seq = seq;
      if (b === 'bye') this.said = true;
      if (b === 'back') this.said = false;
      this.on.event(b as EventKind, c);
    } else if (t === 'a' || t === 'x') {
      const p = this.wait.get(a);
      if (!p) return;
      clearTimeout(p.timer);
      this.wait.delete(a);
      if (t === 'a') p.ok(b);
      else p.no(new ApiError(b, (c as number | null) ?? undefined));
    } else if (t === 'h') ws.send('["h"]');
    else if (t === 'renew') this.dial();
    else if (t === 'stale') this.restart();
    else if (t === 'bye') {
      this.said = true;
      this.on.bye(a);
      this.over = true;
    }
  }

  private resend(id: number) {
    const p = this.wait.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.wait.delete(id);
    send<never>('/api/rpc', { k: this.kind, t: this.token, m: p.m, p: p.p }).then(p.ok, p.no);
  }

  // 연결 상태 확인

  /** 화면 및 네트워크 복귀 시 연결 확인. sure는 최근 수신 여부 무시. */
  private poke(sure = false) {
    if (this.over) return;
    if (!this.live) {
      this.tries = 0;
      this.dial();
      return;
    }
    if (!sure && Date.now() - this.heard < 8000) return;
    const ws = this.ws!;
    const at = this.heard;
    ws.send('["h",1]');
    window.setTimeout(() => {
      if (this.ws === ws && this.heard === at) {
        this.drop();
        this.tell('wait');
        this.dial();
      }
    }, 2500);
  }
  private wake = () => this.poke();
  private back = () => this.poke(true);
  private lost = () => this.tell('off');

  private look = () => {
    const vis = document.visibilityState === 'visible';
    if (this.live) this.ws!.send(JSON.stringify(['v', vis ? 1 : 0]));
    if (vis) this.poke();
  };

  private hide = () => {
    if (this.over) return;
    this.drop();
  };

  private guard = () => {
    if (this.live && Date.now() - this.heard > 45_000) {
      this.drop();
      this.tell('wait');
      this.dial();
    }
  };

  private async sync() {
    // 화면 복귀 시 중복 실행 방지
    clearTimeout(this.poll);
    if (this.over || this.ws || this.polling) return;
    this.polling = true;
    try {
      const r = await send<{ snap?: S; seq?: number; list?: [string, number, EventKind, never][]; bye?: Bye }>('/api/sync', {
        k: this.kind,
        t: this.token,
        since: this.seq ?? undefined,
        vis: document.visibilityState === 'visible',
      });
      if (this.over || this.ws) return;
      if (r.bye) {
        this.on.bye(r.bye);
        // 퇴장 취소 기한까지 상태 조회
        if (!r.bye.undo) return;
      }
      if (r.snap) {
        this.seq = r.snap.seq;
        this.on.snap(r.snap);
      }
      for (const [, seq, k, d] of r.list ?? []) {
        if (this.seq !== null && seq <= this.seq) continue;
        this.seq = seq;
        this.on.event(k, d);
        // 퇴장 취소 후 전체 동기화
        if (this.seq === null) break;
      }
      if (r.seq && this.seq !== null) this.seq = Math.max(this.seq, r.seq);
      this.tell('on');
    } catch {
      this.tell('off');
    } finally {
      this.polling = false;
    }
    this.poll = window.setTimeout(() => void this.sync(), 2000);
  }
}
