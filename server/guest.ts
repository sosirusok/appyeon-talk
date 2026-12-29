import { randomUUID } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { badNick, FIX_SEX, hasSwear, label, mask, maskPhone, MAX, WHY } from '../shared/rules.js';
import type { ErrCode, FullConf, Gender, GuestApi, JoinOut, Me, Msg, OpenApi, Party, Post, Room, Turn } from '../shared/types.js';
import * as ck from './check.js';
import { bizDay, conf, db, entryCode, Fail, guess, hash, keys, limit, seal, tx, unseal, type Ev, type Tx } from './db.js';
import { guestGames, refreshGames } from './games.js';
import { flash } from './live.js';
import { cancel, claim, closeSession, hold, leave, moveAll, moveOne, prove, seatIn, settle, showMembers, showRooms, showTable, turn, withdraw } from './party.js';
import { notify, notifyDesk, validSub } from './push.js';

type Api = OpenApi & GuestApi;
type Out<M extends keyof Api> = Promise<Api[M][1]>;
const fail = (code: ErrCode, at?: number): never => {
  throw new Fail(code, at);
};

// 도배 방지

const buckets = new Map<string, { n: number; at: number }>();
/** 단시간 요청 제한 */
function pace(key: string, burst: number, perSec: number) {
  const now = Date.now();
  if (buckets.size > 5000) buckets.clear();
  const b = buckets.get(key) ?? { n: burst, at: now };
  b.n = Math.min(burst, b.n + ((now - b.at) / 1000) * perSec);
  b.at = now;
  buckets.set(key, b);
  if (b.n < 1) fail('fast', Math.ceil((1 - b.n) / perSec));
  b.n -= 1;
}

// 입장 전

const CODE = ck.str(4, 40);
const DEVICE = ck.str(16, 64);

async function tableOf(code: string) {
  const [r] = await db()<{ no: number; lock: boolean }[]>`select no, lock from tt.tables where code = ${code}`;
  return r ?? fail('nocode');
}

async function partyAt(no: number, device = ''): Promise<Party | null> {
  const rows = await db()<{ sid: string; at: number; seen: number; mine: boolean; who: Party['who'][number] }[]>`
    select s.id as sid, tt.ms(s.at) as at, tt.ms(case when m.live then now() else m.seen_at end) as seen,
      m.device = ${device} as mine, tt.who(m, s.no) || jsonb_build_object('on', m.live) as who
    from tt.sessions s join tt.members m on m.sid = s.id and m.left_at is null
    where s.no = ${no} and s.closed_at is null order by m.hidden, m.at`;
  if (!rows.length) return null;
  return { sid: rows[0]!.sid, at: rows[0]!.at, seen: Math.max(...rows.map((r) => r.seen)), mine: rows.some((r) => r.mine), who: rows.map((r) => r.who) };
}

async function banOf(device: string): Promise<number | null> {
  const [b] = await db()<{ until: number | null }[]>`
    select tt.ms(until) as until from tt.bans where device = ${device} and (until is null or until > now()) order by until desc nulls first limit 1`;
  return b ? (b.until ?? Number.MAX_SAFE_INTEGER) : null;
}

const closedNow = (c: FullConf) => c.closedDay === bizDay(c.reset);

async function peek(raw: unknown): Out<'peek'> {
  const p = ck.take(raw, { code: CODE, device: DEVICE });
  const [tb, c, ban] = await Promise.all([tableOf(p.code), conf(true), banOf(hash(p.device))]);
  return {
    now: Date.now(),
    no: tb.no,
    shop: c.shop,
    branch: c.branch,
    lock: tb.lock,
    closed: closedNow(c),
    code: c.entry,
    party: await partyAt(tb.no, hash(p.device)),
    ban,
  };
}

/** 기존 일행과 별도인 입장 요청은 turn에서 처리한다. 대기 중에는 ticket으로 처리 결과를 조회한다. */
async function join(raw: unknown, ip: string): Out<'join'> {
  const p = ck.take(raw, {
    code: CODE,
    nick: ck.text(MAX.nick),
    g: ck.one('m', 'f'),
    face: ck.int(0, 9999),
    device: DEVICE,
    mode: ck.one('with', 'new'),
    deny: ck.opt(ck.uuid),
    entry: ck.opt(ck.str(0, 8)),
    ticket: ck.opt(ck.uuid),
  });
  const [tb, c] = await Promise.all([tableOf(p.code), conf(true)]);
  const device = hash(p.device);
  if (tb.lock) fail('locked');
  if (closedNow(c)) fail('closed');
  const ban = await banOf(device);
  if (ban) fail('banned', ban);
  if (badNick(p.nick) || hasSwear(p.nick, c.words, c.filter)) fail('word');
  if (!p.ticket) {
    // 기기 식별자 위조에 대비해 공유 IP에도 별도 한도 적용
    if (c.entry) {
      const right = entryCode((await keys()).secret, bizDay(c.reset));
      // 매장 공용망의 일괄 차단 방지를 위해 IP 한도 완화
      const ok = await guess(`entry:${device}`, 8, 600, () => guess(`entry:${ip}`, 150, 600, async () => p.entry === right));
      if (!ok) fail('entry');
    }
    await limit(`join:${device}`, 20, 600);
    await limit(`join:${ip}`, 150, 600);
  }

  let asked: string[] = [];
  let both = false;
  const who = { nick: p.nick, g: p.g, face: p.face, device };
  const out = await tx(async (t, ev): Promise<JoinOut> => {
    const r = await turn(t, ev, c, tb.no, { ...who, mode: p.mode, deny: p.deny, ticket: p.ticket });
    ({ asked, both } = r);
    if (r.out) return r.out;
    const m = await seatIn(t, ev, c, tb.no, who);
    return { token: m.token, me: m.me as Me };
  });
  knock(asked, tb.no);
  if (both) tellBoth(tb.no);
  if ('wait' in out && out.wait.kind === 'back' && !p.ticket) tellDesk(`${tb.no}번 테이블 확인`, '나간 손님이 다시 들어오려고 해요', 'handover');
  return out;
}

/** 백그라운드 상태인 기존 손님에게 자리 확인 요청 */
function knock(ids: string[], no: number) {
  if (ids.length) waitUntil(notify(ids, { title: `아직 ${no}번 테이블에 계세요?`, body: '새 손님이 QR을 찍었어요. 눌러서 알려 주세요.', url: '/', tag: 'ask' }).catch((e: unknown) => console.error('push', e)));
}
const tellBoth = (no: number) => tellDesk(`${no}번 테이블 확인`, '새 손님이 왔는데 앞 손님도 아직 있대요', 'handover');
const tellDesk = (title: string, body: string, tag: string) => waitUntil(notifyDesk({ title, body, tag }).catch((e: unknown) => console.error('push', e)));

async function unjoin(raw: unknown): Out<'unjoin'> {
  const p = ck.take(raw, { ticket: ck.uuid });
  await tx(async (t, ev) => {
    const [h] = await t<{ id: string; sid: string; kind: 'new' | 'back' }[]>`
      select id, sid, kind from tt.handovers where ticket = ${hash(p.ticket)} and state in ('asking', 'claim', 'staff')`;
    if (h) await cancel(t, ev, h);
  });
  return null;
}

/** 홈 화면 앱으로 세션 인계 */
async function land(raw: unknown): Out<'land'> {
  const p = ck.take(raw, { h: ck.str(40, 400) });
  const token = unseal((await keys()).secret, p.h);
  return token ? { token } : fail('gone');
}

export const open: { [M in keyof OpenApi]: (raw: unknown, ip: string) => Out<M> } = { peek, join, unjoin, land };

// 입장 후

interface Ctx {
  mid: string;
  token: string;
}

async function mine(t: Tx | ReturnType<typeof db>, mid: string) {
  const [m] = await t<{ sid: string; no: number; device: string; nick: string; g: Gender; face: number; mute: boolean }[]>`
    select m.sid, s.no, m.device, m.nick, m.g, m.face, coalesce(m.mute_at > now(), false) as mute from tt.members m
    join tt.sessions s on s.id = m.sid and s.closed_at is null where m.id = ${mid} and m.left_at is null`;
  return m ?? fail('gone');
}

const meNow = async (t: Tx | ReturnType<typeof db>, mid: string) => {
  const [r] = await t<{ me: Me }[]>`select tt.me(m, s.no) as me from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${mid}`;
  return r?.me ?? fail('gone');
};

async function rescan(c: Ctx, raw: unknown): Out<'rescan'> {
  const p = ck.take(raw, { code: CODE });
  const [tb, m] = await Promise.all([tableOf(p.code), mine(db(), c.mid)]);
  if (tb.no !== m.no) return { same: false, no: tb.no, lock: tb.lock, party: await partyAt(tb.no) };
  const out = await tx(async (t, ev) => {
    await t`update tt.members set ok_at = now(), seen_at = now(), hidden = false where id = ${c.mid}`;
    const me = await meNow(t, c.mid);
    ev.push({ to: [`m:${c.mid}`], k: 'me', d: me });
    await showMembers(t, ev, [c.mid]);
    // 기존 손님의 재접속으로 대기 중인 자리 확인 요청 처리
    return { ok: me.ok, both: await prove(t, ev, me.sid) };
  });
  if (out.both) tellBoth(m.no);
  return { same: true, ok: out.ok, both: out.both > 0 };
}

async function move(c: Ctx, raw: unknown): Out<'move'> {
  const p = ck.take(raw, { code: CODE, all: ck.bool, mode: ck.opt(ck.one('with', 'new')), deny: ck.opt(ck.uuid), ticket: ck.opt(ck.uuid) });
  const tb = await tableOf(p.code);
  if (tb.lock) fail('locked');
  if (!p.ticket) await limit(`move:${c.mid}`, 10, 600);
  const f = await conf();
  let asked: string[] = [];
  let both = false;
  const out = await tx(async (t, ev): Promise<Turn | null> => {
    const m = await mine(t, c.mid);
    if (m.no === tb.no) return null;
    const r = await turn(t, ev, f, tb.no, { nick: m.nick, g: m.g, face: m.face, device: m.device, mode: p.mode ?? 'with', deny: p.deny, ticket: p.ticket });
    ({ asked, both } = r);
    if (r.out) {
      if ('wait' in r.out && r.out.wait.state !== 'staff') await hold(t, m.sid);
      return r.out;
    }
    await t`update tt.members set ok_at = now() where id = ${c.mid}`;
    if (p.all) await moveAll(t, ev, m.sid, tb.no);
    else await moveOne(t, ev, f, c.mid, tb.no);
    await withdraw(t, ev, m.device);
    return null;
  });
  knock(asked, tb.no);
  if (both) tellBoth(tb.no);
  return out ?? { t: tb.no };
}

interface Said {
  ok?: Msg;
  err?: ErrCode;
  at?: number;
  to?: string[];
  staff?: boolean | null;
  dup?: boolean;
}

async function speak(t: Tx | ReturnType<typeof db>, c: Ctx, f: FullConf, room: string | null, cid: string, kind: string, body: string, re?: number) {
  const [r] = await t<{ r: Said }[]>`
    select tt.say(${c.mid}::uuid, ${room}::uuid, ${cid}, ${kind}, ${body}, ${re ?? null}::bigint,
      ${f.freeze}::boolean, ${f.slow}::int, ${f.recheck}::int, ${f.first}::int) as r`;
  const s = r!.r;
  if (s.err) return fail(s.err, s.at);
  return s as Said & { ok: Msg };
}

function ring(s: Said & { ok: Msg }, room: string, first = false) {
  const who = s.ok.who;
  if (!who || s.dup) return;
  const name = label(who.t, who.nick);
  if (s.staff) tellDesk(`${who.t}번 테이블 호출`, s.ok.b.slice(0, 80), `r:${room}`);
  if (!s.to?.length) return;
  waitUntil(
    notify(s.to, {
      title: first ? `${name}님이 말을 걸었어요` : name,
      body: s.ok.k === 'cheers' ? '짠!' : s.ok.b.slice(0, 80),
      url: `/?r=${room}`,
      tag: `r:${room}`,
    }).catch((e: unknown) => console.error('push', e)),
  );
}

const CID = ck.str(8, 40);

async function say(c: Ctx, raw: unknown): Out<'say'> {
  const p = ck.take(raw, {
    r: ck.str(5, 36),
    cid: CID,
    b: ck.text(MAX.msg, { lines: true, empty: true }),
    k: ck.opt(ck.one('text', 'cheers')),
    re: ck.opt(ck.id),
  });
  const kind = p.k ?? 'text';
  const lobby = p.r === 'lobby';
  if (kind === 'text' && !p.b) fail('bad');
  pace(`say:${c.mid}`, 8, 1.5);
  const f = await conf();
  let body = kind === 'cheers' ? '' : mask(p.b, f.words, f.filter);
  if (lobby && f.phone) body = maskPhone(body);
  const room = lobby ? null : ck.uuid(p.r);
  const s = await speak(db(), c, f, room, p.cid, kind, body, p.re);
  if (room) ring(s, room);
  return s.ok;
}

async function dm(c: Ctx, raw: unknown): Out<'dm'> {
  const p = ck.take(raw, {
    to: ck.uuid,
    cid: CID,
    b: ck.text(MAX.msg, { lines: true, empty: true }),
    k: ck.opt(ck.one('text', 'cheers')),
  });
  const kind = p.k ?? 'text';
  if (kind === 'text' && !p.b) fail('bad');
  if (p.to === c.mid) fail('bad');
  pace(`say:${c.mid}`, 8, 1.5);
  const f = await conf();
  const pair = [c.mid, p.to].sort().join(':');
  let fresh = false;
  let room = '';
  const s = await tx(async (t, ev) => {
    await t`select pg_advisory_xact_lock(hashtext(${pair}))`;
    const me = await mine(t, c.mid);
    const [o] = await t<{ sid: string; dm: boolean; quiet: boolean; blocked: boolean; mine: boolean }[]>`
      select m.sid, m.dm, s.quiet,
        exists (select 1 from tt.blocks b where b.mid = m.id and b.device = ${me.device}) as blocked,
        exists (select 1 from tt.blocks b where b.mid = ${c.mid} and b.device = m.device) as mine
      from tt.members m join tt.sessions s on s.id = m.sid and s.closed_at is null
      where m.id = ${p.to} and m.left_at is null and not m.hidden`;
    if (!o) return fail('missing');
    if (o.sid === me.sid) return fail('bad');
    if (o.blocked || o.mine) return fail('nodm');
    const [r] = await t<{ id: string; ended: string | null; iout: boolean; oout: boolean }[]>`
      select r.id, r.ended, coalesce(bool_or(x.out_at is not null) filter (where x.mid = ${c.mid}), false) as iout,
        coalesce(bool_or(x.out_at is not null) filter (where x.mid = ${p.to}), false) as oout
      from tt.rooms r join tt.seats x on x.room = r.id where r.pair = ${pair} group by r.id`;
    if (r) {
      // 상대가 나간 방은 재개 불가. 본인만 나가면 재개 가능.
      if (r.oout) return fail('nodm');
      room = r.id;
      if (r.iout) {
        await t`update tt.rooms set ended = null where id = ${r.id}`;
        const [k] = await t<{ seq: number }[]>`select seq from tt.clock where id = 1`;
        await t`update tt.seats set out_at = null, since = ${k!.seq}, read = ${k!.seq} where room = ${r.id} and mid = ${c.mid}`;
        await showRooms(t, ev, [r.id]);
      }
    } else {
      if (!o.dm || o.quiet) return fail('nodm');
      if (me.mute) return fail('muted');
      // 다수 대상 동시 발송 제한
      const [w] = await t<{ w: number }[]>`select tt.hit(${`dm:${c.mid}`}, 10, 600) as w`;
      if (w!.w > 0) return fail('fast', w!.w);
      fresh = true;
      const [n] = await t<{ id: string }[]>`
        insert into tt.rooms (kind, opener, pair) values ('dm', ${c.mid}, ${pair}) returning id`;
      room = n!.id;
      await t`insert into tt.seats (room, mid) values (${room}, ${c.mid}), (${room}, ${p.to})`;
      await showRooms(t, ev, [room]);
    }
    if (ev.length) await t`select tt.emit(${t.json(ev.splice(0) as never)})`;
    return speak(t, c, f, room, p.cid, kind, kind === 'cheers' ? '' : mask(p.b, f.words, f.filter));
  }, 'room');
  ring(s, room, fresh);
  return { room: await roomFor(c.mid, room), m: s.ok };
}

async function roomFor(mid: string, room: string): Promise<Room> {
  const [r] = await db()<{ d: Room }[]>`
    select tt.room_of(x.room, x.since) as d from tt.seats x where x.room = ${room} and x.mid = ${mid} and x.out_at is null`;
  return r?.d ?? fail('ended');
}

async function unsay(c: Ctx, raw: unknown): Out<'unsay'> {
  const p = ck.take(raw, { id: ck.id });
  await tx(async (t, ev) => {
    const [m] = await t<{ room: string | null }[]>`
      update tt.messages set del = true, data = (data || '{"b":"","del":"self"}'::jsonb) - 're'
      where id = ${p.id} and mid = ${c.mid} and not del returning room`;
    if (!m) return;
    ev.push({ to: await hearers(t, m.room), k: 'del', d: { r: m.room ?? 'lobby', id: p.id, by: 'self' } });
    if (!m.room) return;
    // 요청 메시지를 모두 삭제하면 직원 호출 해제
    const [r] = await t<{ id: string }[]>`
      update tt.rooms r set todo = x.id is not null, ask = x.id from tt.rooms q left join lateral (
        select min(m.id) as id from tt.messages m where m.room = q.id and m.id >= q.ask and m.mid is not null and not m.del) x on true
      where q.id = ${m.room} and r.id = q.id and r.kind = 'staff' and r.todo returning r.id`;
    if (r) await showRooms(t, ev, [r.id]);
  }, false);
  return null;
}

/** 대화방 참여자. 전체 채팅은 전원 대상. */
export async function hearers(t: Tx | ReturnType<typeof db>, room: string | null): Promise<string[]> {
  if (!room) return ['all'];
  const rows = await t<{ to: string; staff: boolean }[]>`
    select 'm:' || x.mid as to, r.kind = 'staff' as staff from tt.seats x join tt.rooms r on r.id = x.room
    where x.room = ${room} and x.out_at is null`;
  return [...rows.map((r) => r.to), ...(rows[0]?.staff ? ['adm'] : [])];
}

async function load(c: Ctx, raw: unknown): Out<'load'> {
  const p = ck.take(raw, { r: ck.str(5, 36), before: ck.opt(ck.id) });
  const n = 40;
  const before = p.before ?? Number.MAX_SAFE_INTEGER;
  let since = 0;
  let room: string | null = null;
  if (p.r !== 'lobby') {
    room = ck.uuid(p.r);
    const [s] = await db()<{ since: number }[]>`select since from tt.seats where room = ${room} and mid = ${c.mid} and out_at is null`;
    if (!s) return fail('ended');
    since = s.since;
  }
  const rows = await db()<{ data: Msg }[]>`
    select data from tt.messages where room is not distinct from ${room}::uuid and id > ${since} and id < ${before}
    order by id desc limit ${n + 1}`;
  return { list: rows.slice(0, n).map((r) => r.data).reverse(), more: rows.length > n };
}

async function read(c: Ctx, raw: unknown): Out<'read'> {
  const p = ck.take(raw, { r: ck.uuid, id: ck.id });
  await tx(async (t, ev) => {
    const [s] = await t`
      update tt.seats set read = ${p.id} where room = ${p.r} and mid = ${c.mid} and out_at is null and read < ${p.id}
        and ${p.id} <= (select seq from tt.clock where id = 1) returning 1`;
    if (s) ev.push({ to: await hearers(t, p.r), k: 'read', d: { r: p.r, who: c.mid, id: p.id } });
  }, false);
  return null;
}

async function typing(c: Ctx, raw: unknown): Out<'typing'> {
  const p = ck.take(raw, { r: ck.uuid });
  pace(`typing:${c.mid}`, 4, 0.7);
  const to = await hearers(db(), p.r);
  if (!to.includes(`m:${c.mid}`)) return null;
  await flash(
    to.filter((x) => x !== `m:${c.mid}`),
    'typing',
    { r: p.r, who: c.mid },
  );
  return null;
}

async function quit(c: Ctx, raw: unknown): Out<'quit'> {
  const p = ck.take(raw, { r: ck.uuid });
  await tx(async (t, ev) => {
    await t`select 1 from tt.rooms where id = ${p.r} for update`;
    const [s] = await t`update tt.seats set out_at = now() where room = ${p.r} and mid = ${c.mid} and out_at is null returning 1`;
    if (!s) return;
    await t`
      update tt.rooms r set ended = 'left' where r.id = ${p.r} and r.ended is null and (
        select count(distinct m.sid) from tt.seats x join tt.members m on m.id = x.mid where x.room = r.id and x.out_at is null
      ) < case when r.kind = 'staff' then 1 else 2 end`;
    await showRooms(t, ev, [p.r]);
    await refreshGames(t, ev, [c.mid]);
    ev.push({ to: [`m:${c.mid}`], k: 'unroom', d: { id: p.r } });
  });
  return null;
}

async function invite(c: Ctx, raw: unknown): Out<'invite'> {
  const p = ck.take(raw, { r: ck.uuid, who: ck.uuid });
  await tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    const [r] = await t<{ open: boolean; n: number; had: boolean }[]>`
      select r.open, (select count(*)::int from tt.seats x where x.room = r.id and x.out_at is null) as n,
        exists (select 1 from tt.seats x where x.room = r.id and x.mid = ${p.who} and x.out_at is null) as had
      from tt.rooms r join tt.seats s on s.room = r.id and s.mid = ${c.mid} and s.out_at is null
      where r.id = ${p.r} and r.kind = 'dm' and r.ended is null for update of r`;
    if (!r) return fail('ended');
    if (r.had) return;
    if (!r.open) return fail('wait');
    if (r.n >= MAX.room) return fail('full');
    const [o] = await t<{ nick: string; device: string }[]>`
      select nick, device from tt.members where id = ${p.who} and sid = ${me.sid} and left_at is null and not hidden`;
    if (!o) return fail('missing');
    // 참여자 간 차단 관계 확인
    const [foe] = await t`
      select 1 from tt.seats x join tt.members m on m.id = x.mid
      where x.room = ${p.r} and x.out_at is null and exists (
        select 1 from tt.blocks b where b.mid = m.id and b.device = ${o.device} or b.mid = ${p.who} and b.device = m.device)`;
    if (foe) return fail('nodm');
    const [k] = await t<{ seq: number }[]>`select seq from tt.clock where id = 1`;
    await t`insert into tt.seats (room, mid, since, read) values (${p.r}, ${p.who}, ${k!.seq}, ${k!.seq})
      on conflict (room, mid) do update set out_at = null, since = excluded.since, read = excluded.read`;
    await showRooms(t, ev, [p.r]);
    await refreshGames(t, ev, [p.who]);
    ev.push({ to: [], k: 'tell', d: { room: p.r, kind: 'info', b: `${o.nick}님이 들어왔어요`, who: null } });
  });
  return null;
}

async function call(c: Ctx, raw: unknown): Out<'call'> {
  const p = ck.take(raw, { b: ck.text(MAX.msg, { lines: true }), cid: CID });
  await limit(`call:${c.mid}`, 8, 300);
  const f = await conf();
  let room = '';
  const s = await tx(async (t, ev) => {
    await mine(t, c.mid);
    room = await staffRoom(t, ev, c.mid);
    if (ev.length) await t`select tt.emit(${t.json(ev.splice(0) as never)})`;
    return speak(t, c, f, room, p.cid, 'call', p.b);
  }, 'room');
  ring(s, room);
  return { room: await roomFor(c.mid, room), m: s.ok };
}

export async function staffRoom(t: Tx, ev: Ev[], mid: string): Promise<string> {
  const pair = `staff:${mid}`;
  await t`select pg_advisory_xact_lock(hashtext(${pair}))`;
  const [r] = await t<{ id: string; out: boolean }[]>`
    select r.id, x.out_at is not null as out from tt.rooms r join tt.seats x on x.room = r.id and x.mid = ${mid} where r.pair = ${pair}`;
  if (r && !r.out) return r.id;
  let id = r?.id;
  if (id) {
    await t`update tt.rooms set ended = null where id = ${id}`;
    await t`update tt.seats set out_at = null where room = ${id} and mid = ${mid}`;
  } else {
    [{ id }] = (await t<{ id: string }[]>`
      insert into tt.rooms (kind, opener, pair, open) values ('staff', ${mid}, ${pair}, true) returning id`) as unknown as [{ id: string }];
    await t`insert into tt.seats (room, mid) values (${id}, ${mid})`;
  }
  await showRooms(t, ev, [id]);
  return id;
}

// 모집

async function post(c: Ctx, raw: unknown): Out<'post'> {
  const p = ck.take(raw, {
    m: ck.int(0, MAX.people),
    f: ck.int(0, MAX.people),
    want: ck.one('m', 'f', 'any'),
    title: ck.text(MAX.title),
  });
  if (p.m + p.f < 1) fail('bad');
  await limit(`post:${c.mid}`, 10, 600);
  const f = await conf();
  let title = mask(p.title, f.words, f.filter);
  if (f.phone) title = maskPhone(title);
  return tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    if (me.mute) fail('muted');
    const had = await t`select 1 from tt.posts where sid = ${me.sid}`;
    const [r] = await t<{ d: Post }[]>`
      insert into tt.posts as p (sid, mid, m, f, want, title, until)
      values (${me.sid}, ${c.mid}, ${p.m}, ${p.f}, ${p.want}, ${title}, now() + make_interval(mins => ${f.postMin}))
      on conflict (sid) do update set mid = excluded.mid, m = excluded.m, f = excluded.f, want = excluded.want,
        title = excluded.title, at = now(), until = excluded.until
      returning tt.post_of(p) as d`;
    if (!had.length) {
      await t`insert into tt.kv values (${`posts:${bizDay(f.reset)}`}, '{"n":1}')
        on conflict (k) do update set v = jsonb_build_object('n', (tt.kv.v ->> 'n')::int + 1)`;
    }
    ev.push({ to: ['all'], k: 'post', d: r!.d });
    return r!.d;
  });
}

async function bump(c: Ctx): Out<'bump'> {
  const f = await conf();
  await limit(`bump:${c.mid}`, 3, 600);
  return tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    const [r] = await t<{ d: Post }[]>`
      update tt.posts p set at = now(), until = now() + make_interval(mins => ${f.postMin}) where sid = ${me.sid} returning tt.post_of(p) as d`;
    if (!r) return fail('missing');
    ev.push({ to: ['all'], k: 'post', d: r.d });
    return r.d;
  }, false);
}

async function unpost(c: Ctx): Out<'unpost'> {
  await tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    for (const r of await t<{ id: string }[]>`delete from tt.posts where sid = ${me.sid} returning id`)
      ev.push({ to: ['all'], k: 'unpost', d: { id: r.id } });
  }, false);
  return null;
}

// 내 정보·테이블

async function profile(c: Ctx, raw: unknown): Out<'profile'> {
  const p = ck.take(raw, {
    nick: ck.opt(ck.text(MAX.nick)),
    face: ck.opt(ck.int(0, 9999)),
    dm: ck.opt(ck.bool),
    photo: ck.opt(ck.nil(ck.str(0, 0))),
    g: ck.opt(ck.one('m', 'f')),
  });
  const f = await conf();
  if (p.nick !== undefined) {
    if (badNick(p.nick) || hasSwear(p.nick, f.words, f.filter)) fail('word');
    await limit(`nick:${c.mid}`, 6, 1800);
  }
  return tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    if (p.nick !== undefined) {
      const [dup] = await t`select 1 from tt.members where sid = ${me.sid} and nick = ${p.nick} and left_at is null and id <> ${c.mid}`;
      if (dup) fail('nick');
    }
    if (p.g) {
      const [ok] = await t`update tt.members set g = ${p.g} where id = ${c.mid} and at > now() - make_interval(mins => ${FIX_SEX}) returning 1`;
      if (!ok) fail('bad');
    }
    await t`
      update tt.members set nick = coalesce(${p.nick ?? null}, nick), face = coalesce(${p.face ?? null}::int, face),
        dm = coalesce(${p.dm ?? null}::boolean, dm), photo = case when ${p.photo === null}::boolean then null else photo end
      where id = ${c.mid}`;
    if (p.photo === null) await t`delete from tt.photos where mid = ${c.mid}`;
    const now = await meNow(t, c.mid);
    if (p.nick !== undefined) await refreshGames(t, ev, [c.mid]);
    await showMembers(t, ev, [c.mid]);
    ev.push({ to: [`m:${c.mid}`], k: 'me', d: now });
    return now;
  });
}

async function table(c: Ctx, raw: unknown): Out<'table'> {
  const p = ck.take(raw, { line: ck.opt(ck.text(MAX.line, { empty: true })), quiet: ck.opt(ck.bool) });
  const f = await conf();
  await limit(`table:${c.mid}`, 20, 600);
  let line = p.line === undefined ? null : mask(p.line, f.words, f.filter);
  if (line && f.phone) line = maskPhone(line);
  await tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    if (me.mute) fail('muted');
    await t`update tt.sessions set line = coalesce(${line}, line), quiet = coalesce(${p.quiet ?? null}::boolean, quiet) where id = ${me.sid}`;
    await showTable(t, ev, me.no);
  });
  return null;
}

async function block(c: Ctx, raw: unknown): Out<'block'> {
  const p = ck.take(raw, { who: ck.uuid, on: ck.bool });
  return tx(async (t, ev) => {
    await mine(t, c.mid);
    const [o] = await t<{ device: string }[]>`select device from tt.members where id = ${p.who} and id <> ${c.mid}`;
    if (!o) return fail('missing');
    if (p.on) {
      await t`insert into tt.blocks values (${c.mid}, ${o.device}) on conflict do nothing`;
      const pair = [c.mid, p.who].sort().join(':');
      // 차단 사실은 상대에게 공개하지 않고 퇴장으로 표시
      const rooms = await t<{ id: string }[]>`
        update tt.rooms set ended = 'left' where pair = ${pair} and ended is null returning id`;
      if (rooms.length) {
        await t`update tt.seats set out_at = now() where room = ${rooms[0]!.id} and mid = ${c.mid}`;
        await showRooms(t, ev, [rooms[0]!.id]);
        await refreshGames(t, ev, [c.mid]);
        ev.push({ to: [`m:${c.mid}`], k: 'unroom', d: { id: rooms[0]!.id } });
      }
    } else await t`delete from tt.blocks where mid = ${c.mid} and device = ${o.device}`;
    const rows = await t<{ id: string }[]>`
      select m.id from tt.blocks b join tt.members m on m.device = b.device where b.mid = ${c.mid}`;
    return { blocks: rows.map((r) => r.id) };
  });
}

async function report(c: Ctx, raw: unknown): Out<'report'> {
  const p = ck.take(raw, {
    who: ck.opt(ck.uuid),
    msg: ck.opt(ck.id),
    r: ck.opt(ck.str(5, 36)),
    post: ck.opt(ck.uuid),
    why: ck.one(...WHY),
    text: ck.text(200, { lines: true, empty: true }),
  });
  await limit(`report:${c.mid}`, 6, 600);
  await tx(async (t, ev) => {
    await mine(t, c.mid);
    const room = p.r && p.r !== 'lobby' ? ck.uuid(p.r) : null;
    let ctx: Msg[] = [];
    let place = 'profile';
    let target = p.who ?? null;
    if (p.r) {
      place = room ? 'dm' : 'lobby';
      let since = 0;
      if (room) {
        const [s] = await t<{ since: number }[]>`select since from tt.seats where room = ${room} and mid = ${c.mid}`;
        if (!s) return fail('missing');
        since = s.since;
      }
      if (p.msg) {
        const [m] = await t<{ mid: string | null }[]>`
          select mid from tt.messages where id = ${p.msg} and room is not distinct from ${room}::uuid and id > ${since}`;
        target = m?.mid ?? target;
      }
      const rows = await t<{ data: Msg }[]>`
        select data from tt.messages where room is not distinct from ${room}::uuid and id > ${since}
          and id <= ${p.msg ? p.msg + (room ? 1e6 : 200) : Number.MAX_SAFE_INTEGER} order by id desc limit 20`;
      ctx = rows.map((r) => r.data).reverse();
      if (p.msg && !ctx.some((m) => m.id === p.msg)) {
        const around = await t<{ data: Msg }[]>`
          select data from tt.messages where room is not distinct from ${room}::uuid and id > ${since} and id <= ${p.msg} order by id desc limit 15`;
        ctx = around.map((r) => r.data).reverse();
      }
    } else if (p.post) place = 'post';
    const [who] = await t<{ by: unknown; target: unknown; device: string | null }[]>`
      select (select tt.who(m, s.no) from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${c.mid}) as by,
        (select tt.who(m, s.no) from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${target}::uuid) as target,
        (select device from tt.members where id = ${target}::uuid) as device`;
    if (target === c.mid) return fail('bad');
    let note = p.text;
    if (p.post) {
      const [q] = await t<{ title: string }[]>`select title from tt.posts where id = ${p.post}`;
      if (q) note = `모집글 "${q.title}"${note ? `\n${note}` : ''}`;
    }
    const data = { by: who!.by, target: who!.target, why: p.why, text: note, msg: p.msg ?? null, ctx, place };
    const [r] = await t<{ d: unknown }[]>`
      insert into tt.reports as r (data, device) values (${t.json(data as never)}, ${who!.device}) returning tt.report_of(r) as d`;
    ev.push({ to: ['adm'], k: 'a.report', d: r!.d });
    if (target) {
      // 신고 건수는 고유 신고자 수 기준
      await t`update tt.members set warn = (
          select count(distinct r.data -> 'by' ->> 'id') from tt.reports r where r.data -> 'target' ->> 'id' = ${target}
        ) where id = ${target}`;
      const [a] = await t<{ d: unknown }[]>`
        select tt.adm(m, s.no) as d from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${target} and m.left_at is null`;
      if (a) ev.push({ to: ['adm'], k: 'a.member', d: a.d });
    }
  });
  tellDesk('신고가 들어왔어요', p.why, 'report');
  return null;
}

/** 좌석 확인 응답 */
async function answer(c: Ctx, raw: unknown): Out<'answer'> {
  const p = ck.take(raw, { id: ck.uuid, as: ck.one('here', 'mate', 'left', 'no') });
  await tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    const [h] = await t<{ sid: string; kind: 'new' | 'back'; mode: string; kick: boolean; on: boolean }[]>`
      select sid, kind, mode, kick, state in ('asking', 'claim', 'staff') as on from tt.handovers where id = ${p.id} and no = ${me.no}`;
    // 자리 이동 전 요청 무효화
    if (!h) return;
    if (p.as === 'left') {
      if (h.kind !== 'new' || h.sid !== me.sid) return;
      // 부재 응답자는 퇴장 처리하고, 접속 중인 일행이 없으면 테이블 종료
      const [rest] = await t<{ n: number }[]>`
        select count(*)::int as n from tt.members where sid = ${me.sid} and id <> ${c.mid} and left_at is null and live`;
      if (rest!.n) await leave(t, ev, c.mid, 'self');
      else await closeSession(t, ev, me.sid, 'self', 'guest');
      return;
    }
    // 이미 처리된 요청
    if (!h.on) return;
    if (h.kind === 'new') {
      if (h.sid !== me.sid) return;
      if (p.as === 'here') await claim(t, ev, me.sid);
      else if (p.as === 'mate') await settle(t, ev, me.sid, 'new', 'clear');
      return;
    }
    if (h.mode !== 'with' || h.kick) return;
    await settle(t, ev, h.sid, 'back', p.as === 'mate' ? 'clear' : 'stay', { id: p.id });
  });
  return null;
}

/** 같은 테이블의 다른 일행은 미접속 시 퇴장 처리하고 접속 중이면 직원 확인을 거친다. */
async function drop(c: Ctx, raw: unknown): Out<'drop'> {
  const p = ck.take(raw, { who: ck.uuid });
  await limit(`drop:${c.mid}`, 12, 600);
  const r = await tx(async (t, ev) => {
    const me = await mine(t, c.mid);
    const [o] = await t<{ nick: string; away: boolean }[]>`
      select nick, not live and seen_at < now() - interval '3 minutes' as away from tt.members
      where id = ${p.who} and id <> ${c.mid} and sid = ${me.sid} and left_at is null`;
    if (!o) return fail('missing');
    if (o.away) {
      await leave(t, ev, p.who, 'replaced');
      await t`insert into tt.logs (who, what) values (${label(me.no, me.nick)}, ${`${o.nick}님을 일행에서 뺌`})`;
    }
    return o;
  });
  if (!r.away) await call(c, { b: `우리 테이블에 모르는 사람이 있어요: ${r.nick}`, cid: randomUUID() });
  return { out: r.away };
}

async function push(c: Ctx, raw: unknown): Out<'push'> {
  const p = ck.take(raw, { sub: ck.any });
  if (p.sub === null) {
    await db()`delete from tt.push where mid = ${c.mid}`;
    return null;
  }
  const sub = validSub(p.sub);
  if (!sub) return fail('bad');
  await db()`insert into tt.push (endpoint, mid, sub) values (${sub.endpoint}, ${c.mid}, ${db().json(sub as never)})
    on conflict (endpoint) do update set mid = excluded.mid, sub = excluded.sub`;
  return null;
}

/** iOS Safari와 홈 화면 앱 간 세션 인계 토큰. 유효 시간 10분. */
const pass = async (c: Ctx): Out<'pass'> => ({ h: seal((await keys()).secret, c.token, 600) });

async function goodbye(c: Ctx): Out<'leave'> {
  const bye = await tx(async (t, ev) => {
    const [m] = await t<{ device: string }[]>`select device from tt.members where id = ${c.mid}`;
    if (m) await withdraw(t, ev, m.device);
    return leave(t, ev, c.mid, 'self');
  });
  return bye ?? fail('gone');
}

export const guest: { [M in keyof GuestApi]: (c: Ctx, p: unknown) => Out<M> } = {
  ...guestGames,
  gamePlay: (c, p) => {
    pace(`game:${c.mid}`, 32, 25);
    return guestGames.gamePlay(c, p);
  },
  rescan,
  move,
  say,
  unsay,
  dm,
  load,
  read,
  typing,
  quit,
  invite,
  call,
  post,
  bump,
  unpost,
  profile,
  table,
  block,
  report,
  answer,
  drop,
  push,
  leave: goodbye,
  pass,
};

// 사진

export async function savePhoto(mid: string, data: Buffer): Promise<Me> {
  if (data.length < 100 || data.length > MAX.photo) fail('bad');
  const jpg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const webp = data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP';
  if (!jpg && !webp) fail('bad');
  await limit(`photo:${mid}`, 10, 600);
  return tx(async (t, ev) => {
    await mine(t, mid);
    await t`delete from tt.photos where mid = ${mid}`;
    const [p] = await t<{ id: string }[]>`
      insert into tt.photos (mid, mime, data) values (${mid}, ${jpg ? 'image/jpeg' : 'image/webp'}, ${data}) returning id`;
    await t`update tt.members set photo = ${p!.id} where id = ${mid}`;
    const me = await meNow(t, mid);
    await showMembers(t, ev, [mid]);
    ev.push({ to: [`m:${mid}`], k: 'me', d: me });
    return me;
  });
}
