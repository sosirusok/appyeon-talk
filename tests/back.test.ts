import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { again, cid, code, codeOf, cron, dark, device, http, join, nicksAt, phone, sit, sql, staff, start, stop, tokenOf, waitOf } from './kit.js';

beforeAll(async () => {
  await start();
  await sql`update tt.kv set v = v || '{"ask":2}' where k = 'conf'`;
}, 30_000);
afterAll(stop);

describe('동일 테이블 재입장', () => {
  it('직원 승인 후 기존 대화 복원과 일행 입장', async () => {
    const boss = await staff();
    const [d1, d2] = [device(), device()];
    const a = await sit(17, '계산만함', { device: d1 });
    const b = await sit(17, '일행', { device: d2 });
    const other = await sit(18, '옆자리');
    const { room } = await a.call('dm', { to: other.me.id, cid: cid(), b: '안녕하세요' });
    await other.call('say', { r: room.id, cid: cid(), b: '반가워요' });
    await boss.call('clear', { no: 17, sid: a.me.sid });
    await a.until('bye');

    const p = await phone(17, '계산만함', d1);
    const w = waitOf(await p.ask('with'));
    expect(w).toMatchObject({ kind: 'back', mode: 'new', state: 'staff' });
    const h = await boss.until('a.handover', (x) => x.kind === 'back' && x.no === 17);
    expect(h.left).toBeGreaterThan(0);
    await boss.call('decide', { id: h.id, clear: true, cur: null });
    const a2 = await again(tokenOf(await p.ask('with', { ticket: w.ticket })));
    expect(a2.snap.me.id).toBe(a.me.id);
    await a2.call('say', { r: room.id, cid: cid(), b: '저 아직 있어요' });
    await other.until('msg', (e) => e.m.b === '저 아직 있어요');

    const p2 = await phone(17, '일행', d2);
    expect(p2.seen.party?.mine).toBe(true);
    const b2 = await again(tokenOf(await p2.ask('with')));
    expect(nicksAt(b2, 17)).toEqual(['계산만함', '일행']);
    [a, b, a2, b2, other, boss].forEach((x) => x.close());
  });

  it('재입장 거절 횟수 제한 및 다른 테이블 이용', async () => {
    const boss = await staff();
    const [d, d2] = [device(), device()];
    const a = await sit(19, '집에서접속', { device: d });
    const b = await sit(19, '일행', { device: d2 });
    await boss.call('clear', { no: 19, sid: a.me.sid });
    const p = await phone(19, '집에서접속', d);
    const p2 = await phone(19, '일행', d2);
    const open = async () => (await sql<{ id: string }[]>`select id from tt.handovers where no = 19 and state = 'staff'`)[0]!.id;
    // 두 휴대폰이 함께 기다리다 거절되면 각자 한 번씩만 센다
    waitOf(await p2.ask('with'));
    for (let i = 0; i < 3; i++) {
      const w = waitOf(await p.ask('with'));
      await boss.call('decide', { id: await open(), clear: false });
      expect(await p.ask('with', { ticket: w.ticket })).toEqual({ stay: 'back' });
    }
    expect(await p.ask('with')).toEqual({ stay: 'back' });
    expect(await p.ask('new')).toEqual({ stay: 'back' });
    expect(waitOf(await p2.ask('with')).state).toBe('staff');
    // 30분이 지나면 다시 물어볼 수 있다
    await sql`update tt.handovers set done_at = done_at - interval '31 minutes' where no = 19 and state = 'stay'`;
    expect(waitOf(await p.ask('with')).state).toBe('staff');
    expect(tokenOf(await join(20, '집에서접속', { device: d }))).toBeTruthy();
    [a, b, boss].forEach((x) => x.close());
  });

  it('중복 요청 병합과 퇴장 취소', async () => {
    const boss = await staff();
    const d = device();
    const a = await sit(27, '아직있음', { device: d });
    const mate = await sit(27, '일행');
    await boss.call('clear', { no: 27, sid: a.me.sid });
    await a.until('bye');
    const p = await phone(27, '아직있음', d);
    const first = waitOf(await p.ask('with'));
    const w = waitOf(await p.ask('with'));
    expect(w.ticket).not.toBe(first.ticket);
    expect((await sql`select count(*)::int as n from tt.handovers where no = 27`)[0]!.n).toBe(1);
    await boss.call('undo', { sid: a.me.sid });
    await boss.until('a.handover', (h) => h.no === 27 && h.state === 'clear');
    const a2 = await again(tokenOf(await p.ask('with', { ticket: w.ticket })));
    expect(a2.snap.me.id).toBe(a.me.id);
    expect(nicksAt(a2, 27)).toEqual(['아직있음', '일행']);
    // 응답 유실 시 재시도
    expect(await code(boss.call('undo', { sid: a.me.sid }))).toBe('ok');
    [a, a2, mate, boss].forEach((x) => x.close());
  });

  it('동시에 제출된 직원 응답 중 최초 결정 유지', async () => {
    const [one, two] = [await staff('카운터'), await staff('홀')];
    const d = device();
    const a = await sit(29, '왔다갔다', { device: d });
    await one.call('clear', { no: 29, sid: a.me.sid });
    const p = await phone(29, '왔다갔다', d);
    const w = waitOf(await p.ask('with'));
    const h = await two.until('a.handover', (x) => x.no === 29 && x.state === 'staff');
    await one.call('decide', { id: h.id, clear: false });
    expect(await code(two.call('decide', { id: h.id, clear: false }))).toBe('ok');
    expect(await code(two.call('decide', { id: h.id, clear: true, cur: null }))).toBe('done');
    expect(await p.ask('with', { ticket: w.ticket })).toEqual({ stay: 'back' });
    // 손님이 취소한 요청
    const w2 = waitOf(await p.ask('with'));
    const h2 = await two.until('a.handover', (x) => x.no === 29 && x.state === 'staff' && x.id !== h.id);
    await http('anon', 'unjoin', { ticket: w2.ticket });
    expect(await code(two.call('decide', { id: h2.id, clear: true, cur: null }))).toBe('missing');
    [a, one, two].forEach((x) => x.close());
  });

  it('강제 퇴장 후 직원 승인 필수', async () => {
    const boss = await staff();
    const d = device();
    const bad = await sit(33, '쫓겨남', { device: d });
    const mate = await sit(33, '친구');
    await boss.call('kick', { who: bad.me.id });
    await bad.until('bye');
    const p = await phone(33, '쫓겨남', d);
    const w = waitOf(await p.ask('with'));
    expect(w).toMatchObject({ kind: 'back', mode: 'with', kick: true });
    const h = await boss.until('a.handover', (x) => x.no === 33 && x.state === 'staff');
    expect(h.kick).toBe(true);
    await mate.call('answer', { id: h.id, as: 'mate' });
    expect(waitOf(await p.ask('with', { ticket: w.ticket })).state).toBe('staff');
    expect(mate.of('ask')).toHaveLength(0);
    expect((await again(mate.token)).snap.asks).toHaveLength(0);
    await boss.call('decide', { id: h.id, clear: true });
    expect(tokenOf(await p.ask('with', { ticket: w.ticket }))).toBeTruthy();
    [bad, mate, boss].forEach((x) => x.close());
  });

  it('다른 팀 착석 시 일행 확인 요청', async () => {
    const boss = await staff();
    const [d1, d2] = [device(), device()];
    const a = await sit(21, '나갔던사람', { device: d1 });
    const x = await sit(21, '모르는사람', { device: d2 });
    await boss.call('clear', { no: 21, sid: a.me.sid });
    await a.until('bye');
    const now = await sit(21, '지금손님');
    const p = await phone(21, '나갔던사람', d1);
    const w = waitOf(await p.ask('with'));
    expect(w).toMatchObject({ kind: 'back', mode: 'with' });
    const q = await now.until('ask', (e) => e.k === 'mate' && e.who.nick === '나갔던사람');
    expect(q.who).toEqual({ nick: '나갔던사람', g: 'm', face: 1 });
    await now.call('answer', { id: q.id, as: 'mate' });
    const a2 = await again(tokenOf(await p.ask('with', { ticket: w.ticket })));
    expect(nicksAt(a2, 21)).toEqual(['나갔던사람', '지금손님']);

    const p2 = await phone(21, '모르는사람', d2);
    const w2 = waitOf(await p2.ask('with'));
    const q2 = await now.until('ask', (e) => e.who.nick === '모르는사람');
    await now.call('answer', { id: q2.id, as: 'no' });
    expect(await p2.ask('with', { ticket: w2.ticket })).toEqual({ stay: 'back' });
    [a, x, a2, now, boss].forEach((c) => c.close());
  });

  it('확인 중인 손님 퇴장 시 직원 판단으로 전환', async () => {
    const boss = await staff();
    const d = device();
    const a = await sit(1, '나갔던사람', { device: d });
    await boss.call('clear', { no: 1, sid: a.me.sid });
    const now = await sit(1, '지금손님');
    const p = await phone(1, '나갔던사람', d);
    const w = waitOf(await p.ask('with'));
    const q = await now.until('ask', (x) => x.k === 'mate');
    await now.call('move', { code: await codeOf(2), all: true });
    await now.until('unask', (x) => x.id === q.id);
    await boss.until('a.handover', (x) => x.id === q.id && x.mode === 'new');
    expect(waitOf(await p.ask('with', { ticket: w.ticket }))).toMatchObject({ mode: 'new', state: 'staff' });
    expect((await again(now.token)).snap.asks).toHaveLength(0);
    // 이미 종료된 요청의 응답 무시
    await now.call('answer', { id: q.id, as: 'mate' });
    expect(waitOf(await p.ask('with', { ticket: w.ticket })).state).toBe('staff');
    await boss.call('decide', { id: q.id, clear: true, cur: null });
    const a2 = await again(tokenOf(await p.ask('with', { ticket: w.ticket })));
    expect(a2.snap.me.id).toBe(a.me.id);
    [a, a2, now, boss].forEach((x) => x.close());
  });

  it('일행 승인 후 테이블 구성 재검증', async () => {
    const boss = await staff();
    const d = device();
    const a = await sit(3, '느린폰', { device: d });
    await boss.call('clear', { no: 3, sid: a.me.sid });
    const now = await sit(3, '친구');
    const p = await phone(3, '느린폰', d);
    const w = waitOf(await p.ask('with'));
    const q = await now.until('ask', (x) => x.k === 'mate');
    await now.call('answer', { id: q.id, as: 'mate' });
    await now.call('leave', {});
    const other = await sit(3, '모르는팀');
    expect(await code(p.ask('with', { ticket: w.ticket }))).toBe('missing');
    [a, now, other, boss].forEach((x) => x.close());
  });

  it('일행 승인 범위에서 강제 퇴장자 제외', async () => {
    const boss = await staff();
    const [d1, d2] = [device(), device()];
    const bad = await sit(7, '내보낸손님', { device: d1 });
    const good = await sit(7, '착한일행', { device: d2 });
    await boss.call('kick', { who: bad.me.id });
    await boss.call('clear', { no: 7, sid: good.me.sid });
    const [p1, p2] = [await phone(7, '내보낸손님', d1), await phone(7, '착한일행', d2)];
    const w1 = waitOf(await p1.ask('with'));
    const w2 = waitOf(await p2.ask('with'));
    const h = await boss.until('a.handover', (x) => x.no === 7 && x.nick === '착한일행' && x.state === 'staff');
    await boss.call('decide', { id: h.id, clear: true, cur: null });
    const g = await again(tokenOf(await p2.ask('with', { ticket: w2.ticket })));
    expect(waitOf(await p1.ask('with', { ticket: w1.ticket }))).toMatchObject({ state: 'staff', mode: 'with', kick: true });
    expect(g.snap.asks).toHaveLength(0);
    const h1 = await boss.until('a.handover', (x) => x.no === 7 && x.kick && x.mode === 'with');
    await boss.call('decide', { id: h1.id, clear: true });
    expect(nicksAt(await again(tokenOf(await p1.ask('with', { ticket: w1.ticket }))), 7)).toEqual(['내보낸손님', '착한일행']);
    [bad, good, g, boss].forEach((x) => x.close());
  });

  it('일행의 자리 이동 이후 재입장 승인', async () => {
    const boss = await staff();
    const d = device();
    const bad = await sit(8, '내보낸손님', { device: d });
    const mate = await sit(8, '옮길일행');
    await boss.call('kick', { who: bad.me.id });
    const p = await phone(8, '내보낸손님', d);
    const w = waitOf(await p.ask('with'));
    await mate.call('move', { code: await codeOf(9), all: true });
    const h = await boss.until('a.handover', (x) => x.no === 8 && x.mode === 'new');
    expect(await code(boss.call('decide', { id: h.id, clear: true, cur: null }))).toBe('ok');
    const g = await again(tokenOf(await p.ask('with', { ticket: w.ticket })));
    expect(nicksAt(g, 8)).toEqual(['내보낸손님']);
    expect(nicksAt(g, 9)).toEqual(['옮길일행']);
    [bad, mate, g, boss].forEach((x) => x.close());
  });

  it('장기 부재 후 재입장 시 유휴 시간 갱신', async () => {
    const boss = await staff();
    const d = device();
    const a = await sit(10, '한참뒤', { device: d });
    await dark(a, 200);
    await cron();
    expect((await sql`select closed_why from tt.sessions where id = ${a.me.sid}`)[0]!.closed_why).toBe('idle');
    const p = await phone(10, '한참뒤', d);
    const w = waitOf(await p.ask('with'));
    const h = await boss.until('a.handover', (x) => x.no === 10 && x.state === 'staff');
    await boss.call('decide', { id: h.id, clear: true, cur: null });
    await cron();
    const g = await again(tokenOf(await p.ask('with', { ticket: w.ticket })));
    expect(g.snap.me.id).toBe(a.me.id);
    [g, boss].forEach((x) => x.close());
  });

  it('직원 복원 시 현재 테이블 상태 확인', async () => {
    const boss = await staff();
    const d = device();
    const old = await sit(22, '진짜손님', { device: d });
    await boss.call('clear', { no: 22, sid: old.me.sid });
    await old.until('bye');
    const wrong = await sit(22, '잘못앉음');
    const p = await phone(22, '진짜손님', d);
    const w = waitOf(await p.ask('new'));
    const h = await boss.until('a.handover', (x) => x.kind === 'back' && x.no === 22);
    expect(h.mode).toBe('new');
    expect(await code(boss.call('decide', { id: h.id, clear: true, cur: null }))).toBe('changed');
    await boss.call('decide', { id: h.id, clear: true, cur: wrong.me.sid });
    expect((await wrong.until('bye')).why).toBe('replaced');
    const back = await again(tokenOf(await p.ask('new', { ticket: w.ticket })));
    expect(back.snap.me).toMatchObject({ id: old.me.id, t: 22 });
    [old, wrong, back, boss].forEach((x) => x.close());
  });

  it('자진 퇴장과 강제 퇴장의 재입장 조건 구분', async () => {
    const boss = await staff();
    const d = device();
    const a = await sit(23, '들락날락', { device: d });
    await a.call('leave', {});
    const b = await sit(23, '들락날락', { device: d });
    await boss.call('kick', { who: b.me.id });
    expect((await b.until('bye')).why).toBe('kick');
    expect(waitOf(await (await phone(23, '들락날락', d)).ask('with')).kind).toBe('back');
    [a, b, boss].forEach((x) => x.close());
  });
});

describe('일행 관리', () => {
  it('장기 부재자 제외 및 닉네임 재사용', async () => {
    const ghost = await sit(24, '민지');
    const mate = await sit(24, '그대로');
    await dark(ghost, 50);
    const p = await sit(24, '민지');
    expect(p.snap.me.nick).toBe('민지');
    const back = await again(ghost.token);
    expect(back.snap.me.nick).toBe('민지2');
    [mate, p, back].forEach((x) => x.close());
  });

  it('일행에서 제외할 때 접속 여부에 따른 처리', async () => {
    const boss = await staff();
    const d = device();
    const gone = await sit(25, '아까그사람', { device: d });
    const me = await sit(25, '나');
    expect(await me.call('drop', { who: gone.me.id })).toEqual({ out: false });
    await boss.until('msg', (e) => e.m.k === 'call' && e.m.b.includes('아까그사람'));
    expect(gone.bye).toBeNull();
    await dark(gone, 5);
    expect(await me.call('drop', { who: gone.me.id })).toEqual({ out: true });
    expect((await again(gone.token)).bye?.why).toBe('replaced');
    // 제외된 일행의 기존 링크 재사용 방지
    expect(waitOf(await (await phone(25, '아까그사람', d)).ask('with')).kind).toBe('back');
    expect(await code(me.call('drop', { who: me.me.id }))).toBe('missing');
    [me, boss].forEach((x) => x.close());
  });

  it('재접속 후 채팅 제한과 차단 유지', async () => {
    const boss = await staff();
    const [bad, good] = [device(), device()];
    const a = await sit(26, '시끄러움', { device: bad });
    const b = await sit(27, '피해자', { device: good });
    const friend = await sit(27, '친구');
    await b.call('block', { who: a.me.id, on: true });
    await boss.call('mute', { who: a.me.id, min: 30 });
    await a.call('leave', {});
    const a2 = await sit(26, '새이름', { device: bad });
    expect(a2.snap.me.mute).toBeGreaterThan(Date.now());
    expect((await b.until('block')).id).toBe(a2.me.id);
    // 차단한 쪽이 다시 들어와도 목록이 남아 있다
    await b.call('leave', {});
    const b2 = await sit(27, '피해자', { device: good });
    expect(b2.snap.blocks).toContain(a2.me.id);

    // 차단한 사람이 있는 방에는 부를 수 없다
    await boss.call('mute', { who: a2.me.id, min: 0 });
    const { room } = await a2.call('dm', { to: friend.me.id, cid: cid(), b: '안녕' });
    await friend.call('say', { r: room.id, cid: cid(), b: '네' });
    expect(await code(friend.call('invite', { r: room.id, who: b2.me.id }))).toBe('nodm');
    [a, a2, b, b2, friend, boss].forEach((x) => x.close());
  });

  it('입장 후 10분간 성별 수정 허용', async () => {
    const a = await sit(28, '실수', { g: 'm' });
    const b = await sit(29, '구경');
    expect((await a.call('profile', { g: 'f' })).g).toBe('f');
    await b.until('member', (m) => m.id === a.me.id && m.g === 'f');
    await sql`update tt.members set at = at - interval '11 minutes' where id = ${a.me.id}`;
    expect(await code(a.call('profile', { g: 'm' }))).toBe('bad');
    [a, b].forEach((x) => x.close());
  });
});

describe('직원 처리', () => {
  it('테이블 교체 감지 및 중복 퇴장 방지', async () => {
    const boss = await staff();
    const old = await sit(30, '앞손님');
    await dark(old, 50);
    const now = await sit(30, '새손님', { mode: 'new', deny: old.me.sid });
    expect(await code(boss.call('clear', { no: 30, sid: old.me.sid }))).toBe('changed');
    expect(now.bye).toBeNull();
    const one = await boss.call('clear', { no: 30, sid: now.me.sid });
    const two = await boss.call('clear', { no: 30, sid: now.me.sid });
    expect(two.sid).toBe(one.sid);
    expect(Math.abs(two.undo - one.undo)).toBeLessThan(1500);
    [now, boss].forEach((x) => x.close());
  });

  it('퇴장 후에도 신고 기기에 차단 적용', async () => {
    const boss = await staff();
    const d = device();
    const bad = await sit(31, '도망', { device: d });
    const me = await sit(32, '신고함');
    await bad.call('leave', {});
    await me.call('report', { who: bad.me.id, why: '기타', text: '' });
    const r = await boss.until('a.report', (x) => x.target?.nick === '도망');
    const again_ = await sit(33, '새이름', { device: d });
    await boss.call('resolve', { id: r.id, act: '문제 없음' });
    // 다른 직원의 선처리 이후 동일 기기 차단 중복 방지
    expect(await code(boss.call('resolve', { id: r.id, act: '1시간 대화 금지' }))).toBe('done');
    for (const act of ['오늘 차단', '오늘 차단', '계속 차단']) await boss.call('resolve', { id: r.id, act, ban: 12 });
    expect((await boss.call('bans', {})).list.filter((b) => b.who.includes('도망'))).toHaveLength(1);
    expect((await again_.until('bye')).why).toBe('ban');
    expect(await code(join(33, '또', { device: d }))).toBe('banned');
    [bad, me, again_, boss].forEach((x) => x.close());
  });
});
