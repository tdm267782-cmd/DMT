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

      const sentAt = Number(data.sentAt || 0);
      if (sentAt > 0 && Date.now() - sentAt > 2 * 60 * 60 * 1000) {
        return;
      }

      const title =
        typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Dark Monastalks';
      const body =
        typeof data.body === 'string' && data.body.trim()
          ? data.body.trim()
          : 'New activity on Dark Monastalks.';
      const postId = typeof data.postId === 'string' ? data.postId : '';
      const notifId = typeof data.id === 'string' && data.id ? data.id : '';
      const notifType =
        data.type === 'comment' || data.type === 'like' || data.type === 'new_post'
          ? data.type
          : 'new_post';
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

      // Inform open window tabs so they sync in-app history without firing a duplicate OS popup
      try {
        const windowClients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        for (const client of windowClients) {
          client.postMessage({
            type: 'DM_PUSH_RECEIVED',
            tag,
            notification: postId
              ? {
                  id: notifId || tag,
                  type: notifType,
                  title,
                  body,
                  postId,
                }
              : null,
          });
        }
      } catch {
        // ignore client broadcast errors
      }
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
