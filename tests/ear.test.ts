import { afterAll, beforeAll, expect, it } from 'vitest';
import { cid, http, PORTS, sit, sleep, start, stop, type Guest } from './kit.js';

beforeAll(() => start(), 30_000);
afterAll(stop);

const mode = (port: number) => fetch(`http://127.0.0.1:${port}/api/health`).then(async (r) => ((await r.json()) as { mode: string }).mode);
const listening = async (port: number) => {
  while ((await mode(port)) !== 'listen') await sleep(50);
};
/** 서버 간 메시지 전달 지연 시간의 중앙값(5회) */
async function delay(g: Guest) {
  const all: number[] = [];
  for (let i = 0; i < 5; i++) {
    const id = cid();
    const at = Date.now();
    await http('guest', 'say', { r: 'lobby', cid: id, b: '들려요?' }, g.token, PORTS.find((p) => p !== g.port));
    await g.until('msg', (e) => e.m.cid === id);
    all.push(Date.now() - at);
  }
  return all.sort((a, b) => a - b)[2]!;
}

it.concurrent('일시적인 접속자 부재 시 알림 유지', async () => {
  const port = PORTS[0];
  const a = await sit(1, '첫손님', { port });
  await listening(port);
  a.close();
  // 유휴 시간 9초 직전 재접속
  await sleep(6800);
  const b = await sit(2, '스친손님', { port });
  await sleep(1700);
  b.close();
  await sleep(800);
  const c = await sit(3, '바로온손님', { port });
  expect(await delay(c)).toBeLessThan(100);
  expect(await mode(port)).toBe('listen');
  c.close();
}, 30_000);

it.concurrent('유휴 연결 정리 후 첫 재접속 시 알림 복구', async () => {
  const port = PORTS[1];
  const a = await sit(4, '마지막손님', { port });
  await listening(port);
  a.close();
  await sleep(9600);
  expect(await mode(port)).toBe('poll');
  const b = await sit(5, '다음손님', { port });
  await sleep(300);
  expect(await delay(b)).toBeLessThan(100);
  expect(await mode(port)).toBe('listen');
  b.close();
}, 30_000);
