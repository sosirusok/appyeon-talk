import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { again, cid, code, codeOf, cron, dark, http, late, nicksAt, phone, sit, sleep, sql, staff, start, stop, tokenOf, waitOf } from './kit.js';

beforeAll(async () => {
  await start();
  await sql`update tt.kv set v = v || '{"ask":2}' where k = 'conf'`;
}, 30_000);
afterAll(stop);

describe('테이블 교대', () => {
  it('기존 손님 미응답 시 자동 교대', async () => {
    const old = await sit(1, '앞손님');
    const me = await phone(1, '새손님');
    expect(me.seen.party?.who.map((w) => w.nick)).toEqual(['앞손님']);
    const w = waitOf(await me.ask('new'));
    expect(w).toMatchObject({ state: 'asking', kind: 'new' });
    expect((await old.until('ask')).who.nick).toBe('새손님');
    expect(waitOf(await me.ask('new', { ticket: w.ticket })).ticket).toBe(w.ticket);
    await sleep(2100);
    const g = await again(tokenOf(await me.ask('new', { ticket: w.ticket })));
    expect((await old.until('bye')).why).toBe('replaced');
    expect(nicksAt(g, 1)).toEqual(['새손님']);
    [old, g].forEach((x) => x.close());
  });

  it('동일 일행 4명의 동시 교대 요청', async () => {
    const boss = await staff();
    const old = await sit(2, '앞손님');
    const four = await Promise.all(['하나', '둘', '셋', '넷'].map((n) => phone(2, n)));
    const waits = await Promise.all(four.map(async (p) => waitOf(await p.ask('new'))));
    await sleep(300);
    // 앞 손님에게는 한 번만 묻는다
    expect(old.of('ask')).toHaveLength(1);
    await sleep(1900);
    const tokens = await Promise.all(four.map(async (p, i) => tokenOf(await p.ask('new', { ticket: waits[i]!.ticket }))));
    const seats = await Promise.all(tokens.map((t) => again(t)));
    expect(new Set(seats.map((s) => s.snap.me.sid)).size).toBe(1);
    expect(seats.flatMap((s) => [...s.of('ask'), ...s.snap.asks])).toHaveLength(0);
    expect(seats.some((s) => s.bye)).toBe(false);
    await boss.until('a.handover', (h) => h.no === 2 && h.state === 'clear' && h.auto);
    [old, boss, ...seats].forEach((x) => x.close());
  });

  it('장기 부재 테이블의 신규 일행 입장', async () => {
    const old = await sit(3, '나간손님');
    await dark(old, 50);
    const four = await Promise.all(['가', '나', '다', '라'].map((n) => phone(3, n)));
    // 네 기기 모두 같은 테이블 상태에서 요청
    expect(four.every((p) => p.seen.party?.who[0]?.nick === '나간손님')).toBe(true);
    const seats = await Promise.all(four.map(async (p) => again(tokenOf(await p.ask('new')))));
    expect(new Set(seats.map((s) => s.snap.me.sid)).size).toBe(1);
    expect((await sql`select count(*)::int as n from tt.members where sid = ${seats[0]!.snap.me.sid} and left_at is null`)[0]!.n).toBe(4);
    seats.forEach((x) => x.close());
  });

  it('입장 대기 중 기존 일행 변경 시 재확인', async () => {
    const gone = await sit(28, '옛손님');
    const me = await phone(28, '늦은손님');
    await http('guest', 'leave', {}, gone.token);
    const now = await sit(28, '지금팀');
    await sql`update tt.sessions set at = now() - interval '25 minutes' where no = 28 and closed_at is null`;
    expect(waitOf(await me.ask('new')).state).toBe('asking');
    expect((await now.until('ask')).who.nick).toBe('늦은손님');
    now.close();
  });

  it('10분 이상 화면을 보지 않은 손님의 자리 확인', async () => {
    const old = await sit(4, '얘기중');
    await dark(old, 15);
    const p = await phone(4, '새손님');
    expect(waitOf(await p.ask('new')).state).toBe('asking');
    // 알림을 보고 다시 켜면 질문이 그대로 떠 있다
    const back = await again(old.token);
    expect(back.snap.asks[0]).toMatchObject({ no: 4, k: 'here', who: { nick: '새손님' } });
    back.close();
  });

  it('QR 재확인 기한 초과 시 자리 반환', async () => {
    const old = await sit(5, '집에간손님');
    const p = await phone(5, '새손님');
    const w = waitOf(await p.ask('new'));
    await old.call('answer', { id: (await old.until('ask')).id, as: 'here' });
    await old.until('ask', (q) => q.k === 'scan');
    const again_ = waitOf(await p.ask('new', { ticket: w.ticket }));
    expect(again_.state).toBe('claim');
    expect(again_.until - Date.now()).toBeGreaterThan(50_000);
    await late(5);
    expect(tokenOf(await p.ask('new', { ticket: w.ticket }))).toBeTruthy();
    expect((await old.until('bye')).why).toBe('replaced');
    old.close();
  });

  it('QR 재인증 후 직원 확인 대기', async () => {
    const boss = await staff();
    const old = await sit(6, '아직있음');
    const p = await phone(6, '새손님');
    const w = waitOf(await p.ask('new'));
    await old.call('answer', { id: (await old.until('ask')).id, as: 'here' });
    expect(await old.call('rescan', { code: await codeOf(6) })).toMatchObject({ same: true, both: true });
    await old.until('unask');
    const h = await boss.until('a.handover', (x) => x.no === 6 && x.state === 'staff');
    await sleep(2100);
    expect(waitOf(await p.ask('new', { ticket: w.ticket })).state).toBe('staff');
    await boss.call('decide', { id: h.id, clear: false });
    expect(await p.ask('new', { ticket: w.ticket })).toEqual({ stay: 'new' });
    expect(old.bye).toBeNull();
    // 재인식 직후에는 직원이 확인
    old.forget();
    expect(waitOf(await p.ask('new')).state).toBe('staff');
    await sleep(150);
    expect(old.of('ask')).toHaveLength(0);
    const h2 = await boss.until('a.handover', (x) => x.no === 6 && x.state === 'staff' && x.id !== h.id);
    await boss.call('decide', { id: h2.id, clear: true });
    expect((await old.until('bye')).why).toBe('replaced');
    [old, boss].forEach((x) => x.close());
  });

  it('응답 기한 만료 후 QR 재인식으로 입장', async () => {
    const old = await sit(32, '안보는손님');
    const p = await phone(32, '새손님');
    waitOf(await p.ask('new'));
    await late(32);
    expect(tokenOf(await p.ask('new'))).toBeTruthy();
    expect((await old.until('bye')).why).toBe('replaced');
    old.close();
  });

  it('기존 손님의 퇴장 응답 시 즉시 교대', async () => {
    const old = await sit(7, '나감');
    const p = await phone(7, '새손님');
    const w = waitOf(await p.ask('new'));
    await old.call('answer', { id: (await old.until('ask')).id, as: 'left' });
    expect(tokenOf(await p.ask('new', { ticket: w.ticket }))).toBeTruthy();
    old.close();
  });

  it('기존 손님의 일행 승인', async () => {
    const old = await sit(8, '먼저온친구');
    const p = await phone(8, '늦은친구');
    const w = waitOf(await p.ask('new'));
    await old.call('answer', { id: (await old.until('ask')).id, as: 'mate' });
    const g = await again(tokenOf(await p.ask('new', { ticket: w.ticket })));
    expect(nicksAt(g, 8)).toEqual(['늦은친구', '먼저온친구']);
    expect(old.bye).toBeNull();
    [old, g].forEach((x) => x.close());
  });

  it('신규 손님 연결 종료 후에도 교대 시한 유지', async () => {
    const old = await sit(9, '앞손님');
    const p = await phone(9, '잠든손님');
    const w = waitOf(await p.ask('new'));
    await late(9);
    await cron();
    expect((await old.until('bye')).why).toBe('replaced');
    const g = await again(tokenOf(await p.ask('new', { ticket: w.ticket })));
    expect(nicksAt(g, 9)).toEqual(['잠든손님']);
    [old, g].forEach((x) => x.close());
  });

  it('다른 테이블 입장 시 잘못된 교대 요청 취소', async () => {
    const old = await sit(10, '앞손님');
    const p = await phone(10, '성격급함');
    const w = waitOf(await p.ask('new'));
    await old.until('ask');
    const g = await sit(11, '성격급함', { device: p.d });
    await old.until('unask');
    await late(10);
    await cron();
    expect(old.bye).toBeNull();
    expect(await code(p.ask('new', { ticket: w.ticket }))).toBe('missing');
    expect(await code(g.call('say', { r: 'lobby', cid: cid(), b: '여기 잘 있어요' }))).toBe('ok');
    [old, g].forEach((x) => x.close());
  });

  it('요청자 이동 시 남은 대기자 유무에 따른 처리', async () => {
    const [one, two] = [await sit(10, '십번'), await sit(11, '십일번')];
    const [p, q] = [await phone(10, '갈팡질팡'), await phone(10, '일행')];
    waitOf(await p.ask('new'));
    waitOf(await q.ask('new'));
    await one.until('ask', (x) => x.who.nick === '갈팡질팡');
    const p2 = await phone(11, '갈팡질팡', p.d);
    waitOf(await p2.ask('new'));
    await two.until('ask');
    // 묻는 사람만 바뀌고 질문은 남는다
    await one.until('ask', (x) => x.who.nick === '일행');
    expect((await sql`select no from tt.handovers where nick = '갈팡질팡' and state = 'asking'`).map((r) => r.no)).toEqual([11]);
    [one, two].forEach((x) => x.close());
    await sql`update tt.handovers set state = 'cancel' where no in (10, 11)`;
  });

  it('교대 승인 후 테이블 구성 변경과 일행 판정', async () => {
    const boss = await staff();
    const old = await sit(30, '앞손님');
    const [p, q, r] = [await phone(30, '느린폰'), await phone(30, '일행'), await phone(30, '늦은일행')];
    const [w, w2, w3] = [waitOf(await p.ask('new')), waitOf(await q.ask('new')), waitOf(await r.ask('new'))];
    await boss.call('clear', { no: 30, sid: old.me.sid });
    const quick = await sit(30, '그사이앉음');
    expect(await code(p.ask('new', { ticket: w.ticket }))).toBe('missing');
    await quick.call('leave', {});
    const a = await again(tokenOf(await p.ask('new', { ticket: w.ticket })));
    const b = await again(tokenOf(await q.ask('new', { ticket: w2.ticket })));
    expect(nicksAt(b, 30)).toEqual(['느린폰', '일행']);
    // 장기 미접속 시 대기 요청 만료
    await sql`update tt.handovers set done_at = now() - interval '11 minutes' where no = 30`;
    expect(await code(r.ask('new', { ticket: w3.ticket }))).toBe('missing');
    [old, quick, a, b, boss].forEach((x) => x.close());
  });

  it('입장 응답 유실 시 재시도 결과 유지', async () => {
    const boss = await staff();
    const old = await sit(31, '앞손님');
    const p = await phone(31, '신호약함');
    const w = waitOf(await p.ask('new'));
    await boss.call('clear', { no: 31, sid: old.me.sid });
    const one = await p.ask('new', { ticket: w.ticket });
    const two = await p.ask('new', { ticket: w.ticket });
    if (!('me' in one && 'me' in two)) throw new Error('not seated');
    expect(two.me.id).toBe(one.me.id);
    const g = await again(tokenOf(two));
    expect(nicksAt(g, 31)).toEqual(['신호약함']);
    // 자진 퇴장 후 기존 승인 무효
    await g.call('leave', {});
    expect(await code(p.ask('new', { ticket: w.ticket }))).toBe('missing');
    [old, g, boss].forEach((x) => x.close());
  });

  it('퇴장 취소 후 기존 교대 승인 무효화', async () => {
    const boss = await staff();
    const old = await sit(32, '아직있음');
    const p = await phone(32, '새손님');
    const w = waitOf(await p.ask('new'));
    await boss.call('clear', { no: 32, sid: old.me.sid });
    await boss.call('undo', { sid: old.me.sid });
    await old.until('back');
    expect(await code(p.ask('new', { ticket: w.ticket }))).toBe('missing');
    expect(waitOf(await p.ask('new')).state).toBe('asking');
    [old, boss].forEach((x) => x.close());
    await sql`update tt.handovers set state = 'cancel' where no = 32`;
  });

  it('최근 QR 재확인 직후 직원 확인으로 전환', async () => {
    const boss = await staff();
    const old = await sit(29, '확인됨');
    const p = await phone(29, '새손님');
    waitOf(await p.ask('new'));
    await old.until('ask');
    expect(await old.call('rescan', { code: await codeOf(29) })).toMatchObject({ same: true, both: true });
    const h = await boss.until('a.handover', (x) => x.no === 29 && x.state === 'staff');
    // 요청 시각과 승인 시각 구분
    await sql`update tt.handovers set at = now() - interval '12 minutes' where id = ${h.id}`;
    await boss.call('decide', { id: h.id, clear: false });
    old.forget();
    const q = await phone(29, '또새손님');
    expect(waitOf(await q.ask('new')).state).toBe('staff');
    await boss.until('a.handover', (x) => x.no === 29 && x.nick === '또새손님' && x.state === 'staff');
    expect(old.of('ask')).toHaveLength(0);
    [old, boss].forEach((x) => x.close());
  });

  it('취소 시 기존 손님의 확인 창 닫기', async () => {
    const old = await sit(12, '앞손님');
    const p = await phone(12, '변심');
    const w = waitOf(await p.ask('new'));
    await old.until('ask');
    await http('anon', 'unjoin', { ticket: w.ticket });
    await old.until('unask');
    await late(12);
    await cron();
    expect(old.bye).toBeNull();
    old.close();
  });
});

describe('자리 이동', () => {
  it('이전 테이블의 뒤늦은 응답 무시', async () => {
    const old = await sit(13, '옮긴손님');
    const p = await phone(13, '새손님');
    const w = waitOf(await p.ask('new'));
    const q = await old.until('ask');
    await old.call('answer', { id: q.id, as: 'here' });
    expect(await old.call('rescan', { code: await codeOf(14) })).toMatchObject({ same: false, no: 14 });
    expect(await old.call('move', { code: await codeOf(14), all: true })).toEqual({ t: 14 });
    await old.until('unask');
    const g = await again(tokenOf(await p.ask('new', { ticket: w.ticket })));
    expect(nicksAt(g, 13)).toEqual(['새손님']);
    await old.call('answer', { id: q.id, as: 'left' });
    await sleep(100);
    expect(old.bye).toBeNull();
    [old, g].forEach((x) => x.close());
  });

  it('이동 승인 대기 중 기존 테이블의 대화 보존', async () => {
    const stale = await sit(17, '나간손님');
    const me = await sit(18, '이사');
    const pal = await sit(19, '말벗');
    const { room } = await me.call('dm', { to: pal.me.id, cid: cid(), b: '안녕하세요' });
    const p = await phone(18, '새손님');
    const w = waitOf(await p.ask('new'));
    await me.call('answer', { id: (await me.until('ask')).id, as: 'here' });
    const r = await me.call('rescan', { code: await codeOf(17) });
    if (r.same) throw new Error('same');
    const args = { code: await codeOf(17), all: true, mode: 'new' as const, deny: r.party!.sid };
    const mv = waitOf(await me.call('move', args));
    // 원래 자리에 남은 시간은 1초, 옮겨 갈 자리의 대답은 2초 뒤
    await sql`update tt.handovers set until = now() + interval '1 second' where no = 18 and state = 'claim'`;
    expect(waitOf(await me.call('move', { ...args, ticket: mv.ticket })).state).toBe('asking');
    await sleep(2100);
    expect(waitOf(await p.ask('new', { ticket: w.ticket })).state).toBe('claim');
    expect(await me.call('move', { ...args, ticket: mv.ticket })).toEqual({ t: 17 });
    expect(nicksAt(await again(tokenOf(await p.ask('new', { ticket: w.ticket }))), 18)).toEqual(['새손님']);
    expect((await stale.until('bye')).why).toBe('replaced');
    expect(me.bye).toBeNull();
    await pal.call('say', { r: room.id, cid: cid(), b: '어디로 갔어요?' });
    await me.until('msg', (e) => e.m.b === '어디로 갔어요?');
    [stale, me, pal].forEach((x) => x.close());
  });

  it('이동 대상 테이블의 교대 요청', async () => {
    const gone = await sit(15, '나간손님');
    const me = await sit(16, '이사');
    const mate = await sit(16, '이사친구');
    const r = await me.call('rescan', { code: await codeOf(15) });
    if (r.same) throw new Error('same');
    const args = { code: await codeOf(15), all: true, mode: 'new' as const, deny: r.party!.sid };
    const w = waitOf(await me.call('move', args));
    expect((await gone.until('ask')).who.nick).toBe('이사');
    await sleep(2100);
    expect(await me.call('move', { ...args, ticket: w.ticket })).toEqual({ t: 15 });
    expect((await gone.until('bye')).why).toBe('replaced');
    await mate.until('me', (m) => m.t === 15);
    const now = await again(me.token);
    expect(nicksAt(now, 15)).toEqual(['이사', '이사친구']);
    [gone, me, mate, now].forEach((x) => x.close());
  });
});
