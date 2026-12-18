/** Единый интерфейс источника позиции автобуса. Сейчас реализован push-источник (WebSocket → gpsFeed). */
export interface BusFix { lat: number; lng: number; ts: number } // ts — performance.now() получения

export interface BusPositionSource {
  latest(): BusFix | null;
  subscribe(cb: (f: BusFix) => void): () => void;
}

/** Точка старше этого срока считается устаревшей — карта переходит на расчёт по таймеру перегона. */
export const GPS_FRESH_MS = 15000;

class GpsFeed implements BusPositionSource {
  private last: BusFix | null = null;
  private subs = new Set<(f: BusFix) => void>();

  push(lat: number, lng: number) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    this.last = { lat, lng, ts: performance.now() };
    this.subs.forEach((cb) => cb(this.last!));
  }
  latest() { return this.last; }
  subscribe(cb: (f: BusFix) => void) {
    this.subs.add(cb);
    return () => { this.subs.delete(cb); };
  }
}

export const gpsFeed = new GpsFeed();

/** Сообщение сокета вида "gps:43.36281,76.87250". true — сообщение обработано. */
export function handleGpsMessage(data: unknown): boolean {
  if (typeof data !== "string" || !data.startsWith("gps:")) return false;
  const [lat, lng] = data.slice(4).split(",").map(Number);
  gpsFeed.push(lat, lng);
  return true;
}
