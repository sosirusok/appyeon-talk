import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import postgres from 'postgres';
import * as webpush from 'web-push';
import { TABLES } from '../shared/rules.js';
import type { Conf, FullConf } from '../shared/types.js';
import { env } from './env.js';
import { FUNCS_SQL, TABLES_SQL } from './schema.js';

export type Tx = postgres.TransactionSql<{ bigint: number }>;
type Sql = postgres.Sql<{ bigint: number }>;

const base = {
  onnotice() {},
  connect_timeout: 10,
  types: {
    // 번호와 시각은 Number의 안전 정수 범위 내에서 사용
    bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
  },
};

let pool: Sql | null = null;
export function db(): Sql {
  // 트랜잭션 풀러 호환을 위해 prepared statement 비활성화
  return (pool ??= postgres(env.db, { ...base, max: 5, idle_timeout: 20, prepare: false }) as unknown as Sql);
}

/** LISTEN 전용 직접 연결 */
export const listener = () => postgres(env.dbDirect || env.db, { ...base, max: 1 });

export type Ev = { to: string[]; k: string; d: unknown };

/**
 * 좌석 변경은 배타 잠금, 대화방 생성은 공유 잠금을 사용한다.
 * 잠금 순서는 rooms → seats → clock이며 트랜잭션 끝에 이벤트를 일괄 발행한다.
 * 유휴 트랜잭션은 5초 뒤 종료한다.
 */
export function tx<R>(fn: (t: Tx, ev: Ev[]) => Promise<R>, solo: boolean | 'room' = true): Promise<R> {
  return db().begin(async (t) => {
    await t`select set_config('idle_in_transaction_session_timeout', '5000', true), set_config('lock_timeout', '8000', true)`;
    if (solo === 'room') await t`select pg_advisory_xact_lock_shared(7701)`;
    else if (solo) await t`select pg_advisory_xact_lock(7701)`;
    const ev: Ev[] = [];
    const out = await fn(t as unknown as Tx, ev);
    if (ev.length) await t`select tt.emit(${t.json(ev as never)})`;
    return out;
  }) as Promise<R>;
}

// 스키마 초기화

const schemaId = createHash('sha256').update(TABLES_SQL + FUNCS_SQL).digest('hex').slice(0, 16);

export const DEFAULTS: FullConf = {
  shop: '압편',
  branch: '압구정편의점 부산서면점',
  notice: '',
  freeze: false,
  slow: 0,
  recheck: 3,
  wifi: '',
  first: 3,
  idle: 40,
  reset: 8,
  ask: 30,
  postMin: 90,
  entry: false,
  filter: true,
  words: [],
  phone: true,
  closedDay: null,
};

let booting: Promise<void> | null = null;
export function boot(): Promise<void> {
  return (booting ??= migrate().catch((e: unknown) => {
    booting = null;
    throw e;
  }));
}

async function migrate() {
  const sql = db();
  const have = await sql<{ id: string }[]>`select v ->> 'id' as id from tt.kv where k = 'schema'`.catch((e: { code?: string }) => {
    if (e.code === '42P01' || e.code === '3F000') return [];
    throw e;
  });
  if (have[0]?.id === schemaId) return;
  await sql.begin(async (t) => {
    await t`select pg_advisory_xact_lock(7700)`;
    // 대기 중 다른 인스턴스의 초기화가 끝났으면 DDL 재실행을 생략한다.
    const [ready] = await t`select to_regclass('tt.kv') is not null as present`;
    if (ready?.present) {
      const [current] = await t`select v ->> 'id' as id from tt.kv where k = 'schema'`;
      if (current?.id === schemaId) return;
    }
    await t.unsafe(TABLES_SQL);
    // 단일 트랜잭션 내에서 함수 교체
    await t.unsafe(`do $$ declare f record; begin
      for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'tt'
      loop execute 'drop function if exists ' || f.sig || ' cascade'; end loop; end $$`);
    await t.unsafe(FUNCS_SQL);
    for (let no = 1; no <= TABLES; no++) {
      await t`insert into tt.tables (no, code) values (${no}, ${newCode()}) on conflict (no) do nothing`;
    }
    await t`insert into tt.kv values ('conf', ${t.json(DEFAULTS as never)}) on conflict do nothing`;
    await t`insert into tt.kv values ('secret', ${t.json(randomBytes(32).toString('hex'))}) on conflict do nothing`;
    await t`insert into tt.kv values ('vapid', ${t.json(webpush.generateVAPIDKeys() as never)}) on conflict do nothing`;
    await t`insert into tt.jobs values ('sweep', 'epoch'), ('day', 'epoch') on conflict do nothing`;
    await t`insert into tt.kv values ('schema', ${t.json({ id: schemaId })}) on conflict (k) do update set v = excluded.v`;
  });
}

/** 혼동하기 쉬운 문자를 제외한 QR 코드 */
export function newCode(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXYZ2346789';
  return Array.from({ length: 12 }, () => abc[randomInt(abc.length)]).join('');
}

// 설정

type Keys = { conf: FullConf; secret: string; vapid: { publicKey: string; privateKey: string } };
let cache: { at: number; v: Keys } | null = null;
let loading: Promise<Keys> | null = null;

/** 설정 변경 알림 수신 시 캐시 무효화. 입장 판정은 fresh로 최신 설정을 조회한다. */
export async function keys(fresh = false): Promise<Keys> {
  if (!fresh && cache && Date.now() - cache.at < 5000) return cache.v;
  if (fresh) loading = null;
  return (loading ??= db()<{ k: string; v: never }[]>`select k, v from tt.kv where k in ('conf', 'secret', 'vapid')`
    .then((rows) => {
      const v = Object.fromEntries(rows.map((r) => [r.k, r.v])) as unknown as Keys;
      v.conf = { ...DEFAULTS, ...v.conf };
      cache = { at: Date.now(), v };
      return v;
    })
    .finally(() => (loading = null)));
}
export const conf = async (fresh = false) => (await keys(fresh)).conf;
export const dropConf = () => void (cache = null);

export function publicConf(c: FullConf): Conf {
  const { shop, branch, notice, freeze, slow, recheck, wifi, first } = c;
  return { shop, branch, notice, freeze, slow, recheck, wifi, first };
}

/** 마감 시각 기준 영업일 */
export const bizDay = (reset: number, now = Date.now()) => new Date(now + (9 - reset) * 3600e3).toISOString().slice(0, 10);

export function entryCode(secret: string, day: string): string {
  const n = createHmac('sha256', secret).update(`entry:${day}`).digest().readUInt32BE(0);
  return String(n % 10000).padStart(4, '0');
}

/** 직원용 설정, 영업일, 입장 코드 */
export function dayConf(conf: FullConf, secret: string) {
  const day = bizDay(conf.reset);
  return { conf, day, code: entryCode(secret, day) };
}

export const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
export const newToken = () => randomBytes(32).toString('base64url');

/** 클라이언트 오류 코드 */
export class Fail extends Error {
  constructor(
    public code: string,
    public at?: number,
  ) {
    super(code);
  }
}

export async function limit(key: string, max: number, secs: number) {
  const [r] = await db()<{ w: number }[]>`select tt.hit(${key}, ${max}, ${secs}) as w`;
  if (r && r.w > 0) throw new Fail('fast', r.w);
}

const sealKey = (secret: string) => createHash('sha256').update(`seal:${secret}`).digest();
/** 서버 전용 만료형 암호화 토큰 */
export function seal(secret: string, text: string, secs: number): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey(secret), iv);
  const body = Buffer.concat([c.update(JSON.stringify([Date.now() + secs * 1000, text])), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
export function unseal(secret: string, x: string): string | null {
  try {
    const b = Buffer.from(x, 'base64url');
    const d = createDecipheriv('aes-256-gcm', sealKey(secret), b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    const [until, text] = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()) as [number, string];
    return until > Date.now() ? text : null;
  } catch {
    return null;
  }
}

/** 제한 키별로 실패 횟수만 집계한다. 동시 요청도 한도를 넘지 않도록 검사 전에 증가시키고 성공 시 차감한다. */
export async function guess(key: string, max: number, secs: number, right: () => Promise<boolean>): Promise<boolean> {
  await limit(key, max, secs);
  if (!(await right())) return false;
  await db()`update tt.limits set n = greatest(0, n - 1) where k = ${key}`;
  return true;
}
