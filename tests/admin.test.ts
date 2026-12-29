import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DayStats } from '../shared/types.js';
import { cid, code, codeOf, cron, device, http, join, PASSWORD, PORTS, sit, sleep, sql, staff, start, stop } from './kit.js';

beforeAll(() => start(), 30_000);
afterAll(stop);
const lobby = (b: string) => ({ r: 'lobby', cid: cid(), b });

describe('직원 권한', () => {
  it('로그인 실패 및 인증 없는 요청 거부', async () => {
    expect(await code(http('admin', 'login', { pw: 'x', name: '누구' }))).toBe('auth');
    expect(await code(http('admin', 'clear', { no: 1 }, 'fake'))).toBe('auth');
    const a = await sit(2, '손님임');
    expect(await code(http('guest', 'clear', { no: 1 }, a.token))).toBe('bad');
    expect(await code(http('admin', 'clear', { no: 1 }, a.token))).toBe('auth');
    a.close();
  });

  it('채팅 제한, 퇴장, 차단, 공지, 전체 채팅 잠금과 메시지 숨김', async () => {
    const boss = await staff();
    const d = device();
    const a = await sit(2, '문제손님', { device: d });
    const b = await sit(3, '피해자');
    await boss.call('mute', { who: a.me.id, min: 60 });
    const { mute } = await a.until('me', (m) => !!m.mute);
    // 더 짧게 다시 막아도 이미 막은 시간이 줄지 않는다
    await boss.call('mute', { who: a.me.id, min: 10 });
    expect(Number((await sql`select tt.ms(mute_at) as at from tt.members where id = ${a.me.id}`)[0]!.at)).toBe(mute);
    expect(await code(a.call('say', lobby('?')))).toBe('muted');
    await boss.call('mute', { who: a.me.id, min: 0 });
    const m = await a.call('say', lobby('불쾌한 글'));
    await boss.call('hide', { id: m.id });
    await b.until('del', (e) => e.id === m.id && e.by === 'staff');
    await b.call('report', { msg: m.id, r: 'lobby', why: '욕설·비방', text: '무서워요' });
    const rep = await boss.until('a.report');
    expect(rep.target?.nick).toBe('문제손님');
    expect(rep.ctx.length).toBeGreaterThan(0);
    await boss.call('resolve', { id: rep.id, act: '내보냄' });
    await boss.call('kick', { who: a.me.id, ban: 12 });
    expect((await a.until('bye')).why).toBe('ban');
    expect(await code(join(2, '또왔지', { device: d }))).toBe('banned');
    await boss.call('conf', { freeze: true });
    await b.until('conf', (c) => c.freeze);
    expect(await code(b.call('say', lobby('말할래')))).toBe('frozen');
    await boss.call('say', { b: '10시부터 생맥 이벤트!', cid: cid() });
    expect((await b.until('msg', (e) => e.m.k === 'staff')).m.staff).toBe('카운터');
    await boss.call('conf', { freeze: false });
    await b.until('conf', (c) => !c.freeze);
    expect(await code(b.call('say', lobby('말할래')))).toBe('ok');
    [a, b, boss].forEach((x) => x.close());
  });

  it('직원 호출 응답과 개인 대화방 접근 제한', async () => {
    const boss = await staff();
    const a = await sit(2, '호출');
    const b = await sit(3, '비밀');
    const { room } = await a.call('call', { b: '물 주세요', cid: cid() });
    const r = await boss.until('a.room', (x) => x.id === room.id);
    expect(r.k).toBe('staff');
    await boss.until('msg', (e) => e.r === room.id && e.m.k === 'call');
    await boss.call('reply', { r: room.id, b: '바로 갈게요', cid: cid() });
    await a.until('msg', (e) => e.m.b === '바로 갈게요' && e.m.staff === '카운터');
    await boss.until('a.room', (x) => x.id === room.id && !x.todo);
    const d = await a.call('dm', { to: b.me.id, cid: cid(), b: '우리만의 얘기' });
    await sleep(150);
    expect(boss.of('msg').some((e) => e.m.b === '우리만의 얘기')).toBe(false);
    expect(await code(boss.call('load', { r: d.room.id }))).toBe('missing');
    expect(await code(boss.call('reply', { r: d.room.id, b: 'x', cid: cid() }))).toBe('ended');
    [a, b, boss].forEach((x) => x.close());
  });

  it('미처리 호출 유지', async () => {
    const boss = await staff();
    const a = await sit(15, '부탁');
    const mate = await sit(15, '일행');
    const now = (id: string) => boss.of('a.room').filter((r) => r.id === id).at(-1)!;
    const { room } = await a.call('call', { b: '물 주세요', cid: cid() });
    await a.call('say', { r: room.id, cid: cid(), b: '앞접시도요' });
    // 재연결 시 미처리 요청의 전체 내역 복원
    const fresh = (await staff('홀')).snap.rooms.find((r) => r.id === room.id)!;
    expect(fresh).toMatchObject({ todo: true, asks: ['물 주세요', '앞접시도요'] });

    // 먼저 나가도 일행이 앉아 있으면 그대로 남는다
    await a.call('leave', {});
    await boss.until('a.room', (r) => r.id === room.id && !!r.end);
    expect(now(room.id).todo).toBe(true);
    // 자리를 비우면 내려가고, 되돌리면 다시 올라온다
    boss.forget();
    await boss.call('clear', { no: 15, sid: a.me.sid });
    await boss.until('a.room', (r) => r.id === room.id && !r.todo);
    await boss.call('undo', { sid: a.me.sid });
    await boss.until('a.room', (r) => r.id === room.id && r.todo);

    // 처리했다가 되돌리기
    const { ask } = now(room.id);
    await boss.call('done', { r: room.id });
    await boss.until('a.room', (r) => r.id === room.id && !r.todo && r.ask === null);
    boss.forget();
    await boss.call('done', { r: room.id, undo: ask! });
    expect((await boss.until('a.room', (r) => r.id === room.id && r.todo)).asks).toEqual(['물 주세요', '앞접시도요']);

    // 원문 전체 삭제 시 호출 해제
    const c = await mate.call('call', { b: '계산할게요', cid: cid() });
    const two = await mate.call('say', { r: c.room.id, cid: cid(), b: '카드로요' });
    await mate.call('unsay', { id: c.m.id });
    await boss.until('a.room', (r) => r.id === c.room.id && r.todo && r.asks?.join() === '카드로요');
    await mate.call('unsay', { id: two.id });
    await boss.until('a.room', (r) => r.id === c.room.id && !r.todo && r.ask === null);
    [a, mate, boss].forEach((x) => x.close());
  });

  it('직원 메시지와 답장의 중복 전송 방지', async () => {
    const boss = await staff();
    const a = await sit(2, '재전송');
    const { room } = await a.call('call', { b: '물 주세요', cid: cid() });
    const notice = { b: '10분 뒤 라스트오더예요', cid: cid() };
    const reply = { r: room.id, b: '네, 갈게요', cid: cid() };
    await boss.call('say', notice);
    await http('admin', 'say', notice, boss.token);
    await boss.call('reply', reply);
    await http('admin', 'reply', reply, boss.token);
    await a.until('msg', (e) => e.m.b === reply.b);
    await sleep(150);
    expect([notice, reply].map((p) => a.of('msg').filter((e) => e.m.b === p.b).length)).toEqual([1, 1]);
    [a, boss].forEach((x) => x.close());
  });

  it('당일 입장 코드 검증', async () => {
    const boss = await staff();
    await boss.call('conf', { entry: true });
    const { code: today } = await boss.until('a.conf', (c) => c.conf.entry);
    await sleep(150);
    expect(await code(join(1, '코드없음'))).toBe('entry');
    expect(await code(join(1, '코드있음', { entry: today }))).toBe('ok');
    await boss.call('conf', { entry: false });
    boss.close();
  });

  it('QR 재발급 후 기존 코드 폐기 및 접속 유지', async () => {
    const boss = await staff();
    const a = await sit(1, '앉아있음');
    const old = await codeOf(1);
    await boss.call('rotate', { no: 1 });
    expect(await code(http('anon', 'peek', { code: old, device: device() }))).toBe('nocode');
    expect(await code(a.call('say', lobby('그대로')))).toBe('ok');
    [a, boss].forEach((x) => x.close());
  });

  it('비밀번호 변경 시 다른 기기 로그아웃', async () => {
    const a = await staff('사장');
    const b = await staff('홀');
    await a.call('password', { old: PASSWORD, pw: 'brand-new-pw' });
    expect(await b.closed).toBe(4001);
    expect(await code(http('admin', 'login', { pw: PASSWORD, name: 'x' }))).toBe('auth');
    await http('admin', 'login', { pw: 'brand-new-pw', name: '사장' });
    await sql`delete from tt.kv where k = 'admin'`;
    a.close();
  });
});

describe('신고와 알림', () => {
  it('신고자별 중복 집계 방지', async () => {
    const boss = await staff();
    const [bad, x, y] = [await sit(12, '신고대상'), await sit(13, '신고자1'), await sit(14, '신고자2')];
    for (let i = 0; i < 3; i++) await x.call('report', { who: bad.me.id, why: '기타', text: '' });
    await boss.until('a.report', () => boss.of('a.report').length === 3);
    expect(boss.of('a.member').filter((m) => m.id === bad.me.id).at(-1)?.warn).toBe(1);
    await y.call('report', { who: bad.me.id, why: '기타', text: '' });
    await boss.until('a.member', (m) => m.id === bad.me.id && m.warn === 2);
    [bad, x, y, boss].forEach((c) => c.close());
  });

  it('푸시 서비스 주소 검증 및 로그아웃 시 구독 해제', async () => {
    const boss = await staff('사장폰');
    const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: 'x'.repeat(87), auth: 'y'.repeat(22) } });
    const n = async () => (await sql`select count(*)::int as n from tt.desk_push`)[0]!.n as number;
    for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.test/x', 'https://fcm.googleapis.com:8443/x'])
      expect(await code(boss.call('push', { sub: sub(bad) }))).toBe('bad');
    expect(await n()).toBe(0);
    await boss.call('push', { sub: sub('https://fcm.googleapis.com/fcm/send/abc') });
    expect(await n()).toBe(1);
    // 로그아웃하면 답보다 먼저 연결이 끊길 수 있다
    void boss.call('logout', {}).catch(() => {});
    expect(await boss.closed).toBe(4001);
    expect(await n()).toBe(0);
  });
});

describe('영업일 마감', () => {
  it('마감 시 전원 퇴장, 기록 삭제, 통계 보존 및 입장 제한', async () => {
    const boss = await staff();
    const a = await sit(5, '막차', { g: 'f' });
    await a.call('say', lobby('마지막'));
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300)]);
    const up = await fetch(`http://127.0.0.1:${PORTS[0]}/api/photo`, { method: 'POST', body: jpg, headers: { authorization: `Bearer ${a.token}` } });
    const photo = ((await up.json()) as { a: { photo: string } }).a.photo;
    const see = (port: number) => fetch(`http://127.0.0.1:${port}/api/photo/${photo}`);
    // 후속 요청은 캐시 사용
    for (let i = 0; i < 2; i++) {
      const r = await see(PORTS[1]);
      expect(r.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await r.arrayBuffer()).equals(jpg)).toBe(true);
    }
    const bad = await a.call('say', lobby('가릴 글'));
    await boss.call('hide', { id: bad.id });
    expect((await boss.call('logs', {})).list[0]).toMatchObject({ what: '5테이블(막차) 메시지 가림', note: '가릴 글' });
    const before = (await boss.call('stats', {})).today;
    expect(before.guests).toBeGreaterThan(5);
    await boss.call('closeDay', {});
    expect((await a.until('bye')).why).toBe('day');
    await boss.until('reset');
    for (const t of ['messages', 'members', 'sessions', 'rooms', 'seats', 'photos', 'posts', 'blocks', 'push', 'handovers']) {
      expect([t, (await sql.unsafe(`select count(*)::int as n from tt.${t}`))[0]!.n]).toEqual([t, 0]);
    }
    for (const port of PORTS) expect((await see(port)).status).toBe(404);
    expect(await code(join(5, '늦음'))).toBe('closed');
    // 직원 기록에는 한 일만 남고 손님이 쓴 글은 지워진다
    const { list } = await boss.call('logs', {});
    expect(list.find((r) => r.what === '5테이블(막차) 메시지 가림')).toMatchObject({ note: null });
    const after = (await boss.call('stats', {})).today;
    expect(after.guests).toBe(before.guests);
    expect(after.hours.reduce((x, y) => x + y)).toBe(before.hours.reduce((x, y) => x + y));
    await boss.call('reopen', {});
    await sleep(100);
    expect(await code(join(5, '다시'))).toBe('ok');
    boss.close();
  });

  it('영업일별 날짜와 입장 코드 단일 갱신', async () => {
    const boss = await staff();
    await sql`update tt.jobs set at = at - interval '1 day' where id = 'day'`;
    await Promise.all([cron(), cron(), cron()]);
    const got = await boss.until('a.conf');
    expect(got.day).toBe(boss.snap.day);
    expect(got.code).toBe(boss.snap.code);
    await cron();
    await sleep(150);
    expect(boss.of('a.conf')).toHaveLength(1);
    boss.close();
  });

  it('미마감 영업일 자동 정리', async () => {
    const a = await sit(6, '어제손님');
    await a.call('say', lobby('어제 얘기'));
    await sql`update tt.sessions set day = day - 1`;
    await sql`update tt.messages set at = at - interval '1 day'`;
    await cron();
    expect((await a.until('bye')).why).toBe('day');
    expect((await sql`select count(*)::int as n from tt.messages`)[0]!.n).toBe(0);
    const days = await sql<{ data: DayStats }[]>`select data from tt.days order by day`;
    expect(days.length).toBe(2);
    expect(days[0]!.data.guests).toBeGreaterThan(0);
  });
});

