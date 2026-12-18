import type { LatLngTuple } from "leaflet";
import type { Leg, Phase, TrackState } from "./api";
import { ROUTE_COORDS, SCHOOL_FINISH, STOP_COORDS } from "./routeConfig";

export type MapStatus = "done" | "arrived" | "transit" | "pending" | "skipped";

export interface MapStop {
  id: number;
  order: string;               // "01", "02"…
  title: string;               // чужие семьи обезличены
  lat: number;
  lng: number;
  status: MapStatus;
  isUserStop: boolean;
  minutesFromPrev: number;
  kind: "student" | "final";
  d: number;                   // расстояние вдоль маршрута, м
}

/* ---------- геометрия маршрута (локальная плоскость в метрах) ---------- */
const LAT0 = ROUTE_COORDS[0][0], LNG0 = ROUTE_COORDS[0][1];
const KY = 110540, KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const xy = (p: LatLngTuple): [number, number] => [(p[1] - LNG0) * KX, (p[0] - LAT0) * KY];
const P = ROUTE_COORDS.map(xy);
const CUM: number[] = [0];
for (let i = 1; i < P.length; i++) CUM.push(CUM[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
export const ROUTE_LEN = CUM[CUM.length - 1];

export function pointAt(d: number) {
  d = Math.max(0, Math.min(ROUTE_LEN, d));
  let i = 1;
  while (i < CUM.length - 1 && CUM[i] < d) i++;
  const t = (d - CUM[i - 1]) / (CUM[i] - CUM[i - 1] || 1);
  const a = ROUTE_COORDS[i - 1], b = ROUTE_COORDS[i];
  const bearing = ((Math.atan2(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) * 180) / Math.PI + 360) % 360;
  return { lat: a[0] + (b[0] - a[0]) * t, lng: a[1] + (b[1] - a[1]) * t, bearing };
}

/** Расстояние вдоль маршрута до ближайшей к точке p точки линии. */
export function project(p: LatLngTuple): number {
  const q = xy(p);
  let best = Infinity, bd = 0;
  for (let i = 1; i < P.length; i++) {
    const [ax, ay] = P[i - 1], vx = P[i][0] - ax, vy = P[i][1] - ay;
    const len2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((q[0] - ax) * vx + (q[1] - ay) * vy) / len2));
    const dist = Math.hypot(q[0] - (ax + vx * t), q[1] - (ay + vy * t));
    if (dist < best) { best = dist; bd = CUM[i - 1] + t * Math.sqrt(len2); }
  }
  return bd;
}

/** Участок маршрута от d0 до d1 (для рисования пройденной/предстоящей частей). */
export function slice(d0: number, d1: number): LatLngTuple[] {
  if (d1 <= d0) return [];
  const a = pointAt(d0), b = pointAt(d1);
  const out: LatLngTuple[] = [[a.lat, a.lng]];
  for (let i = 0; i < CUM.length; i++) if (CUM[i] > d0 && CUM[i] < d1) out.push(ROUTE_COORDS[i]);
  out.push([b.lat, b.lng]);
  return out;
}

export function bearingBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dx = (b.lng - a.lng) * KX, dy = (b.lat - a.lat) * KY;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}
export const metersBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((b.lng - a.lng) * KX, (b.lat - a.lat) * KY);

/* ---------- остановки ---------- */
function geoStops(n: number): LatLngTuple[] {
  if (STOP_COORDS.length === n) return STOP_COORDS;
  return Array.from({ length: n }, (_, i) => {
    if (i === n - 1) return SCHOOL_FINISH;
    const p = pointAt((ROUTE_LEN * (i + 1)) / n);
    return [p.lat, p.lng] as LatLngTuple;
  });
}

const STATUS: Record<string, MapStatus> = {
  pending: "pending", en_route: "transit", arrived: "arrived", done: "done", missed: "skipped", skipped: "skipped",
};

export function buildMapStops(state: TrackState): MapStop[] {
  const n = state.stops.length, geo = geoStops(n), mins = Math.round((state.leg?.seconds ?? 240) / 60);
  let prev = 0;
  return state.stops.map((s, i) => {
    const d = Math.max(prev, project(geo[i]));
    prev = d;
    return {
      id: s.position, order: String(i + 1).padStart(2, "0"), kind: s.kind,
      title: s.kind === "final" ? (state.direction === "morning" ? "Школа" : "Финиш") : s.mine ? "Ваш дом" : `Остановка ${i + 1}`,
      lat: geo[i][0], lng: geo[i][1], status: STATUS[s.status] ?? "pending",
      isUserStop: s.mine, minutesFromPrev: mins, d,
    };
  });
}

/* ---------- позиция автобуса по State Machine (если свежего GPS нет) ---------- */
export interface BusCtx { stops: MapStop[]; leg: Leg | null; received: number; phase: Phase }

export function busFallback(c: BusCtx, now: number) {
  const st = c.stops, last = st[st.length - 1];
  const done = (d: number, label: string) => ({ ...pointAt(d), d, label });
  if (!last) return done(0, "");
  if (c.phase === "waiting") return done(0, "Ожидаем выезд");
  if (c.phase === "completed") return done(last.d, "Рейс завершён");
  const ci = st.findIndex((s) => s.status === "transit" || s.status === "arrived");
  if (ci < 0) return done(last.d, "На месте");
  const cur = st[ci];
  if (cur.status === "arrived") return done(cur.d, "На остановке");
  if (c.leg) {
    const el = c.leg.elapsed + (now - c.received) / 1000;
    const from = st[c.leg.from]?.d ?? 0;
    const p = Math.max(0, Math.min(0.9, el / c.leg.seconds));
    const rem = Math.ceil((c.leg.seconds - el) / 60);
    return done(from + (cur.d - from) * p, rem > 0 ? `В пути · ~${rem} мин` : "Скоро на месте");
  }
  return done(0, "В пути");
}
