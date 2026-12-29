/* 개인 메시지 및 직원 호출 알림 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data.json();
  } catch {
    /* 내용이 없으면 기본 문구 */
  }
  e.waitUntil(
    self.registration.showNotification(d.title || '압편 테이블톡', {
      body: d.body || '새 메시지가 왔어요',
      tag: d.tag,
      renotify: !!d.tag,
      icon: '/icon-192.png',
      badge: '/badge.png',
      data: { url: d.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data.url, self.location.origin);
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const staff = (x) => new URL(x, self.location.origin).pathname.startsWith('/admin');
      const c = list.find((x) => staff(x.url) === staff(url));
      if (!c) return self.clients.openWindow(url.pathname + url.search);
      c.postMessage(staff(url) ? { todo: true } : { r: url.searchParams.get('r') });
      return c.focus();
    }),
  );
});
