// lib/browser-notification.ts
// Browser Notification API wrapper for background alerts.

import { loadChatAppSettings, loadChatSessions } from "./chat-storage";
import { loadCharacters } from "./character-storage";

const defaultIcon = "/icon-192.png";

// Older callers may supply only the title. Never guess between identical names.
function avatarForTitle(title: string): string | undefined {
    const name = title.trim();
    if (!name) return;
    const sessions = loadChatSessions();
    if (sessions.some(s => s.isGroup && s.groupName?.trim() === name)) return;
    const ids = new Set(sessions.filter(s => !s.isGroup && s.alias?.trim() === name).map(s => s.contactId));
    const matches = loadCharacters().filter(c => c.name.trim() === name || ids.has(c.id));
    return matches.length === 1 ? matches[0].avatar || undefined : undefined;
}

// Convert large local photos and animated avatars to a small square PNG. Reuse
// the same decode for consecutive bubbles, without persisting a second photo.
let lastAvatar: { source: string; icon: Promise<string> } | undefined;
function notificationIcon(source: string): Promise<string> {
    if (!source.startsWith("data:image/")) return Promise.resolve(source);
    if (lastAvatar?.source === source) return lastAvatar.icon;
    const icon = new Promise<string>(resolve => {
        const image = new Image();
        const timer = window.setTimeout(() => resolve(defaultIcon), 700);
        image.onerror = () => { clearTimeout(timer); resolve(defaultIcon); };
        image.onload = () => {
            clearTimeout(timer);
            try {
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 128;
                const context = canvas.getContext("2d");
                if (!context) return resolve(source);
                const w = image.naturalWidth, h = image.naturalHeight, side = Math.min(w, h);
                context.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 128, 128);
                resolve(canvas.toDataURL("image/png"));
            } catch { resolve(defaultIcon); }
        };
        image.src = source;
    });
    lastAvatar = { source, icon };
    void icon.then(result => {
        if (result === defaultIcon && lastAvatar?.icon === icon) lastAvatar = undefined;
    });
    return icon;
}

let _notifCounter = 0;

/** Check if notifications are enabled in app settings. */
export function isNotificationEnabled(): boolean {
    if (typeof window === "undefined") return false;
    if (!("Notification" in window)) return false;
    const settings = loadChatAppSettings();
    return settings.browserNotificationsEnabled === true && Notification.permission === "granted";
}

/** Request notification permission from the browser. Returns true if granted. */
export async function requestNotificationPermission(): Promise<boolean> {
    if (typeof window === "undefined" || !("Notification" in window)) return false;
    if (Notification.permission === "granted") return true;
    if (Notification.permission === "denied") return false;

    const result = await new Promise<NotificationPermission>((resolve) => {
        let settled = false;
        const finish = (permission: NotificationPermission) => {
            if (settled) return;
            settled = true;
            resolve(permission);
        };

        try {
            const request = Notification.requestPermission(finish);
            if (request && typeof request.then === "function") {
                request.then(finish).catch(() => finish(Notification.permission));
            }
        } catch {
            finish(Notification.permission);
        }

        window.setTimeout(() => finish(Notification.permission), 3000);
    });

    return result === "granted";
}

function constructNotification(title: string, payload: NotificationOptions): void {
    try {
        const notification = new Notification(title, payload);
        notification.onclick = () => {
            window.focus();
            notification.close();
        };
    } catch {
        // Android Chrome/Edge: "Illegal constructor" — handled by the SW path below.
    }
}

/**
 * Send a browser notification if enabled and page is hidden.
 * Does nothing if page is visible, permission denied, or setting is off.
 *
 * Android Chrome/Edge does NOT support the `new Notification()` constructor in
 * pages (throws Illegal constructor) — notifications there must go through the
 * service worker's showNotification(). We prefer the SW path everywhere and fall
 * back to the constructor (desktop / dev where the SW isn't registered).
 */
export function sendBrowserNotification(
    title: string,
    options?: { body?: string; icon?: string; sessionId?: string },
): void {
    if (!isNotificationEnabled()) return;
    if (!document.hidden) return;

    const payload: NotificationOptions = {
        body: options?.body,
        icon: defaultIcon,
        tag: `ai-phone-${Date.now()}-${_notifCounter++}`,
    };
    const icon = Promise.resolve().then(() => {
        const explicit = options?.icon;
        let source = explicit && explicit !== defaultIcon ? explicit : undefined;
        if (!source && options?.sessionId) {
            const session = loadChatSessions().find(s => s.id === options.sessionId);
            if (session && !session.isGroup) {
                source = loadCharacters().find(c => c.id === session.contactId)?.avatar || undefined;
            }
        } else if (!source) {
            source = avatarForTitle(title);
        }
        return source ? notificationIcon(source) : defaultIcon;
    }).catch(() => defaultIcon);
    const ready = "serviceWorker" in navigator
        ? Promise.race([
            navigator.serviceWorker.ready,
            new Promise<null>(resolve => window.setTimeout(() => resolve(null), 800)),
        ]).catch(() => null)
        : Promise.resolve(null);
    void Promise.all([icon, ready]).then(async ([image, registration]) => {
        payload.icon = image;
        if (registration && typeof registration.showNotification === "function") {
            try {
                await registration.showNotification(title, payload);
                return;
            } catch {
                if (image !== defaultIcon) {
                    payload.icon = defaultIcon;
                    try {
                        await registration.showNotification(title, payload);
                        return;
                    } catch { /* desktop constructor below */ }
                }
            }
        }
        constructNotification(title, payload);
    });
}
