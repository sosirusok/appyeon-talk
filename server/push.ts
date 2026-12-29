import * as webpush from 'web-push';
import { db, keys } from './db.js';

let origin = 'https://vercel.com';
/** 실제 접속 주소 기준 푸시 발신지 */
export const setOrigin = (host: string | undefined) => {
  if (host && /^[a-z0-9.-]+$/i.test(host) && host.includes('.')) origin = `https://${host}`;
};

export interface Note {
  title: string;
  body: string;
  /** 알림 클릭 시 이동 주소 */
  url: string;
  /** 동일 태그의 알림 교체 */
  tag: string;
}

interface Row {
  endpoint: string;
  sub: webpush.PushSubscription;
}

/** 화면이 비활성인 손님에게만 푸시 전송 */
export async function notify(ids: string[], note: Note) {
  if (!ids.length) return;
  await deliver(
    await db()<Row[]>`
      select p.endpoint, p.sub from tt.push p join tt.members m on m.id = p.mid
      where p.mid = any(${ids}::uuid[]) and m.left_at is null and not (m.vis and m.live)`,
    note,
  );
}

/** 알림을 구독한 모든 직원 기기에 전송 */
export async function notifyDesk(note: Omit<Note, 'url'>) {
  await deliver(await db()<Row[]>`select endpoint, sub from tt.desk_push`, { ...note, url: '/admin?todo' });
}

async function deliver(rows: Row[], note: Note) {
  if (!rows.length) return;
  const { vapid } = await keys();
  const load = JSON.stringify(note);
  await Promise.all(
    rows.map((r) =>
      webpush
        .sendNotification(r.sub, load, {
          vapidDetails: { subject: origin, ...vapid },
          TTL: 900,
          urgency: 'high',
          timeout: 6000,
        })
        .catch(async (e: { statusCode?: number }) => {
          if (e.statusCode !== 404 && e.statusCode !== 410 && e.statusCode !== 403) return;
          await db()`delete from tt.push where endpoint = ${r.endpoint}`;
          await db()`delete from tt.desk_push where endpoint = ${r.endpoint}`;
        }),
    ),
  );
}

// 클라이언트가 제출한 구독 URL은 허용된 푸시 서비스로 제한
const HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)samsungcloudsolution\.(com|net)$/];
export function validSub(x: unknown): webpush.PushSubscription | null {
  const s = x as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== 'string' || s.endpoint.length > 1000) return null;
  if (typeof s.keys?.p256dh !== 'string' || typeof s.keys.auth !== 'string' || s.keys.p256dh.length > 200 || s.keys.auth.length > 60) return null;
  let u: URL;
  try {
    u = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || !HOSTS.some((h) => h.test(u.hostname))) return null;
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}
