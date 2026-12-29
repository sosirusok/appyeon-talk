import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seal, unseal } from '../server/db.js';
import { code, cron, device, http, join, PASSWORD, PORTS, sit, sql, staff, start, stop } from './kit.js';

const SECRET = 'cron-secret-for-test';
const origin = 'https://table.example.com';
const base = `http://127.0.0.1:${PORTS[0]}`;
beforeAll(() => start({ CRON_SECRET: SECRET, TRUST_LOCAL_CADDY: '1', SITE_URL: origin }), 30_000);
afterAll(stop);

it('프록시 접속 주소별 로그인 집계와 다중 주소 무시', async () => {
  const body = JSON.stringify({ k: 'admin', m: 'login', p: { name: '점검', pw: PASSWORD } });
  for (const ip of ['192.0.2.5', '2001:db8::42', '192.0.2.6, 192.0.2.7']) {
    const r = await fetch(base + '/api/rpc', {
      method: 'POST', body, headers: { origin, 'x-real-ip': ip, 'x-forwarded-for': '192.0.2.8' },
    });
    expect((await r.json()).a.token).toBeTruthy();
  }
  const rows = await sql`select k from tt.limits where k like 'login:%'`;
  expect(rows.map((row) => row.k).sort()).toEqual(['login:127.0.0.1', 'login:192.0.2.5', 'login:2001:db8::42']);
  await sql`delete from tt.limits`;
});

it('운영 서버의 HTTPS 정책 및 외부 출처 요청 제한', async () => {
  const r = await fetch(base + '/api/health', { headers: { origin } });
  const csp = r.headers.get('content-security-policy');
  expect(csp).toContain('wss:');
  expect(csp).not.toContain(' ws:');
  expect(r.headers.get('x-frame-options')).toBe('DENY');
  expect((await fetch(base + '/api/health', { headers: { origin: 'https://other.example.com' } })).status).toBe(403);
});

it('인증 실패 10회 제한 및 등록 기기 처리', async () => {
  const mine = await http<{ desk: string }>('admin', 'login', { pw: PASSWORD, name: '카운터' });
  // 동시 로그인 실패 허용 한도 10회
  const r = await Promise.all(Array.from({ length: 25 }, (_, i) => code(http('admin', 'login', { pw: `x${i}`, name: '누구' }))));
  expect(r.filter((x) => x === 'auth')).toHaveLength(10);
  expect(r.filter((x) => x === 'fast')).toHaveLength(15);
  expect(await code(http('admin', 'login', { pw: PASSWORD, name: '누구' }))).toBe('fast');
  expect(await code(http('admin', 'login', { pw: PASSWORD, name: '카운터', desk: mine.desk }))).toBe('ok');
  // 등록 정보 불일치
  expect(await code(http('admin', 'login', { pw: PASSWORD, name: '누구', desk: `${mine.desk.slice(0, -1)}!` }))).toBe('fast');
  // 등록 기기의 실패 횟수 제한
  const own = await Promise.all(Array.from({ length: 12 }, () => code(http('admin', 'login', { pw: 'x', name: '카운터', desk: mine.desk }))));
  expect(own.filter((x) => x === 'fast')).toHaveLength(2);
  await sql`delete from tt.limits`;
});

it('입장 코드 오류에 대한 기기별·주소별 제한', async () => {
  const boss = await staff();
  await boss.call('conf', { entry: true });
  const { code: today } = await boss.until('a.conf', (c) => c.conf.entry);
  await new Promise((r) => setTimeout(r, 200));
  const wrong = today === '0000' ? '1111' : '0000';
  const count = async (list: Promise<string>[]) => {
    const r = await Promise.all(list);
    return Object.fromEntries([...new Set(r)].sort().map((k) => [k, r.filter((x) => x === k).length]));
  };
  const d = device();
  expect(await count(Array.from({ length: 10 }, () => code(join(1, '손가락', { entry: wrong, device: d }))))).toEqual({ entry: 8, fast: 2 });
  // 정상 입장은 실패 횟수에서 제외
  expect(await count(Array.from({ length: 33 }, (_, i) => code(join(i + 1, `손님${i}`, { entry: today }))))).toEqual({ ok: 33 });
  expect(await count(Array.from({ length: 160 }, (_, i) => code(join((i % 33) + 1, `찍기${i}`, { entry: wrong, device: device() }))))).toEqual({ entry: 142, fast: 18 });
  await sql`delete from tt.limits`;
  await boss.call('conf', { entry: false });
  boss.close();
});

it('예약 작업 인증과 상태 응답의 공개 범위', async () => {
  const a = await sit(3, '손님');
  expect(await cron()).toEqual({ ok: false });
  const r = await fetch(`http://127.0.0.1:${PORTS[0]}/api/cron/day`, { headers: { authorization: `Bearer ${SECRET}` } });
  expect(r.status).toBe(200);
  const h = (await (await fetch(`http://127.0.0.1:${PORTS[0]}/api/health`)).json()) as object;
  expect(Object.keys(h).filter((k) => /guest|member|sock|table|user|people/i.test(k))).toEqual([]);
  a.close();
});

it('만료되거나 키가 다른 토큰 거부', () => {
  expect(unseal('s', seal('s', '안녕', 60))).toBe('안녕');
  expect(unseal('s', seal('s', '안녕', -1))).toBeNull();
  expect(unseal('t', seal('s', '안녕', 60))).toBeNull();
  for (const x of ['', 'x', '!!', 'A'.repeat(400)]) expect(unseal('s', x)).toBeNull();
});

it('인라인 스크립트와 배포 CSP 해시 일치', () => {
  const page = readFileSync('index.html', 'utf8');
  const inline = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`);
  expect(inline).toHaveLength(1);
  expect(readFileSync('vercel.json', 'utf8')).toContain(`script-src 'self' ${inline[0]};`);
});
