import { randomUUID } from 'node:crypto';
import { refreshGames } from './games.js';
import { MAX, PROOF } from '../shared/rules.js';
import type { Bye, ByeWhy, FullConf, Gender, Receipt, Turn } from '../shared/types.js';
import { bizDay, db, Fail, hash, newToken, type Ev, type Tx } from './db.js';

/** 좌석 변경은 tx()의 배타 잠금 범위에서만 수행한다. */

interface Row {
  pub: { id: string; t: number };
  adm: unknown;
}

const views = (t: Tx, ids: string[]) => t<(Row & { id: string; hidden: boolean })[]>`
  select m.id, m.hidden, tt.member(m, s.no) as pub, tt.adm(m, s.no) as adm
  from tt.members m join tt.sessions s on s.id = m.sid
  where m.id = any(${ids}::uuid[]) and m.left_at is null order by m.at, m.id`;

export async function showMembers(t: Tx, ev: Ev[], ids: string[]) {
  if (!ids.length) return;
  for (const r of await views(t, ids)) {
    if (!r.hidden) ev.push({ to: ['all'], k: 'member', d: r.pub });
    ev.push({ to: ['adm'], k: 'a.member', d: r.adm });
  }
}

export async function showTable(t: Tx, ev: Ev[], no: number) {
  const [r] = await t<{ s: unknown; a: unknown }[]>`
    select tt.adm_table(${no}) as a,
      (select tt.table_of(s) from tt.sessions s where s.no = ${no} and s.closed_at is null
        and exists (select 1 from tt.members m where m.sid = s.id and m.left_at is null and not m.hidden)) as s`;
  ev.push({ to: ['all'], k: 'table', d: { no, s: r?.s ?? null } }, { to: ['adm'], k: 'a.table', d: r?.a });
}

const goneEv = (ids: string[]): Ev[] => [
  { to: ['all'], k: 'gone', d: { ids } },
  { to: ['adm'], k: 'a.gone', d: { ids } },
];

// 입장

export interface Guest {
  nick: string;
  g: Gender;
  face: number;
  device: string;
}

export async function seatIn(t: Tx, ev: Ev[], c: FullConf, no: number, p: Guest) {
  let [s] = await t<{ id: string }[]>`select id from tt.sessions where no = ${no} and closed_at is null`;
  // 기기당 활성 좌석 1개 유지
  const old = await t<{ id: string; sid: string }[]>`
    select id, sid from tt.members where device = ${p.device} and left_at is null for update`;
  const same = old.find((o) => o.sid === s?.id);
  for (const o of old) if (o !== same) await leave(t, ev, o.id, 'self', false);
  await withdraw(t, ev, p.device);

  const token = newToken();
  if (same) {
    // 같은 기기와 좌석의 대화 복원
    const [dup] = await t`select 1 from tt.members where sid = ${same.sid} and nick = ${p.nick} and left_at is null and id <> ${same.id}`;
    if (dup) throw new Fail('nick');
    const [m] = await t<{ me: unknown }[]>`
      update tt.members m set nick = ${p.nick}, g = ${p.g}, face = ${p.face}, token = ${hash(token)}, live = true, hidden = false, seen_at = now(), ok_at = now()
      where id = ${same.id} returning tt.me(m, ${no}) as me`;
    await showTable(t, ev, no);
    await showMembers(t, ev, [same.id]);
    return { token, id: same.id, me: m!.me };
  }

  const first = !s;
  if (!s) [s] = await t<{ id: string }[]>`insert into tt.sessions (no, day) values (${no}, ${bizDay(c.reset)}) returning id`;
  const sid = s!.id;

  // 장기 미접속자를 인원 및 닉네임 중복 검사에서 제외
  const [ghost] = await t<{ id: string }[]>`
    update tt.members m set nick = (
      select m.nick || i from generate_series(2, 40) i
      where not exists (select 1 from tt.members o where o.sid = m.sid and o.left_at is null and o.nick = m.nick || i) order by i limit 1)
    where m.sid = ${sid} and m.nick = ${p.nick} and m.left_at is null and m.hidden returning m.id`;
  if (ghost) await showMembers(t, ev, [ghost.id]);
  const [n] = await t<{ n: number; dup: boolean }[]>`
    select count(*) filter (where not hidden)::int as n, coalesce(bool_or(nick = ${p.nick}), false) as dup
    from tt.members where sid = ${sid} and left_at is null`;
  if (n!.dup) throw new Fail('nick');
  if (n!.n >= MAX.party) throw new Fail('full');

  // 재입장 시 대화 금지, 신고 횟수, 차단 목록 유지
  const [m] = await t<{ id: string; me: unknown; who: unknown }[]>`
    insert into tt.members as m (sid, nick, g, face, token, device, live, mute_at, warn)
    select ${sid}, ${p.nick}, ${p.g}, ${p.face}, ${hash(token)}, ${p.device}, true, max(o.mute_at), coalesce(max(o.warn), 0)
    from tt.members o where o.device = ${p.device}
    returning m.id, tt.me(m, ${no}) as me, tt.who(m, ${no}) as who`;
  await t`
    insert into tt.blocks (mid, device) select distinct ${m!.id}::uuid, b.device
    from tt.blocks b join tt.members o on o.id = b.mid where o.device = ${p.device} on conflict do nothing`;
  // 재입장한 기기에 대한 기존 차단 관계 유지
  const foes = await t<{ mid: string }[]>`select mid from tt.blocks where device = ${p.device}`;
  if (foes.length) ev.push({ to: foes.map((f) => `m:${f.mid}`), k: 'block', d: { id: m!.id } });
  await showTable(t, ev, no);
  await showMembers(t, ev, [m!.id]);
  if (first) ev.push({ to: ['all'], k: 'tell', d: { room: null, kind: 'enter', b: '', who: m!.who } });
  return { token, id: m!.id, me: m!.me };
}

// 퇴장

export async function receipts(t: Tx | ReturnType<typeof db>, ids: string[]) {
  const rows = await t<Receipt[]>`
    select m.id, s.no as t, m.nick, tt.ms(m.at) as at, greatest(1, extract(epoch from coalesce(m.left_at, now()) - m.at) / 60)::int as mins,
      (select count(*)::int from tt.messages x where x.mid = m.id and x.kind = 'text') as msgs,
      (select count(*)::int from tt.messages x where x.mid = m.id and x.kind = 'cheers') as cheers,
      (select count(distinct o.sid)::int from tt.seats a join tt.seats b on b.room = a.room and b.mid <> a.mid
        join tt.members o on o.id = b.mid and o.sid <> m.sid
        join tt.rooms r on r.id = a.room and r.open where a.mid = m.id) as tables
    from tt.members m join tt.sessions s on s.id = m.sid where m.id = any(${ids}::uuid[])`;
  return new Map((rows as unknown as (Receipt & { id: string })[]).map(({ id, ...r }) => [id, r as Receipt]));
}

/** 퇴장자의 개인 대화 정리 및 상대에게 통지 */
async function endSeats(t: Tx, ev: Ev[], ids: string[], why: 'gone' | 'left') {
  const rooms = await t<{ id: string }[]>`
    select r.id from tt.rooms r where r.id in (select room from tt.seats where mid = any(${ids}::uuid[]) and out_at is null) order by r.id for update`;
  if (!rooms.length) return;
  const rid = rooms.map((r) => r.id);
  await t`update tt.seats set out_at = now() where room = any(${rid}::uuid[]) and mid = any(${ids}::uuid[]) and out_at is null`;
  // 한 테이블만 남은 대화방 종료
  await t`
    update tt.rooms r set ended = ${why}
    where r.id = any(${rid}::uuid[]) and r.ended is null and (
      select count(distinct m.sid) from tt.seats x join tt.members m on m.id = x.mid where x.room = r.id and x.out_at is null
    ) < case when r.kind = 'staff' then 1 else 2 end`;
  await showRooms(t, ev, rid);
}

export async function showRooms(t: Tx, ev: Ev[], rid: string[]) {
  // 입장 시각별 열람 범위 적용
  const rows = await t<{ d: unknown; to: string[] }[]>`
    select tt.room_of(x.room, x.since) as d, array_agg('m:' || x.mid) as to
    from tt.seats x where x.room = any(${rid}::uuid[]) and x.out_at is null group by x.room, x.since order by x.room`;
  for (const r of rows) ev.push({ to: r.to, k: 'room', d: r.d });
  const calls = await t<{ d: unknown }[]>`
    select tt.room_of(r.id) as d from tt.rooms r where r.id = any(${rid}::uuid[]) and r.kind = 'staff' order by r.id`;
  for (const r of calls) ev.push({ to: ['adm'], k: 'a.room', d: r.d });
}

/** 호출은 테이블 단위로 유지하며 테이블 종료·복원 상태를 따른다. */
async function ringAt(t: Tx, ev: Ev[], sid: string, on: boolean) {
  const rows = await t<{ id: string }[]>`
    update tt.rooms r set todo = ${on} from tt.members m
    where r.kind = 'staff' and r.ask is not null and r.todo <> ${on} and m.id = r.opener and m.sid = ${sid} returning r.id`;
  await showRooms(t, ev, rows.map((r) => r.id));
}

export async function closeSession(t: Tx, ev: Ev[], sid: string, why: ByeWhy, by: string, undo?: number) {
  const [s] = await t<{ no: number }[]>`
    update tt.sessions set closed_at = now(), closed_why = ${why}, closed_by = ${by}
    where id = ${sid} and closed_at is null returning no`;
  if (!s) return null;
  const rows = await t<{ id: string }[]>`
    update tt.members set left_at = now(), left_why = ${why}, live = false, vis = false
    where sid = ${sid} and left_at is null returning id`;
  const ids = rows.map((r) => r.id);
  // 테이블 복원에 대비해 모집 글은 비공개 처리
  for (const p of await t<{ id: string }[]>`select id from tt.posts where sid = ${sid}`) ev.push({ to: ['all'], k: 'unpost', d: { id: p.id } });
  await settle(t, ev, sid, 'new', 'clear', { auto: by === 'auto' || by === 'guest' });
  await vacate(t, ev, s.no, sid);
  if (ids.length) {
    const rc = await receipts(t, ids);
    await endSeats(t, ev, ids, 'gone');
    // 영업 마감은 중간 상태가 기록되지 않도록 wipe로 일괄 삭제
    if (why !== 'day') await refreshGames(t, ev, ids);
    await ringAt(t, ev, sid, false);
    ev.push(...goneEv(ids));
    for (const id of ids) ev.push({ to: [`m:${id}`], k: 'bye', d: { why, undo, receipt: rc.get(id) } satisfies Bye });
  }
  await showTable(t, ev, s.no);
  return { no: s.no, ids };
}

async function dropPosts(t: Tx, ev: Ev[], sid: string) {
  const posts = await t<{ id: string }[]>`delete from tt.posts where sid = ${sid} returning id`;
  for (const p of posts) ev.push({ to: ['all'], k: 'unpost', d: { id: p.id } });
}

/** 테이블과 대화 복원. 직원 취소는 1분 이내, late는 직원 승인 후 시간 제한 없이 처리하며 미복귀 일행은 숨긴다. */
export async function reopen(t: Tx, ev: Ev[], sid: string, late = false) {
  const [s] = await t<{ no: number }[]>`
    select no from tt.sessions where id = ${sid} and closed_at is not null and
      (${late}::boolean or closed_why = 'staff' and closed_at > now() - interval '70 seconds') for update`;
  if (!s) {
    // 다른 자리로 옮긴 일행은 유지하고 복귀자만 배정
    if (late) return null;
    throw new Fail('missing');
  }
  const [busy] = await t`select 1 from tt.sessions where no = ${s.no} and closed_at is null`;
  if (busy) throw new Fail('full');
  // 종료 시각이 일치하는 멤버만 복원하고 자진 퇴장자와 타 좌석 이용자는 제외
  // 장기 미접속에 따른 재종료를 1시간 이상 유예
  const rows = await t<{ id: string }[]>`
    update tt.members m set left_at = null, left_why = null, hidden = ${late}::boolean or m.hidden,
      seen_at = case when ${late}::boolean then greatest(m.seen_at, now() - interval '2 hours') else now() end
    from tt.sessions s
    where s.id = ${sid} and m.sid = s.id and m.left_at = s.closed_at and m.left_why <> 'self'
      and not exists (select 1 from tt.members o where o.device = m.device and o.left_at is null) returning m.id`;
  const ids = rows.map((r) => r.id);
  // 복원 대상이 없으면 빈 테이블 유지
  if (!ids.length) {
    if (late) return null;
    throw new Fail('gone');
  }
  const rooms = await t<{ id: string }[]>`
    select r.id from tt.rooms r where r.id in (
      select a.room from tt.seats a, tt.sessions s where s.id = ${sid} and a.mid = any(${ids}::uuid[]) and a.out_at = s.closed_at) order by r.id for update`;
  const rid = rooms.map((r) => r.id);
  if (rid.length) await t`
    update tt.seats a set out_at = null from tt.sessions s
    where s.id = ${sid} and a.room = any(${rid}::uuid[]) and a.mid = any(${ids}::uuid[]) and a.out_at = s.closed_at`;
  await t`update tt.sessions set closed_at = null, closed_why = null, closed_by = null where id = ${sid}`;
  if (rid.length) {
    // 상대가 퇴장한 대화방은 복원 대상에서 제외
    await t`
      update tt.rooms r set ended = null where r.id = any(${rid}::uuid[]) and r.ended = 'gone' and (
        select count(distinct m.sid) from tt.seats x join tt.members m on m.id = x.mid where x.room = r.id and x.out_at is null
      ) >= case when r.kind = 'staff' then 1 else 2 end`;
    await showRooms(t, ev, rid);
  }
  await ringAt(t, ev, sid, true);
  // 대기 중인 일행의 복귀를 승인하되 강제 퇴장자는 직원 확인 유지
  await settle(t, ev, sid, 'back', 'clear', { kick: false });
  const kicked = await t<{ d: unknown }[]>`
    update tt.handovers h set mode = 'with' where sid = ${sid} and no = ${s.no} and kind = 'back' and state = 'staff' returning tt.handover_of(h) as d`;
  for (const h of kicked) ev.push({ to: ['adm'], k: 'a.handover', d: h.d });
  // 새 손님은 자리 확인 재요청
  await t`update tt.handovers set state = 'cancel' where sid = ${sid} and kind = 'new' and state = 'clear'`;
  if (late) await t`delete from tt.posts where sid = ${sid}`;
  else {
    const posts = await t<{ d: unknown }[]>`
      update tt.posts p set mid = case when p.mid = any(${ids}::uuid[]) then p.mid else ${ids[0]!}::uuid end
      where p.sid = ${sid} and p.until > now() returning tt.post_of(p) as d`;
    for (const p of posts) ev.push({ to: ['all'], k: 'post', d: p.d });
  }
  await showTable(t, ev, s.no);
  await showMembers(t, ev, ids);
  for (const id of ids) ev.push({ to: [`m:${id}`], k: 'back', d: { sid } });
  return s.no;
}

/** 마지막 일행 퇴장 시 테이블 종료 */
export async function leave(t: Tx, ev: Ev[], mid: string, why: ByeWhy, tell = true): Promise<Bye | null> {
  const [m] = await t<{ sid: string; no: number; rest: number }[]>`
    select m.sid, s.no, (select count(*)::int from tt.members o where o.sid = m.sid and o.left_at is null and o.id <> m.id) as rest
    from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${mid} and m.left_at is null for update of m`;
  if (!m) return null;
  const rc = (await receipts(t, [mid])).get(mid);
  const bye: Bye = { why, receipt: rc };
  if (!m.rest) {
    const n = ev.length;
    await closeSession(t, ev, m.sid, why, 'guest');
    if (!tell) ev.splice(n, ev.length - n, ...ev.slice(n).filter((e) => e.k !== 'bye'));
    return bye;
  }
  await t`update tt.members set left_at = now(), left_why = ${why}, live = false, vis = false where id = ${mid}`;
  await endSeats(t, ev, [mid], 'gone');
  await refreshGames(t, ev, [mid]);
  const [heir] = await t<{ id: string }[]>`
    select id from tt.members where sid = ${m.sid} and left_at is null order by hidden, live desc, at limit 1`;
  const moved = await t<{ d: unknown }[]>`
    update tt.posts p set mid = ${heir!.id} where p.mid = ${mid} returning tt.post_of(p) as d`;
  for (const p of moved) ev.push({ to: ['all'], k: 'post', d: p.d });
  ev.push(...goneEv([mid]));
  if (tell) ev.push({ to: [`m:${mid}`], k: 'bye', d: bye });
  await showTable(t, ev, m.no);
  return bye;
}

// 자리 이동

async function regroup(t: Tx, ids: string[], sid: string) {
  for (const id of ids) {
    // 이동 대상 테이블의 중복 닉네임에 숫자 접미사 추가
    await t`
      update tt.members m set sid = ${sid}, nick = (
        select c.n from (
          select m.nick || case when i = 1 then '' else i::text end as n, i from generate_series(1, 30) i) c
        where not exists (select 1 from tt.members o where o.sid = ${sid} and o.left_at is null and o.id <> m.id and o.nick = c.n)
        order by c.i limit 1)
      where m.id = ${id}`;
  }
}

/** 테이블 전체 이동. 목적지가 사용 중이면 합석 처리. */
export async function moveAll(t: Tx, ev: Ev[], from: string, to: number) {
  const [a] = await t<{ id: string; no: number }[]>`select id, no from tt.sessions where id = ${from} and closed_at is null for update`;
  if (!a) throw new Fail('missing');
  if (a.no === to) return;
  const ids = (await t<{ id: string }[]>`select id from tt.members where sid = ${from} and left_at is null order by at`).map((r) => r.id);
  const [b] = await t<{ id: string; n: number }[]>`
    select s.id, (select count(*)::int from tt.members m where m.sid = s.id and m.left_at is null and not m.hidden) as n
    from tt.sessions s where s.no = ${to} and s.closed_at is null for update of s`;
  if (b) {
    if (b.n + ids.length > MAX.party) throw new Fail('full');
    await dropPosts(t, ev, from);
    await regroup(t, ids, b.id);
    await t`update tt.sessions set closed_at = now(), closed_why = 'merged' where id = ${from}`;
  } else await t`update tt.sessions set no = ${to} where id = ${from}`;
  // 퇴장자가 남긴 호출도 함께 이동해 다음 일행의 호출과 분리
  const rang = await t<{ id: string }[]>`
    update tt.members m set sid = ${b?.id ?? from} from tt.rooms r
    where r.opener = m.id and r.kind = 'staff' and r.todo and m.sid = ${from} and m.left_at is not null returning r.id`;
  await showRooms(t, ev, rang.map((r) => r.id));
  // 기존 자리의 대기 요청 승인
  await settle(t, ev, from, 'new', 'clear');
  await vacate(t, ev, a.no, from);
  await afterMove(t, ev, ids, a.no, to);
}

export async function moveOne(t: Tx, ev: Ev[], c: FullConf, mid: string, to: number) {
  const [m] = await t<{ sid: string; no: number; rest: number }[]>`
    select m.sid, s.no, (select count(*)::int from tt.members o where o.sid = m.sid and o.left_at is null and o.id <> m.id) as rest
    from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${mid} and m.left_at is null for update of m`;
  if (!m) throw new Fail('gone');
  if (m.no === to) return;
  if (!m.rest) return moveAll(t, ev, m.sid, to);
  let [b] = await t<{ id: string; n: number }[]>`
    select s.id, (select count(*)::int from tt.members o where o.sid = s.id and o.left_at is null and not o.hidden) as n
    from tt.sessions s where s.no = ${to} and s.closed_at is null`;
  if (b && b.n >= MAX.party) throw new Fail('full');
  if (!b) [b] = await t<{ id: string; n: number }[]>`insert into tt.sessions (no, day) values (${to}, ${bizDay(c.reset)}) returning id, 0 as n`;
  await t`update tt.posts set mid = (
      select id from tt.members where sid = ${m.sid} and left_at is null and id <> ${mid} order by hidden, live desc, at limit 1)
    where mid = ${mid}`;
  await regroup(t, [mid], b!.id);
  await afterMove(t, ev, [mid], m.no, to);
}

async function afterMove(t: Tx, ev: Ev[], ids: string[], from: number, to: number) {
  await showTable(t, ev, from);
  await showTable(t, ev, to);
  await showMembers(t, ev, ids);
  const mine = await t<{ id: string; me: unknown }[]>`
    select m.id, tt.me(m, s.no) as me from tt.members m join tt.sessions s on s.id = m.sid where m.id = any(${ids}::uuid[])`;
  for (const r of mine) ev.push({ to: [`m:${r.id}`], k: 'me', d: r.me });
  await refreshGames(t, ev, ids);
  const posts = await t<{ d: unknown }[]>`
    select tt.post_of(p) as d from tt.posts p join tt.sessions s on s.id = p.sid where s.no in (${from}, ${to}) and s.closed_at is null`;
  for (const p of posts) ev.push({ to: ['all'], k: 'post', d: p.d });
}

// 좌석 인계

const ticketNo = () => randomUUID();
/** 직원 승인 대기 기한(분) */
const STAFF_MIN = { new: 10, back: 30 } as const;

/** 동일 일행의 인계 요청 일괄 처리. mode, kick, id 조건으로 대상 제한. */
export async function settle(
  t: Tx,
  ev: Ev[],
  sid: string,
  kind: 'new' | 'back',
  state: 'clear' | 'stay' | 'cancel',
  o: { auto?: boolean; mode?: 'with' | 'new'; kick?: boolean; id?: string } = {},
) {
  const rows = await t<{ id: string; asked: string | null; d: object }[]>`
    update tt.handovers h set state = ${state}, done_at = now(),
      goal = case when h.kind = 'back' and ${state} = 'clear' then (select s.id from tt.sessions s where s.no = h.no and s.closed_at is null) end
    where h.sid = ${sid} and h.kind = ${kind} and h.state in ('asking', 'claim', 'staff')
      and h.mode = coalesce(${o.mode ?? null}, h.mode) and h.kick = coalesce(${o.kick ?? null}::boolean, h.kick) and h.id = coalesce(${o.id ?? null}::uuid, h.id)
    returning h.id, tt.handover_of(h) as d,
      -- 새 손님이 오면 그 팀에게, 예전 손님이 돌아오면 지금 앉은 팀에게 물었다
      case when h.kind = 'new' then h.sid else (select s.id from tt.sessions s where s.no = h.no and s.closed_at is null) end as asked`;
  for (const r of rows) {
    if (r.asked) ev.push({ to: [`s:${r.asked}`], k: 'unask', d: { id: r.id } });
    ev.push({ to: ['adm'], k: 'a.handover', d: { ...r.d, auto: !!o.auto } });
  }
  return rows.length;
}

/** 기존 일행이 없는 복귀 요청은 직원이 확인한다. */
async function vacate(t: Tx, ev: Ev[], no: number, sid: string) {
  const rows = await t<{ id: string; d: unknown }[]>`
    update tt.handovers h set mode = 'new' where h.no = ${no} and h.kind = 'back' and h.mode = 'with' and h.state = 'staff'
    returning h.id, tt.handover_of(h) as d`;
  for (const r of rows) ev.push({ to: [`s:${sid}`], k: 'unask', d: { id: r.id } }, { to: ['adm'], k: 'a.handover', d: r.d });
}

/** 대기 요청 철회 */
export async function cancel(t: Tx, ev: Ev[], h: { id: string; sid: string; kind: 'new' | 'back' }) {
  // 동일 일행에 대한 다른 요청이 있으면 확인 창 유지
  const [next] = await t<{ d: unknown }[]>`
    select tt.ask_of(h) as d from tt.handovers h
    where h.sid = ${h.sid} and h.kind = 'new' and h.state in ('asking', 'claim') and h.id <> ${h.id} order by h.at limit 1`;
  await settle(t, ev, h.sid, h.kind, 'cancel', { id: h.id });
  if (h.kind === 'new' && next) ev.push({ to: [`s:${h.sid}`], k: 'ask', d: next.d });
}

/** 기기별 중복 대기 요청을 철회해 기존 좌석의 잘못된 퇴장을 방지한다. here로 지정한 좌석은 유지한다. */
export async function withdraw(t: Tx, ev: Ev[], device: string, here?: { no: number; kind?: 'back' }) {
  const rows = await t<{ id: string; sid: string; kind: 'new' | 'back' }[]>`
    select id, sid, kind from tt.handovers where device = ${device} and state in ('asking', 'claim', 'staff')
      and (${here?.no ?? null}::int is null or no <> ${here?.no ?? null} or kind <> coalesce(${here?.kind ?? null}, kind)) order by at`;
  for (const h of rows) await cancel(t, ev, h);
}

async function step(t: Tx, ev: Ev[], sid: string, from: string[], state: 'claim' | 'staff', secs: number) {
  const rows = await t<{ id: string; ask: unknown; d: unknown }[]>`
    update tt.handovers h set state = ${state}, until = now() + make_interval(secs => ${secs})
    where h.sid = ${sid} and h.kind = 'new' and h.state = any(${from}::text[]) returning h.id, tt.ask_of(h) as ask, tt.handover_of(h) as d`;
  rows.forEach((r, i) => {
    if (state === 'staff') ev.push({ to: [`s:${sid}`], k: 'unask', d: { id: r.id } });
    else if (!i) ev.push({ to: [`s:${sid}`], k: 'ask', d: r.ask });
    ev.push({ to: ['adm'], k: 'a.handover', d: r.d });
  });
  return rows.length;
}
/** 기존 손님이 재실 응답 후 QR 재인증 대기 중 */
export const claim = (t: Tx, ev: Ev[], sid: string) => step(t, ev, sid, ['asking'], 'claim', PROOF);
/** 양측 모두 QR 인증을 마쳐 직원 확인 필요 */
export const prove = (t: Tx, ev: Ev[], sid: string) => step(t, ev, sid, ['asking', 'claim'], 'staff', STAFF_MIN.new * 60);

/** 이동 승인 대기 중에는 기존 좌석과 대화 유지 */
export const hold = (t: Tx, sid: string) => t`
  update tt.handovers set until = greatest(until, now() + interval '10 seconds') where sid = ${sid} and kind = 'new' and state in ('asking', 'claim')`;

interface Verdict {
  /** 입장 대기 사유. null이면 즉시 입장. */
  out: Turn | null;
  /** 좌석 확인 요청 대상 */
  asked: string[];
  /** 양측이 모두 재실을 확인한 경우 직원 승인 필요 */
  both: boolean;
}

export interface Wish extends Guest {
  mode: 'with' | 'new';
  /** 별도 일행으로 지정된 팀 */
  deny?: string;
  ticket?: string;
}

/**
 * 기존 손님의 응답 또는 QR 재인증 기한이 지나면 자리를 넘긴다. 양측이 인증하면 직원이 결정한다.
 * 퇴장 기기의 복귀는 직원 또는 현 일행의 확인이 필요하다.
 * 즉시 입장 시 null을 반환하고 대기 중에는 ticket으로 결과를 조회한다.
 */
export async function turn(t: Tx, ev: Ev[], c: FullConf, no: number, p: Wish): Promise<Verdict> {
  const go: Verdict = { out: null, asked: [], both: false };
  if (p.ticket) {
    interface Ticket {
      sid: string;
      kind: 'new' | 'back';
      mode: 'with' | 'new';
      kick: boolean;
      state: 'asking' | 'claim' | 'staff' | 'clear' | 'stay' | 'cancel';
      until: number;
      late: boolean;
      /** 현재 좌석의 일행 */
      now: string | null;
      goal: string | null;
      /** 승인 유효 기간 확인 */
      warm: boolean;
      /** 승인 후 입장 이력 및 현재 좌석 일치 여부 */
      sat: boolean;
      here: boolean;
      /** 동일 승인 일행의 입장 여부 */
      mate: boolean;
    }
    const [h] = await t<Ticket[]>`
      select h.sid, h.kind, h.mode, h.kick, h.state, h.goal, tt.ms(h.until) as until, h.until < now() as late, s.id as now,
        coalesce(h.done_at, now()) > now() - interval '10 minutes' as warm,
        exists (select 1 from tt.members m where m.device = ${p.device} and m.at > h.at) as sat,
        exists (select 1 from tt.members m where m.device = ${p.device} and m.at > h.at and m.sid = s.id and m.left_at is null) as here,
        exists (select 1 from tt.handovers o join tt.members m on m.device = o.device and m.left_at is null
          where o.sid = h.sid and o.kind = h.kind and o.state = 'clear' and m.sid = s.id) as mate
      from tt.handovers h left join tt.sessions s on s.no = h.no and s.closed_at is null
      where h.ticket = ${hash(p.ticket)} and h.no = ${no} and h.at > now() - interval '40 minutes'`;
    // 입장 응답 재전송 시 기존 좌석 반환
    if (h?.here) return go;
    if (!h || h.sat || h.state === 'cancel') throw new Fail('missing');
    if (h.state === 'stay') return { ...go, out: { stay: h.kind } };
    if (h.state !== 'clear') {
      const wait = { ticket: p.ticket, until: h.until, kind: h.kind, mode: h.mode, kick: h.kick, state: h.state };
      if (h.state === 'staff' || !h.late) return { ...go, out: { wait } };
      if (h.now === h.sid) await closeSession(t, ev, h.sid, 'replaced', 'auto');
      else if (h.now) throw new Fail('missing');
      return go;
    }
    // 승인 이후 일행 교체 여부 확인
    const right = h.kind === 'back' ? h.now === h.goal || (!h.goal && h.mate) : !h.now || h.now === h.sid || h.mate;
    if (!h.warm || !right) throw new Fail('missing');
    return go;
  }

  // 다른 좌석 또는 변경 전 일행의 대기 요청 철회
  await withdraw(t, ev, p.device, { no, kind: p.mode === 'with' ? 'back' : undefined });
  const [now] = await t<{ id: string; young: boolean }[]>`
    select id, at > now() - interval '10 minutes' as young from tt.sessions where no = ${no} and closed_at is null`;

  // 동일 좌석에서 비자발적으로 퇴장한 기기
  const [was] = await t<{ sid: string; back: boolean; kick: boolean }[]>`
    select m.sid, m.left_at is not null and m.left_why in ('staff', 'replaced', 'idle', 'kick') and s.no = ${no} as back,
      coalesce(m.left_why = 'kick', false) as kick
    from tt.members m join tt.sessions s on s.id = m.sid where m.device = ${p.device} order by m.at desc limit 1`;
  if (was?.back) {
    const mode = now && (p.mode === 'with' || now.id === was.sid) ? 'with' : 'new';
    // 동일 기기의 30분 내 거절 횟수가 3회에 도달하면 재요청 제한
    const [no_] = await t<{ n: number }[]>`
      select count(*)::int as n from tt.handovers
      where sid = ${was.sid} and kind = 'back' and state = 'stay' and device = ${p.device} and done_at > now() - interval '30 minutes'`;
    if (no_!.n >= 3) return { ...go, out: { stay: 'back' } };
    const h = await file(t, ev, no, was.sid, p, 'back', mode, 'staff', STAFF_MIN.back * 60, was.kick);
    // 강제 퇴장자의 복귀는 직원만 승인 가능
    if (now) ev.push({ to: [`s:${now.id}`], ...(mode === 'with' && !was.kick ? { k: 'ask', d: h.ask } : { k: 'unask', d: { id: h.id } }) });
    return { ...go, out: { wait: h.wait } };
  }

  if (p.mode === 'with' && now) {
    // 기존 일행의 QR 입장으로 재실 확인
    return { ...go, both: !!(await prove(t, ev, now.id)) };
  }
  // 기존 일행이 교체된 경우 먼저 입장한 동행으로 처리
  if (p.mode !== 'new' || !now || (p.deny && p.deny !== now.id && now.young)) return go;

  const old = await t<{ id: string; near: boolean }[]>`
    select id, not hidden and device <> ${p.device} as near from tt.members where sid = ${now.id} and left_at is null`;
  // 기한이 지난 요청은 정기 정리 전에 즉시 처리
  const [over] = await t`select 1 from tt.handovers where sid = ${now.id} and kind = 'new' and state in ('asking', 'claim') and until < now()`;
  if (over || !old.some((m) => m.near)) {
    await closeSession(t, ev, now.id, 'replaced', 'auto');
    return go;
  }
  // 진행 중인 요청은 통합하고 최근 재실 확인이 끝난 좌석은 직원에게 전달
  const [on] = await t<{ state: 'asking' | 'claim' | 'staff' | 'stay'; left: number }[]>`
    select state, greatest(1, extract(epoch from until - now()))::int as left from tt.handovers
    where sid = ${now.id} and kind = 'new' and (state in ('asking', 'claim', 'staff') and until > now() or state = 'stay' and done_at > now() - interval '10 minutes')
    order by state = 'stay', at limit 1`;
  const [state, secs] = !on ? (['asking', c.ask] as const) : on.state === 'stay' ? (['staff', STAFF_MIN.new * 60] as const) : ([on.state, on.left] as const);
  const h = await file(t, ev, no, now.id, p, 'new', 'new', state, secs);
  if (!on) ev.push({ to: [`s:${now.id}`], k: 'ask', d: h.ask });
  return { out: { wait: h.wait }, asked: on ? [] : old.map((m) => m.id), both: on?.state === 'stay' };
}

async function file(t: Tx, ev: Ev[], no: number, sid: string, p: Guest, kind: 'new' | 'back', mode: 'with' | 'new', state: 'asking' | 'claim' | 'staff', secs: number, kick = false) {
  const ticket = ticketNo();
  type Filed = { id: string; until: number; ask: unknown; d: unknown };
  // 동일 기기의 QR 재인증 중복 요청 방지
  let [h] = await t<Filed[]>`
    update tt.handovers h set ticket = ${hash(ticket)}, mode = ${mode}, nick = ${p.nick}, g = ${p.g}, face = ${p.face}, until = now() + make_interval(secs => ${secs})
    where h.sid = ${sid} and h.no = ${no} and h.kind = ${kind} and h.device = ${p.device} and h.state = ${state}
    returning h.id, tt.ms(h.until) as until, tt.ask_of(h) as ask, tt.handover_of(h) as d`;
  if (!h) [h] = await t<Filed[]>`
    insert into tt.handovers as h (no, sid, ticket, kind, mode, nick, g, face, device, kick, state, until)
    values (${no}, ${sid}, ${hash(ticket)}, ${kind}, ${mode}, ${p.nick}, ${p.g}, ${p.face}, ${p.device}, ${kick}, ${state}, now() + make_interval(secs => ${secs}))
    returning h.id, tt.ms(h.until) as until, tt.ask_of(h) as ask, tt.handover_of(h) as d`;
  ev.push({ to: ['adm'], k: 'a.handover', d: h!.d });
  return { id: h!.id, ask: h!.ask, wait: { ticket, until: h!.until, kind, mode, state, kick } };
}

/** 대기자 접속 여부와 무관하게 만료된 요청 처리 */
export async function lapse(t: Tx, ev: Ev[]) {
  const rows = await t<{ id: string; sid: string; kind: 'new' | 'back'; staff: boolean }[]>`
    select id, sid, kind, state = 'staff' as staff from tt.handovers
    where state in ('asking', 'claim', 'staff') and until < now() - interval '3 seconds' order by at`;
  for (const h of rows) {
    if (h.kind === 'back') await settle(t, ev, h.sid, 'back', 'cancel', { auto: true, id: h.id });
    else if (h.staff) await settle(t, ev, h.sid, 'new', 'stay', { auto: true });
    else if (!(await closeSession(t, ev, h.sid, 'replaced', 'auto'))) await settle(t, ev, h.sid, 'new', 'clear', { auto: true });
  }
}
