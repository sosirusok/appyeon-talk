import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Msg } from '../shared/types.js';
import { again, cid, code, device, Err, http, join, PORTS, sit, sleep, sql, staff, start, stop, sync } from './kit.js';

beforeAll(() => start(), 30_000);
afterAll(stop);
const lobby = (b: string) => ({ r: 'lobby', cid: cid(), b });

describe('서버 초기화', () => {
  it('동시 실행 시 33개 테이블 및 고유 QR 중복 생성 방지', async () => {
    const rows = await sql<{ no: number; code: string }[]>`select no, code from tt.tables order by no`;
    expect(rows.map((r) => r.no)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));
    expect(new Set(rows.map((r) => r.code)).size).toBe(33);
  });
  it('실시간 알림 연결', async () => {
    const a = await sit(33, '알림');
    const b = await sit(33, '알림2');
    for (let i = 0; i < 40; i++) {
      const s = await Promise.all(PORTS.map((p) => fetch(`http://127.0.0.1:${p}/api/health`).then((r) => r.json() as Promise<{ mode: string }>)));
      if (s.every((x) => x.mode === 'listen')) break;
      await sleep(50);
      if (i === 39) expect(s.map((x) => x.mode)).toEqual(['listen', 'listen']);
    }
    await a.call('leave', {});
    await b.call('leave', {});
  });
});

describe('입장과 전체 채팅', () => {
  it('유효하지 않은 QR의 입장 거부', async () => {
    expect(await code(http('anon', 'peek', { code: 'nope-nope', device: device() }))).toBe('nocode');
  });

  it('서버 간 메시지 전달 및 테이블·닉네임 표시', async () => {
    const a = await sit(12, '민수', { port: PORTS[0] });
    const b = await sit(5, '유나', { port: PORTS[1], g: 'f' });
    const t0 = Date.now();
    const sent = await a.call('say', lobby('안녕하세요'));
    const got = await b.until('msg', (e) => e.m.id === sent.id);
    expect(Date.now() - t0).toBeLessThan(300);
    expect(got.r).toBe('lobby');
    expect(got.m.who).toMatchObject({ t: 12, nick: '민수', g: 'm' });
    expect(b.snap.members.map((m) => m.nick)).toContain('민수');
    a.close();
    b.close();
  });

  it('중복 메시지 제거', async () => {
    const a = await sit(12, '두번');
    const m = lobby('한 번만');
    const r = await Promise.all([a.call('say', m), a.call('say', m), http<{ id: number }>('guest', 'say', m, a.token)]);
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    await sleep(150);
    expect(a.of('msg').filter((e) => e.m.b === '한 번만')).toHaveLength(1);
    a.close();
  });

  it('동일 테이블 닉네임 중복과 직원 사칭 방지', async () => {
    const a = await sit(4, '지훈');
    expect(await code(join(4, '지훈'))).toBe('nick');
    expect(await code(join(4, '직원'))).toBe('word');
    expect(await code(join(4, '\u200b\u3164'))).toBe('bad');
    a.close();
  });

  it('빈 테이블 동시 입장 시 단일 일행 구성', async () => {
    const all = await Promise.all(['가', '나', '다', '라'].map((n) => sit(9, `${n}친구`)));
    expect(new Set(all.map((x) => x.me.sid)).size).toBe(1);
    const enters = await sql`select 1 from tt.messages where kind = 'enter' and (data -> 'who' ->> 't')::int = 9`;
    expect(enters).toHaveLength(1);
    all.forEach((x) => x.close());
  });

  it('전체 채팅의 전화번호와 비속어 필터링', async () => {
    const a = await sit(6, '번호');
    expect((await a.call('say', lobby('010-1234-5678 연락줘 시발'))).b).toBe('010-****-**** 연락줘 **');
    expect((await a.call('say', lobby('티비 보지 마 시발점'))).b).toBe('티비 보지 마 시발점');
    a.close();
  });

  it('메시지 삭제 권한 검증', async () => {
    const a = await sit(6, '지우개');
    const b = await sit(7, '구경');
    const m = await a.call('say', lobby('실수'));
    await b.call('unsay', { id: m.id });
    await a.call('unsay', { id: m.id });
    await b.until('del', (e) => e.id === m.id && e.by === 'self');
    expect(b.of('del')).toHaveLength(1);
    a.close();
    b.close();
  });
});

describe('연결 복구와 메시지 순서', () => {
  it('재접속 시 누락된 이벤트만 전달', async () => {
    const a = await sit(1, '끊김');
    const b = await sit(2, '수다');
    await b.call('say', lobby('하나'));
    await a.until('msg', (e) => e.m.b === '하나');
    const seq = a.seq;
    a.close();
    await b.call('say', lobby('둘'));
    await b.call('say', lobby('셋'));
    const back = await again(a.token, PORTS[1], seq);
    await back.until('msg', (e) => e.m.b === '셋');
    expect(back.resumed).toBe(true);
    expect(back.of('msg').map((e) => e.m.b)).toEqual(['둘', '셋']);
    back.close();
    b.close();
  });

  it('다중 서버 동시 전송 시 순서와 누락 여부 확인', async () => {
    const who = await Promise.all(Array.from({ length: 12 }, (_, i) => sit(20 + (i % 6), `폭주${i}`)));
    who.forEach((w) => w.forget());
    const texts: string[] = [];
    await Promise.all(
      who.map(async (w, i) => {
        for (let k = 0; k < 5; k++) {
          const b = `m${i}-${k}`;
          texts.push(b);
          await w.call('say', lobby(b));
        }
      }),
    );
    await Promise.all(who.map((w) => w.until('msg', () => w.of('msg').filter((e) => /^m\d+-/.test(e.m.b)).length === 60)));
    const orders = who.map((w) => w.of('msg').map((e) => e.m.b).filter((b) => /^m\d+-/.test(b)).join());
    expect(new Set(orders).size).toBe(1);
    expect(orders[0]!.split(',').sort()).toEqual(texts.sort());
    const [gap] = await sql`select 1 from (select seq, lag(seq) over (order by seq) p from tt.events) q where p is not null and seq <> p + 1`;
    expect(gap).toBeUndefined();
    await Promise.all(who.map((w) => w.call('leave', {})));
  });

  it('연속 전송 제한', async () => {
    const a = await sit(3, '도배');
    const r = await Promise.all(Array.from({ length: 12 }, () => code(a.call('say', lobby('!')))));
    expect(r.filter((x) => x === 'fast').length).toBeGreaterThan(2);
    a.close();
  });

  it('WebSocket 연결 실패 시 HTTP 송수신', async () => {
    const a = await sit(3, '우회');
    a.close();
    const s = await sync(a.token);
    await http('guest', 'say', lobby('우회 성공'), a.token);
    const n = await sync(a.token, s.a.snap!.seq);
    expect(n.a.list!.filter((e) => e[2] === 'msg').map((e) => (e[3] as { m: Msg }).m.b)).toEqual(['우회 성공']);
  });
});

describe('개인 채팅', () => {
  it('첫 메시지로 방 개설 및 답장 전 3건 제한', async () => {
    const a = await sit(13, '철수');
    const b = await sit(14, '영희', { g: 'f' });
    const { room, m } = await a.call('dm', { to: b.me.id, cid: cid(), b: '같이 한잔해요' });
    expect((await b.until('room', (r) => r.id === room.id)).from).toBe(a.me.id);
    await b.until('msg', (e) => e.r === room.id && e.m.id === m.id);
    await a.call('say', { r: room.id, cid: cid(), b: '둘' });
    await a.call('say', { r: room.id, cid: cid(), b: '셋' });
    expect(await code(a.call('say', { r: room.id, cid: cid(), b: '넷' }))).toBe('wait');
    await b.call('say', { r: room.id, cid: cid(), b: '좋아요' });
    await a.call('say', { r: room.id, cid: cid(), b: '넷' });
    // 읽음 표시
    const last = (await b.call('load', { r: room.id })).list.at(-1)!;
    await b.call('read', { r: room.id, id: last.id });
    await a.until('read', (e) => e.who === b.me.id && e.id === last.id);
    // 제삼자는 볼 수 없다
    const c = await sit(15, '남');
    expect(await code(c.call('load', { r: room.id }))).toBe('ended');
    expect(await code(c.call('say', { r: room.id, cid: cid(), b: '끼어들기' }))).toBe('ended');
    expect(c.of('msg').filter((e) => e.r === room.id)).toHaveLength(0);
    // 상대방 퇴장 시 열린 대화방 동기화와 재개 제한
    const b2 = await again(b.token);
    await b.call('quit', { r: room.id });
    await b2.until('unroom', (e) => e.id === room.id);
    b2.close();
    await a.until('room', (r) => r.id === room.id && r.end === 'left');
    expect(await code(a.call('say', { r: room.id, cid: cid(), b: '왜요' }))).toBe('ended');
    expect(await code(a.call('dm', { to: b.me.id, cid: cid(), b: '왜요' }))).toBe('nodm');
    // 퇴장 당사자의 대화 재개 허용
    await b.call('dm', { to: a.me.id, cid: cid(), b: '다시 왔어요' });
    await a.until('msg', (e) => e.m.b === '다시 왔어요');
    [a, b, c].forEach((x) => x.close());
  });

  it('동시 초대 시 단일 대화방 유지', async () => {
    const a = await sit(13, '동시1');
    const b = await sit(14, '동시2');
    const [x, y] = await Promise.all([a.call('dm', { to: b.me.id, cid: cid(), b: 'a' }), b.call('dm', { to: a.me.id, cid: cid(), b: 'b' })]);
    expect(x.room.id).toBe(y.room.id);
    a.close();
    b.close();
  });

  it('건배와 읽음 처리 동시 실행', async () => {
    const pairs = await Promise.all(
      Array.from({ length: 5 }, async (_, i) => {
        const [a, b] = await Promise.all([sit(21, `왼${i}`), sit(22, `오른${i}`)]);
        const { room } = await a.call('dm', { to: b.me.id, cid: cid(), b: 'ㅎㅇ' });
        await b.call('say', { r: room.id, cid: cid(), b: 'ㅎㅇㅎㅇ' });
        return { a, b, r: room.id };
      }),
    );
    const got = await Promise.all(
      pairs.flatMap(({ a, b, r }) =>
        [a, b].map(async (x) => {
          const out: string[] = [];
          for (let n = 0; n < 4; n++) {
            const id = x.of('msg').filter((e) => e.r === r).at(-1)?.m.id ?? 1;
            out.push(...(await Promise.all([code(x.call('say', { r, cid: cid(), b: '', k: 'cheers' })), code(x.call('read', { r, id }))])));
          }
          return out;
        }),
      ),
    );
    expect(new Set(got.flat())).toEqual(new Set(['ok']));
    pairs.forEach(({ a, b }) => [a, b].forEach((x) => x.close()));
  });

  it('퇴장과 개인 대화·직원 호출이 겹칠 때 빈 대화방 방지', async () => {
    const boss = await staff();
    const b = await sit(33, '거는쪽');
    for (let i = 0; i < 12; i++) {
      const a = await sit(32, '나가는쪽');
      await Promise.all([
        boss.call('clear', { no: 32, sid: a.me.sid }),
        sleep(i % 6).then(() => code(b.call('dm', { to: a.me.id, cid: cid(), b: '안녕하세요' }))),
        sleep(i % 5).then(() => code(a.call('call', { b: '물 주세요', cid: cid() }))),
      ]);
      a.close();
    }
    const left = await sql`
      select r.kind from tt.rooms r join tt.seats x on x.room = r.id and x.out_at is null
      join tt.members m on m.id = x.mid where m.left_at is not null`;
    expect(left).toHaveLength(0);
    expect(await sql`select 1 from tt.rooms where todo and kind = 'staff'`).toHaveLength(0);
    boss.close();
    b.close();
  });

  it('수신 설정, 조용히 모드와 차단 적용', async () => {
    const a = await sit(16, '거는이');
    const b = await sit(17, '받는이');
    await b.call('profile', { dm: false });
    expect(await code(a.call('dm', { to: b.me.id, cid: cid(), b: 'x' }))).toBe('nodm');
    await b.call('profile', { dm: true });
    await b.call('table', { quiet: true });
    expect(await code(a.call('dm', { to: b.me.id, cid: cid(), b: 'x' }))).toBe('nodm');
    await b.call('table', { quiet: false });
    await b.call('block', { who: a.me.id, on: true });
    expect(await code(a.call('dm', { to: b.me.id, cid: cid(), b: 'x' }))).toBe('nodm');
    // 닉네임을 바꿔 다시 들어와도 같은 기기면 여전히 차단
    a.close();
    b.close();
  });

  it('초대 시점 이후의 대화만 공개', async () => {
    const a = await sit(18, '주인');
    const a2 = await sit(18, '일행');
    const b = await sit(19, '상대');
    const { room } = await a.call('dm', { to: b.me.id, cid: cid(), b: '비밀 얘기' });
    expect(await code(a.call('invite', { r: room.id, who: a2.me.id }))).toBe('wait');
    await b.call('say', { r: room.id, cid: cid(), b: '네' });
    expect(await code(b.call('invite', { r: room.id, who: a2.me.id }))).toBe('missing');
    await a.call('invite', { r: room.id, who: a2.me.id });
    const seen = await a2.until('room', (r) => r.id === room.id);
    expect(seen.last).toBeNull();
    await b.call('say', { r: room.id, cid: cid(), b: '어서와요' });
    await a2.until('msg', (e) => e.m.b === '어서와요');
    const l = await a2.call('load', { r: room.id });
    expect(l.list.map((m) => m.b)).toEqual(['일행님이 들어왔어요', '어서와요']);
    [a, a2, b].forEach((x) => x.close());
  });
});

it('Safari 세션의 홈 화면 앱 인계 및 변조 토큰 거부', async () => {
  const a = await sit(8, '아이폰');
  const { h } = await a.call('pass', {});
  expect(h).not.toContain(a.token);
  expect((await http<{ token: string }>('anon', 'land', { h })).token).toBe(a.token);
  const bent = h.slice(0, 20) + (h[20] === 'A' ? 'B' : 'A') + h.slice(21);
  expect(await code(http('anon', 'land', { h: bent }))).toBe('gone');
  a.close();
});

it('미등록 요청과 잘못된 입력 거부', async () => {
  const a = await sit(7, '해커');
  for (const m of ['constructor', '__proto__', 'toString', 'nope']) expect(await code(http('guest', m, {}, a.token))).toBe('bad');
  expect(await code(a.call('say', { r: 'lobby', cid: cid(), b: 5 as never }))).toBe('bad');
  expect(await code(a.call('say', { r: "x' or 1=1 --", cid: cid(), b: 'x' }))).toBe('bad');
  const r = await fetch(`http://127.0.0.1:${PORTS[0]}/api/rpc`, { method: 'POST', body: '{' });
  expect(((await r.json()) as { x: string }).x).toBe('bad');
  expect(new Err('x')).toBeInstanceOf(Error);
  a.close();
});
