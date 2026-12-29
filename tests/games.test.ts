import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Game } from '../shared/games.js';
import { again, cid, code, codeOf, DB, http, PORTS, sit, sleep, sql, staff, start, stop, sync, type Guest } from './kit.js';

beforeAll(() => start(), 30_000);
afterAll(stop);

// 입력 마감은 DB 시각 기준. 추첨과 팝업은 실시간 검증.
async function openInputs(id: string, ms = 500) {
  await sql`update tt.games set data = jsonb_set(data, '{start}', to_jsonb(tt.ms(clock_timestamp()) - ${ms}::int)) where id = ${id}`;
}

async function finish(g: Guest, id: string): Promise<Game> {
  await sql`update tt.games set until = tt.ms(clock_timestamp()) - 1 where id = ${id}`;
  const response = await sync(g.token);
  return response.a.snap!.games.find((x) => x.id === id)!;
}

describe('매장 전체 이벤트', () => {
  it('기존 스키마 갱신 시 게임 상태와 QR 보존', async () => {
    const before = await codeOf(16);
    const a = await sit(16, '기존손님');
    const { id } = await a.call('gameCreate', { kind: 'rps' });
    const [revision] = await sql`select v->>'id' as id from tt.kv where k = 'schema'`;
    // 이전 버전의 스키마 식별자
    expect(revision!.id).not.toBe('ed3bf9366c406312');
    await sql`drop table tt.game_hands`;
    await sql`update tt.kv set v = '{"id":"ed3bf9366c406312"}' where k = 'schema'`;
    await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', "import {boot, db} from './server/db.ts'; await boot(); await db().end()"],
      { env: { ...process.env, DATABASE_URL: DB } },
    );
    expect((await sql`select v->>'id' as id from tt.kv where k = 'schema'`)[0]!.id).toBe(revision!.id);
    expect(await sql`select * from tt.game_hands`).toHaveLength(0);
    expect(await codeOf(16)).toBe(before);
    expect((await sync(a.token)).a.snap!.games).toContainEqual(expect.objectContaining({ id, status: 'waiting' }));
    await a.call('gameCancel', { id });
    a.close();
  });

  it('직원 최초 입력 확정 및 판정 전 비공개', async () => {
    const counter = await staff('카운터', PORTS[0]);
    const hall = await staff('홀', PORTS[1]);
    const a = await sit(17, '도전');
    const b = await sit(18, '승부');
    const own = await a.call('gameCreate', { kind: 'rps' });
    const move = { round: 1, choice: 'rock' } as const;
    expect(await code(counter.call('gameHand', { id: own.id, ...move }))).toBe('missing');
    const { id } = await counter.call('gameCreate', { kind: 'rps' });
    await a.call('gameJoin', { id });
    await b.call('gameJoin', { id });
    expect(await code(counter.call('gameHand', { id, ...move }))).toBe('ended');
    const started = await counter.call('gameStart', { id });
    expect(await code(http('guest', 'gameHand', { id, ...move }, a.token))).toBe('bad');
    expect(await code(http('admin', 'gameHand', { id, ...move }, a.token))).toBe('auth');
    expect(await code(counter.call('gameHand', { id, ...move, round: 2 }))).toBe('ended');
    expect(await code(http('admin', 'gameHand', { id, ...move, choice: 'A' }, hall.token))).toBe('bad');
    const race = await Promise.all([
      code(counter.call('gameHand', { id, round: 1, choice: 'paper' })),
      code(hall.call('gameHand', { id, round: 1, choice: 'scissors' })),
    ]);
    expect([...race].sort()).toEqual(['done', 'ok']);
    const chosen = race[0] === 'ok' ? 'paper' : 'scissors';
    expect(await code(hall.call('gameHand', { id, ...move }))).toBe('done');
    const guestSnap = (await sync(a.token)).a.snap!;
    const staffSnap = await staff('다른직원', PORTS[1]);
    for (const snap of [guestSnap, staffSnap.snap]) {
      expect(snap.games.find((x) => x.id === id)).toEqual(started);
    }
    const events = await sql`select data from tt.events where data->>'id' = ${id}`;
    expect(JSON.stringify(events)).not.toContain(chosen);
    expect(JSON.stringify(await counter.call('logs', {}))).not.toContain(chosen);
    await openInputs(id);
    await Promise.all([a.call('gamePlay', { id, ...move }), b.call('gamePlay', { id, ...move })]);
    expect(await finish(a, id)).toMatchObject({ house: chosen, status: 'playing', round: 2 });
    expect(await code(counter.call('gameHand', { id, ...move }))).toBe('ended');
    await openInputs(id);
    await a.call('gamePlay', { id, round: 2, choice: 'paper' });
    expect(await counter.call('gameHand', { id, round: 2, choice: 'rock' })).toBeNull();
    expect((await sync(b.token)).a.snap!.games.find((x) => x.id === id)?.house).toBe(chosen);
    await b.call('gamePlay', { id, round: 2, choice: 'scissors' });
    expect(await finish(a, id)).toMatchObject({ house: 'rock', status: 'done', winners: [a.me.id] });
    expect(await code(hall.call('gameHand', { id, round: 2, choice: 'paper' }))).toBe('ended');
    expect(await sql`select 1 from tt.game_hands where game = ${id}`).toHaveLength(0);
    counter.close();
    hall.close();
    staffSnap.close();
    a.close();
    b.close();
  });

  it('직원 미응답 시 자동 선택 및 취소 시 입력 폐기', async () => {
    const ad = await staff();
    const g = await sit(19, '시작');
    const { id } = await ad.call('gameCreate', { kind: 'rps' });
    await g.call('gameJoin', { id });
    await ad.call('gameStart', { id });
    const result = await finish(g, id);
    expect(result.winners).toEqual([]);
    expect(['rock', 'paper', 'scissors']).toContain(result.house);
    const next = await ad.call('gameCreate', { kind: 'rps' });
    await g.call('gameJoin', { id: next.id });
    await ad.call('gameStart', { id: next.id });
    await ad.call('gameHand', { id: next.id, round: 1, choice: 'paper' });
    const cancelled = await ad.call('gameCancel', { id: next.id });
    expect(cancelled.house).toBeUndefined();
    expect(await sql`select 1 from tt.game_hands where game = ${next.id}`).toHaveLength(0);
    ad.close();
    g.close();
  });

  it('직원 전용 시작 권한, 중복 참가 방지, 추첨 결과 복원', async () => {
    const ad = await staff();
    const a = await sit(1, '하늘');
    const b = await sit(2, '보람');
    const { id } = await ad.call('gameCreate', { kind: 'draw', prize: '음료 한 잔', count: 2 });
    expect(await a.until('game', (g) => g.id === id)).toMatchObject({ scope: 'lobby', host: null, status: 'waiting', players: [] });
    expect(await code(a.call('gameStart', { id }))).toBe('auth');
    expect(await code(ad.call('gameStart', { id }))).toBe('wait');
    expect(await code(ad.call('gameCreate', { kind: 'quick' }))).toBe('full');
    await Promise.all([a.call('gameJoin', { id }), http('guest', 'gameJoin', { id }, a.token, PORTS[1]), b.call('gameJoin', { id })]);
    const game = await ad.call('gameStart', { id });
    expect(game.players).toHaveLength(2);
    expect(await code(ad.call('gameHand', { id, round: 1, choice: 'paper' }))).toBe('bad');
    expect(await code(b.call('gameLeave', { id }))).toBe('ended');
    expect(await code(b.call('gameJoin', { id }))).toBe('ended');
    const result = await a.until('game', (g) => g.id === id && g.status === 'done', 6500);
    expect(result.winners.sort()).toEqual([a.me.id, b.me.id].sort());
    const copy = await again(b.token, PORTS[0]);
    expect(copy.snap.games.find((g) => g.id === id)?.winners.sort()).toEqual(result.winners);
    expect(await sql`select 1 from tt.events where kind = 'game' and data->>'id' = ${id} and data->>'status' = 'done'`).toHaveLength(
      1,
    );
    copy.close();
    a.close();
    b.close();
    ad.close();
  });

  it('팝업과 전광판의 독립 동작, 재접속과 자동 만료', async () => {
    const ad = await staff();
    const g = await sit(3, '한결');
    await ad.call('notice', { b: '영업 안내' });
    expect(await code(http('guest', 'popup', { b: '거절' }, g.token))).toBe('bad');
    expect(await code(ad.call('popup', { b: '시간 오류', seconds: 0 }))).toBe('bad');
    const sent = await ad.call('popup', { b: '잠시 후 시작', seconds: 5 });
    await g.until('popup', (p) => p?.id === sent!.id);
    expect((await sync(g.token)).a.snap).toMatchObject({ popup: sent, conf: { notice: '영업 안내' } });
    await sleep(5300);
    expect((await sync(g.token)).a.snap).toMatchObject({ popup: null, conf: { notice: '영업 안내' } });
    expect(g.of('popup').at(-1)).toBeNull();
    g.close();
    ad.close();
  });
});

describe('테이블과 대화방', () => {
  it('게임 공개 범위와 소수결 단독 우승', async () => {
    const a = await sit(4, '소수');
    const b = await sit(4, '다수1');
    const c = await sit(4, '다수2');
    const d = await sit(5, '다른팀');
    const ad = await staff();
    const { id } = await a.call('gameCreate', { kind: 'minority' });
    await b.until('game', (g) => g.id === id);
    expect(await code(d.call('gameJoin', { id }))).toBe('missing');
    expect(await code(b.call('gameCancel', { id }))).toBe('auth');
    expect(await code(a.call('gameStart', { id }))).toBe('wait');
    await b.call('gameJoin', { id });
    await b.call('gameLeave', { id });
    await Promise.all([b.call('gameJoin', { id }), c.call('gameJoin', { id })]);
    const { round } = await a.call('gameStart', { id });
    expect(await code(a.call('gamePlay', { id, round, choice: 'A' }))).toBe('wait');
    await openInputs(id);
    expect(await code(a.call('gamePlay', { id, round, choice: 'tap' }))).toBe('bad');
    expect(await code(a.call('gamePlay', { id, round: 2, choice: 'A' }))).toBe('ended');
    expect(await a.call('gamePlay', { id, round, choice: 'A' })).toEqual({ accepted: 1 });
    expect(await code(a.call('gamePlay', { id, round, choice: 'B' }))).toBe('done');
    await b.until('played', (p) => p.id === id && p.who === a.me.id);
    const view = (await sync(b.token)).a.snap!.games.find((g) => g.id === id)!;
    expect(view.players.find((p) => p.id === a.me.id)).toMatchObject({ played: true });
    expect(JSON.stringify(view)).not.toContain('choice');
    await Promise.all([b.call('gamePlay', { id, round, choice: 'B' }), c.call('gamePlay', { id, round, choice: 'B' })]);
    expect(await finish(a, id)).toMatchObject({ status: 'done', minority: { A: 1, B: 2 }, winners: [a.me.id] });
    expect(await code(b.call('gamePlay', { id, round, choice: 'B' }))).toBe('ended');
    expect((await sync(d.token)).a.snap!.games.some((g) => g.id === id)).toBe(false);
    for (const observer of [d, ad]) {
      expect(observer.of('game').some((g) => g.id === id)).toBe(false);
      expect(observer.of('played').some((g) => g.id === id)).toBe(false);
    }
    a.close();
    b.close();
    c.close();
    d.close();
    ad.close();
  });
});

describe('참가 권한과 자리 변경', () => {
  it('쌍방 대화 여부, 일행 초대, 퇴장과 차단에 따른 권한 검증', async () => {
    const a = await sit(6, '먼저');
    const b = await sit(7, '답장');
    const c = await sit(6, '일행');
    const d = await sit(8, '구경');
    const dm = await a.call('dm', { to: b.me.id, cid: cid(), b: '같이 해요' });
    const r = dm.room.id;
    expect(await code(a.call('gameCreate', { r, kind: 'draw' }))).toBe('wait');
    await b.call('say', { r, cid: cid(), b: '좋아요' });
    expect(await code(c.call('gameCreate', { r, kind: 'draw' }))).toBe('ended');
    const { id } = await a.call('gameCreate', { r, kind: 'draw' });
    expect(await code(c.call('gameJoin', { id }))).toBe('missing');
    await a.call('invite', { r, who: c.me.id });
    await c.until('game', (g) => g.r === r && g.id === id);
    expect((await c.call('gameJoin', { id })).players).toHaveLength(2);
    await c.call('quit', { r });
    expect((await sync(c.token)).a.snap!.games.some((g) => g.id === id)).toBe(false);
    expect(await code(c.call('gameJoin', { id }))).toBe('missing');
    expect(await code(a.call('gameStart', { id }))).toBe('wait');
    await b.call('gameJoin', { id });
    await b.call('block', { who: a.me.id, on: true });
    await a.until('ungame', (g) => g.id === id);
    expect(await code(a.call('gameStart', { id }))).toBe('missing');
    expect(d.of('game').some((g) => g.id === id)).toBe(false);
    a.close();
    b.close();
    c.close();
    d.close();
  });

  it('자리 이동·제재·퇴장 시 참가 제외 및 개설자 이탈 처리', async () => {
    const a = await sit(9, '개설');
    const b = await sit(9, '이동');
    const c = await sit(9, '금지');
    const d = await sit(9, '퇴장');
    const ad = await staff();
    const { id } = await a.call('gameCreate', { kind: 'draw' });
    await Promise.all([b, c, d].map((x) => x.call('gameJoin', { id })));
    await b.call('move', { code: await codeOf(10), all: false });
    expect(await code(b.call('gameJoin', { id }))).toBe('missing');
    expect((await sync(b.token)).a.snap!.games.some((g) => g.id === id)).toBe(false);
    await ad.call('mute', { who: c.me.id, min: 10 });
    expect(await code(c.call('gameJoin', { id }))).toBe('muted');
    await ad.call('kick', { who: d.me.id, ban: 1 });
    expect(await code(http('guest', 'gameJoin', { id }, d.token))).toBe('gone');
    expect(await code(a.call('gameStart', { id }))).toBe('wait');
    await a.call('leave', {});
    await c.until('game', (g) => g.id === id && g.status === 'cancelled');
    a.close();
    b.close();
    c.close();
    d.close();
    ad.close();
  });
});

describe('서버 판정', () => {
  it('선착순 신호 이후 서버 도착 순서와 중복 입력 처리', async () => {
    const a = await sit(11, '선착');
    const b = await sit(11, '후착');
    const { id } = await a.call('gameCreate', { kind: 'quick' });
    await b.call('gameJoin', { id });
    await a.call('gameStart', { id });
    const input = { id, round: 1, choice: 'tap' } as const;
    expect(await code(a.call('gamePlay', input))).toBe('wait');
    await openInputs(id);
    const dup = await Promise.all([code(a.call('gamePlay', input)), code(http('guest', 'gamePlay', input, a.token, PORTS[1]))]);
    expect(dup.sort()).toEqual(['done', 'ok']);
    await sleep(25);
    await http('guest', 'gamePlay', { ...input, score: 0, at: 0 }, b.token);
    expect((await finish(a, id)).winners).toEqual([a.me.id]);
    a.close();
    b.close();
  });

  it('5초 맞히기 오차 비교', async () => {
    const a = await sit(12, '늦게');
    const b = await sit(12, '정확');
    const { id } = await a.call('gameCreate', { kind: 'five' });
    await b.call('gameJoin', { id });
    await a.call('gameStart', { id });
    await openInputs(id, 4900);
    await b.call('gamePlay', { id, round: 1, choice: 'tap' });
    await sleep(350);
    await a.call('gamePlay', { id, round: 1, choice: 'tap' });
    const game = await finish(a, id);
    expect(game.winners).toEqual([b.me.id]);
    expect(game.players.every((p) => p.score! >= 4900)).toBe(true);
    a.close();
    b.close();
  });

  it('연타 입력 중복과 초당 20회 제한 및 점수 비공개', async () => {
    const a = await sit(13, '연타');
    const b = await sit(13, '천천히');
    const { id } = await a.call('gameCreate', { kind: 'tap' });
    await b.call('gameJoin', { id });
    await a.call('gameStart', { id });
    await openInputs(id, 10);
    const input = { id, round: 1, choice: 'tap', seq: Date.now() } as const;
    expect(await a.call('gamePlay', input)).toEqual({ accepted: 1 });
    expect(await code(http('guest', 'gamePlay', input, a.token, PORTS[1]))).toBe('fast');
    const taps = await Promise.all(
      Array.from({ length: 20 }, (_, i) => code(a.call('gamePlay', { ...input, seq: input.seq + i + 1 }))),
    );
    expect(taps.filter((x) => x === 'ok')).toHaveLength(19);
    expect(await b.call('gamePlay', input)).toEqual({ accepted: 1 });
    const visible = (await sync(b.token)).a.snap!.games.find((g) => g.id === id)!;
    expect(visible.players.every((p) => !p.played && p.score === undefined)).toBe(true);
    expect(b.of('played').filter((x) => x.id === id)).toHaveLength(0);
    const result = await finish(a, id);
    expect(result.winners).toEqual([a.me.id]);
    expect(result.players.map((p) => p.score)).toEqual([20, 1]);
    a.close();
    b.close();
  });

  it('가위바위보 승자·동점자 판정과 5라운드 제한', async () => {
    const a = await sit(14, '바위');
    const b = await sit(14, '보자기');
    const c = await sit(14, '가위');
    const { id } = await a.call('gameCreate', { kind: 'rps' });
    await Promise.all([b.call('gameJoin', { id }), c.call('gameJoin', { id })]);
    let game = await a.call('gameStart', { id });
    await openInputs(id);
    await Promise.all([a, b, c].map((p) => p.call('gamePlay', { id, round: 1, choice: 'rock' })));
    game = await finish(a, id);
    expect(game.round).toBe(2);
    expect(game.players.every((p) => p.active && !p.played && !p.choice)).toBe(true);
    expect(game.house).toBeDefined();
    await openInputs(id);
    expect(await code(a.call('gamePlay', { id, round: 1, choice: 'rock' }))).toBe('ended');
    await Promise.all([
      a.call('gamePlay', { id, round: 2, choice: 'rock' }),
      b.call('gamePlay', { id, round: 2, choice: 'paper' }),
      c.call('gamePlay', { id, round: 2, choice: 'scissors' }),
    ]);
    game = await finish(a, id);
    expect(game.status).toBe('done');
    expect(game.winners).toEqual([{ rock: b.me.id, paper: c.me.id, scissors: a.me.id }[game.house!]]);
    a.close();
    b.close();
    c.close();
  });

  it('모집 만료 및 영업 마감 시 상태와 입력 정리', async () => {
    const a = await sit(15, '마감');
    const ad = await staff();
    const { id } = await a.call('gameCreate', { kind: 'draw' });
    expect((await finish(a, id)).status).toBe('cancelled');
    const g = await ad.call('gameCreate', { kind: 'rps' });
    await a.call('gameJoin', { id: g.id });
    await ad.call('gameStart', { id: g.id });
    await openInputs(g.id);
    await a.call('gamePlay', { id: g.id, round: 1, choice: 'rock' });
    await ad.call('gameHand', { id: g.id, round: 1, choice: 'paper' });
    await ad.call('popup', { b: '마감합니다' });
    await ad.call('closeDay', {});
    expect(await sql`select 1 from tt.games`).toHaveLength(0);
    expect(await sql`select 1 from tt.game_inputs`).toHaveLength(0);
    expect(await sql`select 1 from tt.game_hands`).toHaveLength(0);
    expect(await sql`select 1 from tt.kv where k = 'popup'`).toHaveLength(0);
    expect(await sql`select 1 from tt.events where kind in ('game','ungame','played','popup')`).toHaveLength(0);
    expect(await code(ad.call('gameCreate', { kind: 'quick' }))).toBe('closed');
    a.close();
    ad.close();
  });
});
