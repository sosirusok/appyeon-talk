import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { again, cid, code, codeOf, cron, device, http, sit, sql, staff, start, stop, sync } from './kit.js';

beforeAll(() => start(), 30_000);
afterAll(stop);
const lobby = (b: string) => ({ r: 'lobby', cid: cid(), b });

describe('테이블 정리', () => {
  it('직원 퇴장 처리와 1분 이내 복원', async () => {
    const boss = await staff();
    const a = await sit(21, '계산함');
    const b = await sit(22, '남은사람');
    const { room } = await a.call('dm', { to: b.me.id, cid: cid(), b: 'ㅎㅇ' });
    await b.call('say', { r: room.id, cid: cid(), b: 'ㅎㅇㅎㅇ' });
    const post = await a.call('post', { m: 1, f: 0, want: 'any', title: '아무나' });
    const { sid } = await boss.call('clear', { no: 21, sid: a.me.sid });
    const bye = await a.until('bye');
    expect(bye.why).toBe('staff');
    expect(bye.receipt).toMatchObject({ t: 21, nick: '계산함', msgs: 1, tables: 1 });
    await b.until('gone', (e) => e.ids.includes(a.me.id));
    await b.until('table', (e) => e.no === 21 && e.s === null);
    await b.until('room', (r) => r.id === room.id && r.end === 'gone');
    await b.until('unpost');
    expect((await again(b.token)).snap.posts).toEqual([]);
    expect(await code(a.call('say', lobby('나 아직 있음')))).toBe('gone');
    expect(await code(http('guest', 'say', lobby('나 아직 있음'), a.token))).toBe('gone');
    // 퇴장 후 새로고침과 HTTP 동기화 모두 복원 가능
    const late = await again(a.token);
    expect((await late.until('bye')).undo).toBeGreaterThan(Date.now());
    expect(await code(late.call('say', lobby('새로고침하면 되나')))).toBe('gone');
    // 오프라인 기기의 퇴장 내역 동기화
    expect((await sync(a.token)).a.bye).toMatchObject({ why: 'staff', undo: expect.any(Number), receipt: { t: 21, nick: '계산함', msgs: 1, tables: 1 } });
    expect(late.bye?.receipt).toEqual(bye.receipt);

    b.forget();
    await boss.call('undo', { sid });
    await Promise.all([a.until('back'), late.until('back')]);
    // 모집글도 그대로 돌아온다
    expect((await b.until('post')).id).toBe(post.id);
    expect((await again(b.token)).snap.posts.map((p) => p.title)).toEqual(['아무나']);
    expect((await sync(a.token)).a.snap?.me.t).toBe(21);
    const a2 = await again(a.token);
    expect(a2.snap.me.t).toBe(21);
    await a2.call('say', { r: room.id, cid: cid(), b: '돌아왔어요' });
    await b.until('msg', (e) => e.m.b === '돌아왔어요');
    [a, late, a2, b, boss].forEach((x) => x.close());
  });

  it('복원 기한 만료 및 새 손님 입장 후 복원 제한', async () => {
    const boss = await staff();
    const a = await sit(20, '늦은되돌림');
    const { sid } = await boss.call('clear', { no: 20, sid: a.me.sid });
    await a.until('bye');
    await sql`update tt.sessions set closed_at = closed_at - interval '2 minutes' where id = ${sid}`;
    await sql`update tt.members set left_at = left_at - interval '2 minutes' where id = ${a.me.id}`;
    const gone = await again(a.token);
    expect(gone.bye).toMatchObject({ why: 'staff', receipt: { nick: '늦은되돌림', mins: 1 } });
    expect(gone.bye?.undo).toBeUndefined();
    expect(await gone.closed).toBe(4001);
    expect(await code(boss.call('undo', { sid }))).not.toBe('ok');

    const b = await sit(19, '먼저온손님');
    const s2 = (await boss.call('clear', { no: 19, sid: b.me.sid })).sid;
    const c = await sit(19, '새로온손님');
    expect(await code(boss.call('undo', { sid: s2 }))).not.toBe('ok');
    expect(await code(c.call('say', lobby('여기 제 자리예요')))).toBe('ok');
    [a, b, c, boss].forEach((x) => x.close());
  });

  it('장기 부재자 표시와 복귀·교대 처리', async () => {
    const a = await sit(26, '잠수');
    const b = await sit(27, '목격자');
    a.close();
    await sql`update tt.members set live = false, seen_at = now() - interval '50 minutes' where id = ${a.me.id}`;
    await cron();
    await b.until('gone', (e) => e.ids.includes(a.me.id));
    await b.until('table', (e) => e.no === 26 && e.s === null);
    b.forget();
    const back = await again(a.token);
    expect(back.snap.me.nick).toBe('잠수');
    await b.until('member', (m) => m.id === a.me.id);
    back.close();
    await sql`update tt.members set live = false, hidden = true, seen_at = now() - interval '50 minutes' where id = ${a.me.id}`;
    const n = await sit(26, '새사람', { mode: 'new' });
    expect((await again(a.token)).bye?.why).toBe('replaced');
    n.close();
    b.close();
  });

  it('QR 재확인 전 채팅 제한 및 직원 호출 허용', async () => {
    const a = await sit(28, '집에감');
    await sql`update tt.members set ok_at = now() - interval '4 hours' where id = ${a.me.id}`;
    expect(await code(a.call('say', lobby('집이다')))).toBe('rescan');
    await a.call('call', { b: '물 주세요', cid: cid() });
    expect(await a.call('rescan', { code: await codeOf(28) })).toMatchObject({ same: true });
    expect(await code(a.call('say', lobby('매장이다')))).toBe('ok');
    a.close();
  });

  it('기기당 테이블 하나만 유지', async () => {
    const d = device();
    const a = await sit(29, '옮김', { device: d });
    const b = await sit(30, '옮김', { device: d });
    expect(b.snap.members.filter((m) => m.nick === '옮김').map((m) => m.t)).toEqual([30]);
    a.close();
    b.close();
  });
});

describe('자리 이동과 합석', () => {
  it('테이블 전체 이동 시 모집글과 개인 채팅 유지', async () => {
    const a = await sit(31, '이사');
    const b = await sit(32, '이웃');
    const { room } = await a.call('dm', { to: b.me.id, cid: cid(), b: 'hi' });
    await a.call('post', { m: 1, f: 0, want: 'f', title: '이사 중' });
    expect(await a.call('rescan', { code: await codeOf(10) })).toMatchObject({ same: false, no: 10, party: null });
    await a.call('move', { code: await codeOf(10), all: true });
    await b.until('member', (m) => m.id === a.me.id && m.t === 10);
    await b.until('post', (p) => p.t === 10);
    await b.until('table', (e) => e.no === 31 && e.s === null);
    await b.call('say', { r: room.id, cid: cid(), b: '거기로 갔네요' });
    await a.until('msg', (e) => e.m.b === '거기로 갔네요');
    a.close();
    b.close();
  });

  it('합석 시 닉네임 충돌 처리와 알림 대상 변경', async () => {
    const boss = await staff();
    const a = await sit(11, '민지');
    const b = await sit(8, '민지');
    // 테이블 상태 불일치 시 이동 거부. 합석 후 복원 불가.
    expect(await code(boss.call('seat', { from: 11, to: 8, sid: a.me.sid, into: null }))).toBe('changed');
    expect(await code(boss.call('seat', { from: 11, to: 8, sid: b.me.sid, into: b.me.sid }))).toBe('changed');
    await boss.call('seat', { from: 11, to: 8, sid: a.me.sid, into: b.me.sid });
    const me = await a.until('me', (m) => m.t === 8);
    expect(me.nick).toBe('민지2');
    expect(me.sid).toBe(b.me.sid);
    // 옮긴 뒤에는 새 일행에게 가는 신호(교대 확인)도 받는다
    const p = { code: await codeOf(8), nick: '새팀', g: 'm' as const, face: 2, device: device(), mode: 'new' as const };
    await http('anon', 'join', p);
    await a.until('ask', (e) => e.no === 8);
    [a, b, boss].forEach((x) => x.close());
  });
});

