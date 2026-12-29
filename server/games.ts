import { randomInt, randomUUID } from 'node:crypto';
import { GAME_KINDS, GAME_NAMES, type Game, type GameChoice, type GameKind, type GamePlayer, type Popup } from '../shared/games.js';
import * as ck from './check.js';
import { bizDay, db, Fail, hash, limit, tx, type Ev, type Tx } from './db.js';

type Guest = { mid: string; token: string };
type Staff = { name: string; token: string };
type Actor = Guest | Staff;
type State = { game: Game; to: string[]; now: number };
const KIND = ck.one(...GAME_KINDS);
const DISPLAY = 120_000;
const RECRUIT = 120_000;
const WINDOW: Record<GameKind, number> = { rps: 10_000, quick: 6000, five: 10_000, tap: 5000, draw: 0, minority: 12_000 };

async function member(t: Tx, c: Guest) {
  const [m] = await t<{ sid: string; nick: string; no: number; err: string | null; mute: number | null }[]>`
    select m.sid, m.nick, s.no, tt.game_error(m) as err, tt.ms(m.mute_at) as mute
    from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${c.mid} and m.token = ${hash(c.token)}`;
  if (!m) throw new Fail('gone');
  if (m.err) throw new Fail(m.err, m.mute ?? undefined);
  return { sid: m.sid, player: { id: c.mid, t: m.no, nick: m.nick, active: true, played: false } };
}

async function staff(t: Tx, c: Staff) {
  const [a] = await t`select 1 from tt.admins where token = ${c.token} and seen_at > now() - interval '30 days'`;
  if (!a) throw new Fail('auth');
  const [cfg] = await t<{ closed: string; reset: number }[]>`
    select v->>'closedDay' as closed, (v->>'reset')::int as reset from tt.kv where k = 'conf'`;
  if (cfg && cfg.closed === bizDay(cfg.reset)) throw new Fail('closed');
}

async function log(t: Tx, c: Staff, what: string, note: string | null = null) {
  await t`insert into tt.logs (who, what, note) values (${c.name}, ${what}, ${note})`;
}

async function record(t: Tx, ev: Ev[], game: Game, to: string[]) {
  const [updated] = await t<{ view: Game }[]>`
    update tt.games as g set data = ${t.json(game as never)}, until = ${game.until}
    where id = ${game.id} returning tt.game_view(g) as view`;
  if (!updated) throw new Fail('missing');
  if (game.status === 'cancelled' && game.scope === 'lobby' && game.kind === 'rps') {
    await t`delete from tt.game_hands where game = ${game.id}`;
  }
  ev.push({ to, k: 'game', d: updated.view });
  scheduleGames(game.until);
  return updated.view;
}

async function create(c: Actor, raw: unknown) {
  const { kind } = ck.take(raw, { kind: KIND });
  if ('mid' in c) await limit(`game:${c.mid}`, 8, 120);
  return tx(async (t, ev) => {
    let scope: Game['scope'] = 'lobby';
    let r = 'lobby';
    let prize = '';
    let count = 1;
    const players: GamePlayer[] = [];
    if ('mid' in c) {
      const p = ck.take(raw, { r: ck.opt(ck.uuid) });
      const me = await member(t, c);
      scope = p.r ? 'room' : 'table';
      r = p.r ?? me.sid;
      players.push(me.player);
      if (p.r) {
        const [room] = await t<{ open: boolean }[]>`
          select a.open from tt.rooms a join tt.seats x on x.room = a.id where a.id = ${r} and a.kind = 'dm'
          and a.ended is null and x.mid = ${c.mid} and x.out_at is null`;
        if (!room) throw new Fail('ended');
        if (!room.open) throw new Fail('wait');
      }
    } else {
      await staff(t, c);
      const p = ck.take(raw, { prize: ck.opt(ck.text(40, { empty: true })), count: ck.opt(ck.int(1, 10)) });
      prize = p.prize ?? '';
      count = p.count ?? 1;
      await log(t, c, `${GAME_NAMES[kind]} 이벤트 모집`, prize || null);
    }
    const [old] = await t<{ game: Game }[]>`select data as game from tt.games where scope = ${scope} and target = ${r} for update`;
    const [time] = await t<{ now: number; to: string[] }[]>`
      select tt.ms(clock_timestamp()) as now, tt.game_audience(${scope}, ${r}) as to`;
    const { now, to } = time!;
    if (old) {
      if (old.game.status === 'playing' || (old.game.status === 'waiting' && now < old.game.until)) throw new Fail('full');
      await t`delete from tt.games where id = ${old.game.id}`;
      ev.push({ to, k: 'ungame', d: { id: old.game.id } });
    }
    const game: Game = {
      id: randomUUID(),
      kind,
      scope,
      r,
      host: 'mid' in c ? c.mid : null,
      prize,
      count,
      at: now,
      status: 'waiting',
      round: 0,
      start: 0,
      until: now + RECRUIT,
      players,
      winners: [],
    };
    await t`insert into tt.games (id, scope, target, until, data)
      values (${game.id}, ${scope}, ${r}, ${game.until}, ${t.json(game as never)})`;
    ev.push({ to, k: 'game', d: game });
    scheduleGames(game.until);
    return game;
  });
}

/** 소속과 참가 자격은 시작·라운드 종료 때마다 다시 확인한다. */
async function roster(t: Tx, game: Game, to: string[]) {
  if (!game.players.length) return;
  const rows = await t<{ id: string; t: number; nick: string }[]>`
    select m.id, s.no as t, m.nick from tt.members m join tt.sessions s on s.id = m.sid
    where m.id = any(${game.players.map((p) => p.id)}::uuid[]) and tt.game_error(m) is null`;
  const eligible = new Map(rows.map((p) => [p.id, p]));
  game.players = game.players.flatMap((p) => {
    const me = eligible.get(p.id);
    return me && (game.scope === 'lobby' || to.includes(`m:${p.id}`)) ? [{ ...p, ...me }] : [];
  });
}

function cancel(game: Game, now: number) {
  game.status = 'cancelled';
  game.until = now + DISPLAY;
}

function start(game: Game, now: number) {
  game.status = 'playing';
  game.round++;
  game.start = now + (game.kind === 'quick' ? randomInt(2000, 6001) : 3000);
  game.until = game.start + WINDOW[game.kind];
  for (const p of game.players) {
    p.played = false;
    delete p.score;
    delete p.choice;
  }
}

async function change(c: Actor, raw: unknown, action: 'join' | 'leave' | 'start' | 'cancel') {
  const { id } = ck.take(raw, { id: ck.uuid });
  if ('mid' in c && (action === 'join' || action === 'leave')) await limit(`game:join:${c.mid}`, 14, 15);
  return tx(async (t, ev) => {
    const me = 'mid' in c ? await member(t, c) : null;
    if (!('mid' in c)) await staff(t, c);
    const [state] = await t<State[]>`
      select data as game, tt.game_audience(scope, target) as to, tt.ms(clock_timestamp()) as now
      from tt.games where id = ${id} for update`;
    if (!state) throw new Fail('missing');
    const { game, to, now } = state;
    if (game.scope !== 'lobby' && (!me || !to.includes(`m:${me.player.id}`))) throw new Fail('missing');
    if (game.until <= now || (game.status !== 'waiting' && !(game.status === 'playing' && action === 'cancel')))
      throw new Fail('ended');
    if (action === 'join' || action === 'leave') {
      if (!me) throw new Fail('bad');
      const had = game.players.some((p) => p.id === me.player.id);
      if (action === 'join') {
        if (had) return game;
        game.players.push(me.player);
      } else {
        if (!had) return game;
        if (game.host === me.player.id) throw new Fail('bad');
        game.players = game.players.filter((p) => p.id !== me.player.id);
      }
    } else {
      if (game.host !== (me?.player.id ?? null)) throw new Fail('auth');
      if (action === 'start') {
        await roster(t, game, to);
        if (game.players.length < (game.scope === 'lobby' ? 1 : 2)) throw new Fail('wait');
        start(game, now);
      } else cancel(game, now);
      if (!('mid' in c)) await log(t, c, `${GAME_NAMES[game.kind]} 이벤트 ${action === 'start' ? '시작' : '취소'}`);
    }
    return record(t, ev, game, to);
  }, 'room');
}

async function play(c: Guest, raw: unknown) {
  const p = ck.take(raw, {
    id: ck.uuid,
    round: ck.int(1, 5),
    choice: ck.one('rock', 'paper', 'scissors', 'A', 'B', 'tap'),
    seq: ck.opt(ck.id),
  });
  const [res] = await db()<{ d: { err: string; at?: number } | { accepted: number } }[]>`
    select tt.game_play(${c.mid}, ${hash(c.token)}, ${p.id}, ${p.round}, ${p.choice}, ${p.seq ?? null}) as d`;
  if (!res) throw new Fail('missing');
  if ('err' in res.d) throw new Fail(res.d.err, res.d.at ?? undefined);
  return res.d;
}

function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const beats = { rock: 'paper', paper: 'scissors', scissors: 'rock' } as const;
const hands = ['rock', 'paper', 'scissors'] as const;

async function gameHand(c: Staff, raw: unknown) {
  const p = ck.take(raw, { id: ck.uuid, round: ck.int(1, 5), choice: ck.one(...hands) });
  return tx(async (t) => {
    await staff(t, c);
    // 마감 처리와 같은 게임 행을 잠근다. 손은 화면 상태·이벤트·직원 기록에 쓰지 않는다.
    const [g] = await t<{ game: Game; until: number }[]>`
      select data as game, until from tt.games where id = ${p.id} and scope = 'lobby' for share`;
    if (!g) throw new Fail('missing');
    if (g.game.kind !== 'rps') throw new Fail('bad');
    if (g.game.status !== 'playing' || g.game.round !== p.round) throw new Fail('ended');
    const [accepted] = await t`
      insert into tt.game_hands (game, round, choice)
      select ${p.id}::uuid, ${p.round}::int, ${p.choice} where tt.ms(clock_timestamp()) < ${g.until}
      on conflict do nothing returning game`;
    if (!accepted) {
      const [d] = await t`select 1 from tt.game_hands where game = ${p.id} and round = ${p.round}`;
      throw new Fail(d ? 'done' : 'ended');
    }
    return null;
  }, 'room');
}

async function resolve(t: Tx, game: Game, now: number) {
  const answers = await t<{ mid: string; choice: GameChoice; at: number; taps: number }[]>`
    select mid, choice, at, cardinality(taps) as taps from tt.game_inputs where game = ${game.id} and round = ${game.round}`;
  const by = new Map(answers.map((a) => [a.mid, a]));
  const answered = game.players.filter((p) => {
    if (!p.active) return false;
    if (game.kind === 'draw') return true;
    const a = by.get(p.id);
    if (!a) return false;
    p.played = true;
    if (game.kind === 'tap') p.score = a.taps;
    else if (game.kind === 'quick' || game.kind === 'five') p.score = a.at - game.start;
    else p.choice = a.choice;
    return true;
  });

  // 1ms 단위 동점·동수·최종 라운드의 남은 자리만 무작위로 정한다.
  let candidates = shuffled(answered);
  if (game.kind === 'rps' && (answered.length || game.scope === 'lobby')) {
    const [submitted] =
      game.scope === 'lobby'
        ? await t<{ choice: (typeof hands)[number] }[]>`
          delete from tt.game_hands where game = ${game.id} and round = ${game.round} returning choice`
        : [];
    const house = (game.house = submitted?.choice ?? hands[randomInt(hands.length)]!);
    const wins = candidates.filter((p) => p.choice === beats[house]);
    const ties = candidates.filter((p) => p.choice === house);
    candidates = wins.length ? wins : ties.length ? ties : candidates;
    if (candidates.length && game.round < 5 && (!wins.length || candidates.length > game.count)) {
      for (const p of game.players) p.active = candidates.includes(p);
      start(game, now);
      return;
    }
  } else if (game.kind === 'minority') {
    const A = answered.filter((p) => p.choice === 'A').length;
    const B = answered.length - A;
    game.minority = { A, B };
    if (A && B && A !== B) candidates = candidates.filter((p) => p.choice === (A < B ? 'A' : 'B'));
  } else if (game.kind === 'quick') candidates.sort((a, b) => a.score! - b.score!);
  else if (game.kind === 'five') candidates.sort((a, b) => Math.abs(a.score! - 5000) - Math.abs(b.score! - 5000));
  else if (game.kind === 'tap') candidates.sort((a, b) => b.score! - a.score!);

  game.status = 'done';
  game.winners = candidates.slice(0, game.count).map((p) => p.id);
  game.until = now + DISPLAY;
}

/** 좌석·대화방 변경과 같은 트랜잭션에서 참가자를 정리하고 새 일행에게 진행 중인 게임을 전달한다. */
export async function refreshGames(t: Tx, ev: Ev[], ids: string[]) {
  if (!ids.length) return;
  const keys = ids.map((id) => `m:${id}`);
  const rows = await t<State[]>`
    select data as game, tt.game_audience(scope, target) as to, tt.ms(clock_timestamp()) as now
    from tt.games where data->>'status' in ('waiting','playing') and (
      exists (select 1 from jsonb_array_elements(data->'players') p where p->>'id' = any(${ids}::text[]))
      or (scope <> 'lobby' and tt.game_audience(scope, target) && ${keys}::text[])
      or (scope = 'room' and exists (select 1 from tt.seats x where x.room::text = target and x.mid = any(${ids}::uuid[]))))
    order by id for update`;
  for (const { game, to, now } of rows) {
    if (!to.length) {
      await t`delete from tt.games where id = ${game.id}`;
      if (game.scope === 'room') {
        const members = await t<{ mid: string }[]>`select mid from tt.seats where room = ${game.r} and out_at is null`;
        ev.push({ to: members.map((m) => `m:${m.mid}`), k: 'ungame', d: { id: game.id } });
      }
      continue;
    }
    const before = JSON.stringify(game.players);
    await roster(t, game, to);
    if (
      (game.host && !game.players.some((p) => p.id === game.host)) ||
      (game.status === 'playing' && !game.players.some((p) => p.active))
    )
      cancel(game, now);
    if (before !== JSON.stringify(game.players) || game.scope !== 'lobby') await record(t, ev, game, to);
  }
}

async function popup(c: Staff, raw: unknown) {
  const p = ck.take(raw, { b: ck.text(120, { lines: true, empty: true }), seconds: ck.opt(ck.int(5, 120)) });
  return tx(async (t, ev) => {
    await staff(t, c);
    const [clock] = await t<{ at: number }[]>`select tt.ms(clock_timestamp()) as at`;
    const at = clock!.at;
    const data: Popup | null = p.b ? { id: randomUUID(), b: p.b, at, until: at + (p.seconds ?? 30) * 1000 } : null;
    if (data) {
      await t`insert into tt.kv (k, v) values ('popup', ${t.json(data as never)}) on conflict (k) do update set v = excluded.v`;
      scheduleGames(data.until);
    } else await t`delete from tt.kv where k = 'popup'`;
    await log(t, c, data ? '매장 팝업 전송' : '매장 팝업 내림', p.b || null);
    ev.push({ to: ['all'], k: 'popup', d: data });
    return data;
  });
}

// 게임별 단일 정산. 중단 시 재접속·동기화·정기 정리에서 재개.
let wake: NodeJS.Timeout | undefined;
let next = Infinity;
let running: Promise<void> | null = null;
export function scheduleGames(until: number) {
  if (until >= next) return;
  clearTimeout(wake);
  next = until;
  wake = setTimeout(
    () => {
      next = Infinity;
      void advanceGames().catch((e: unknown) => console.error('games', e));
    },
    Math.max(20, until - Date.now() + 10),
  ).unref();
}

async function advance() {
  const [due] = await db()<{ at: number | null; now: number }[]>`
    select least((select min(until) from tt.games), (select (v->>'until')::bigint from tt.kv where k = 'popup')) as at,
      tt.ms(clock_timestamp()) as now`;
  if (!due || due.at === null) return;
  if (due.at > due.now) {
    scheduleGames(due.at);
    return;
  }
  await tx(async (t, ev) => {
    const rows = await t<State[]>`
      select data as game, tt.game_audience(scope, target) as to, tt.ms(clock_timestamp()) as now
      from tt.games where until <= tt.ms(clock_timestamp()) order by id for update`;
    for (const { game, to, now } of rows) {
      if (game.status === 'done' || game.status === 'cancelled') {
        await t`delete from tt.games where id = ${game.id}`;
        ev.push({ to, k: 'ungame', d: { id: game.id } });
        continue;
      }
      await roster(t, game, to);
      if (game.status === 'waiting' || !to.length || (game.host && !game.players.some((p) => p.id === game.host))) cancel(game, now);
      else await resolve(t, game, now);
      await record(t, ev, game, to);
    }
    const off = await t`delete from tt.kv where k = 'popup' and (v->>'until')::bigint <= tt.ms(clock_timestamp()) returning k`;
    if (off.length) ev.push({ to: ['all'], k: 'popup', d: null });
    const [pending] = await t<{ at: number | null }[]>`
      select least((select min(until) from tt.games), (select (v->>'until')::bigint from tt.kv where k = 'popup')) as at`;
    if (pending?.at) scheduleGames(pending.at);
  }, 'room');
}

export function advanceGames(): Promise<void> {
  return (running ??= advance().finally(() => {
    running = null;
  }));
}

const host = {
  gameCreate: create,
  gameStart: (c: Actor, raw: unknown) => change(c, raw, 'start'),
  gameCancel: (c: Actor, raw: unknown) => change(c, raw, 'cancel'),
};
export const adminGames = { ...host, gameHand, popup };
export const guestGames = {
  ...host,
  gameJoin: (c: Guest, raw: unknown) => change(c, raw, 'join'),
  gameLeave: (c: Guest, raw: unknown) => change(c, raw, 'leave'),
  gamePlay: play,
};
