import { ApiError } from './net';
import { save } from './util';

const ua = navigator.userAgent;
export const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

export const canPush = () => import.meta.env.VITE_CLOUD !== '1' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
/** iOS 16.4 이상 Safari의 홈 화면 추가 안내 조건 */
export const needsHome = () => {
  if (import.meta.env.VITE_CLOUD === '1') return false;
  const [, big = 0, small = 0] = (/iPhone OS (\d+)_(\d+)/.exec(ua) ?? []).map(Number);
  return (big > 16 || (big === 16 && small >= 4)) && / Safari\//.test(ua) && !/KAKAOTALK|NAVER|Line\//i.test(ua) && !standalone();
};
/** 손님 및 직원의 기기별 알림 설정 */
export const pushOn = (k: 'push' | 'apush' = 'push') => canPush() && Notification.permission === 'granted' && save.get<boolean>(k) === true;

const bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** 구독 정보 반환. 권한 거부 시 null. */
export async function subscribe(vapid: string): Promise<PushSubscriptionJSON | null> {
  if ((await Notification.requestPermission()) !== 'granted') return null;
  return register(vapid).catch(() => {
    throw new ApiError('push');
  });
}
async function register(vapid: string) {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const opt = { userVisibleOnly: true, applicationServerKey: bytes(vapid) };
  const sub = await reg.pushManager.subscribe(opt).catch(async () => {
    // 기존 구독 해제 후 재등록
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    return reg.pushManager.subscribe(opt);
  });
  return sub.toJSON();
}
