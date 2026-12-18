import { sendSubscription } from "./api";

export const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function key(b64: string): Uint8Array {
  const s = (b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function subscribe(token: string, vapid: string) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key(vapid) as unknown as BufferSource,
    });
  }
  await sendSubscription(token, sub.toJSON());
}

export async function enablePush(token: string, vapid: string): Promise<NotificationPermission> {
  const perm = await Notification.requestPermission();
  if (perm === "granted") await subscribe(token, vapid);
  return perm;
}

/** Тихо переотправляет подписку, если разрешение уже выдано (смена токена/браузера). */
export async function syncPush(token: string, vapid: string) {
  if (pushSupported() && vapid && Notification.permission === "granted") {
    await subscribe(token, vapid).catch(() => undefined);
  }
}
