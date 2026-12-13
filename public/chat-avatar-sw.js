// Shared by both classic push workers. Only look up the avatar on this device.
(() => {
  function readLocal(dbName, storeName, key) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName);
      // Never initialize or migrate a database from a push event.
      request.onupgradeneeded = () => request.transaction.abort();
      request.onerror = request.onblocked = () => reject(new Error('Storage unavailable'));
      request.onsuccess = () => {
        const db = request.result;
        try {
          const store = db.transaction(storeName, 'readonly').objectStore(storeName);
          const read = key ? store.get(key) : store.getAll();
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
        } catch (error) {
          reject(error);
        } finally {
          db.close();
        }
      };
    });
  }

  async function findAvatar(title, sessionId) {
    const [entry, sessions] = await Promise.all([
      readLocal('AiPhoneKvDB', 'entries', 'ai_phone_characters_v1'),
      sessionId ? readLocal('AiPhoneChatDB', 'sessions', sessionId) : readLocal('AiPhoneChatDB', 'sessions'),
    ]);
    const characters = JSON.parse(entry?.value || '[]');
    if (sessionId) {
      if (!sessions || sessions.isGroup) return null;
      return characters.find(c => c.id === sessions.contactId)?.avatar;
    }
    // Older push-generate deployments send a title without a session id.
    const name = title.trim();
    if (!Array.isArray(sessions) || !name || sessions.some(s => s.isGroup && s.groupName?.trim() === name)) return null;
    const ids = new Set(sessions.filter(s => !s.isGroup && s.alias?.trim() === name).map(s => s.contactId));
    const matches = characters.filter(c => c.name?.trim() === name || ids.has(c.id));
    return matches.length === 1 ? matches[0].avatar : null;
  }

  async function smallIcon(source) {
    if (!source || typeof source !== 'string') return null;
    if (/^https:\/\//i.test(source)) return source;
    if (!/^data:image\//i.test(source)) return null;
    if (!self.OffscreenCanvas || !self.createImageBitmap || !self.FileReader) return source;
    const blob = await (await fetch(source)).blob();
    const image = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(128, 128);
    try {
      const { width, height } = image;
      const edge = Math.min(width, height);
      canvas.getContext('2d').drawImage(image, (width - edge) / 2, (height - edge) / 2, edge, edge, 0, 0, 128, 128);
    } finally {
      image.close();
    }
    const png = await canvas.convertToBlob({ type: 'image/png' });
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(png);
    });
  }

  // Reuse one thumbnail during a burst of bubbles. No persistent avatar cache.
  let recent;
  self.showChatNotification = async (title, options) => {
    if (options.data?.type === 'chat_outbox') {
      const icon = await chatNotificationIcon(title, options.data.sessionId).catch(() => null);
      if (icon) {
        try {
          await self.registration.showNotification(title, { ...options, icon });
          return;
        } catch { /* Retry with original icon only on a rejected notification. */ }
      }
    }
    await self.registration.showNotification(title, options);
  };

  const chatNotificationIcon = async (title, sessionId) => {
    const key = JSON.stringify([sessionId || '', title]);
    if (!recent || recent.key !== key || Date.now() >= recent.until) {
      const icon = findAvatar(title, sessionId).then(smallIcon).catch(() => null);
      recent = { key, icon, until: Date.now() + 5000 };
    }
    let timer;
    try {
      return await Promise.race([recent.icon, new Promise(resolve => {
        timer = setTimeout(() => resolve(null), 650);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
})();
