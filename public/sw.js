self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = {};
      if (event.data) {
        try {
          data = event.data.json();
        } catch {
          data = { body: event.data.text() };
        }
      }

      const title =
        typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Dark Monastalks';
      const body =
        typeof data.body === 'string' && data.body.trim()
          ? data.body.trim()
          : 'New activity on Dark Monastalks.';
      const postId = typeof data.postId === 'string' ? data.postId : '';
      const targetUrl =
        typeof data.url === 'string' && data.url.startsWith('/')
          ? data.url
          : postId
            ? `/post/${postId}`
            : '/';
      const tag =
        typeof data.tag === 'string' && data.tag
          ? data.tag
          : postId
            ? `new_post_${postId}`
            : `dm_push_${Date.now()}`;

      // Deduplicate against any notification already displayed with the same tag
      try {
        const existing = await self.registration.getNotifications({ tag });
        if (existing && existing.length > 0) {
          return;
        }
      } catch {
        // continue
      }

      await self.registration.showNotification(title, {
        body,
        icon: '/assets/aistudio/image_57aafede.png',
        badge: '/assets/aistudio/favicon.png',
        tag,
        renotify: false,
        vibrate: [150, 80, 150],
        data: {
          url: targetUrl,
          postId,
        },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification && event.notification.data ? event.notification.data : {};
  const postId = typeof data.postId === 'string' ? data.postId : '';
  const targetUrl =
    typeof data.url === 'string' && data.url.startsWith('/')
      ? data.url
      : postId
        ? `/post/${postId}`
        : '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      const fullTargetUrl = new URL(targetUrl, self.location.origin).href;
      for (const client of clientList) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) {
            return client.navigate(fullTargetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(fullTargetUrl);
      }
      return undefined;
    })
  );
});
