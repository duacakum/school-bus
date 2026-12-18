import type { LatLngTuple } from "leaflet";
import type { Leg, Phase, TrackState } from "./api";
import { SERVICE_AREA_POLYGON } from "./routeConfig";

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
  d: number;                   // расстояние вдоль линии, м
}

/** Точка внутри полигона участка (ray casting). */
export function inArea(lat: number, lng: number): boolean {
  const P = SERVICE_AREA_POLYGON;
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [yi, xi] = P[i], [yj, xj] = P[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ---------- геометрия линии (локальная плоскость в метрах) ---------- */
export interface Route {
  len: number;
  pointAt(d: number): { lat: number; lng: number; bearing: number };
  project(p: LatLngTuple): number;
  slice(d0: number, d1: number): LatLngTuple[];
}

const EMPTY: Route = { len: 0, pointAt: () => ({ lat: 0, lng: 0, bearing: 0 }), project: () => 0, slice: () => [] };

export function createRoute(coords: LatLngTuple[]): Route {
  if (coords.length < 2) return EMPTY;
  const lat0 = coords[0][0], lng0 = coords[0][1], KY = 110540, KX = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const xy = (p: LatLngTuple): [number, number] => [(p[1] - lng0) * KX, (p[0] - lat0) * KY];
  const P = coords.map(xy);
  const CUM: number[] = [0];
  for (let i = 1; i < P.length; i++) CUM.push(CUM[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const len = CUM[CUM.length - 1];

  const pointAt = (d: number) => {
    d = Math.max(0, Math.min(len, d));
    let i = 1;
    while (i < CUM.length - 1 && CUM[i] < d) i++;
    const t = (d - CUM[i - 1]) / (CUM[i] - CUM[i - 1] || 1);
    const a = coords[i - 1], b = coords[i];
    const bearing = ((Math.atan2(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) * 180) / Math.PI + 360) % 360;
    return { lat: a[0] + (b[0] - a[0]) * t, lng: a[1] + (b[1] - a[1]) * t, bearing };
  };
  const project = (p: LatLngTuple) => {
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
  };
  const slice = (d0: number, d1: number): LatLngTuple[] => {
    if (d1 <= d0) return [];
    const a = pointAt(d0), b = pointAt(d1);
    const out: LatLngTuple[] = [[a.lat, a.lng]];
    for (let i = 0; i < CUM.length; i++) if (CUM[i] > d0 && CUM[i] < d1) out.push(coords[i]);
    out.push([b.lat, b.lng]);
    return out;
  };
  return { len, pointAt, project, slice };
}

export function bearingBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dx = (b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180), dy = (b.lat - a.lat) * 110540;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}
export const metersBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * 110540);

/* ---------- остановки: только те, что уже расставлены ---------- */
const STATUS: Record<string, MapStatus> = {
  pending: "pending", en_route: "transit", arrived: "arrived", done: "done", missed: "skipped", skipped: "skipped",
};

export function buildMapStops(state: TrackState, coords: LatLngTuple[], route: Route): MapStop[] {
  const placed = Math.min(coords.length, state.stops.length), mins = Math.round((state.leg?.seconds ?? 240) / 60);
  let prev = 0;
  return state.stops.slice(0, placed).map((s, i) => {
    const d = Math.max(prev, route.project(coords[i]));
    prev = d;
    return {
      id: s.position, order: String(i + 1).padStart(2, "0"), kind: s.kind,
      title: s.kind === "final" ? (state.direction === "morning" ? "Школа" : "Финиш") : s.mine ? "Ваш дом" : `Остановка ${i + 1}`,
      lat: coords[i][0], lng: coords[i][1], status: STATUS[s.status] ?? "pending",
      isUserStop: s.mine, minutesFromPrev: mins, d,
    };
  });
}

/* ---------- позиция автобуса по State Machine (если свежего GPS нет) ---------- */
export interface BusCtx { stops: MapStop[]; leg: Leg | null; received: number; phase: Phase; route: Route }

export function busFallback(c: BusCtx, now: number) {
  const st = c.stops, last = st[st.length - 1], R = c.route;
  const at = (d: number, label: string) => ({ ...R.pointAt(d), d, label });
  if (!last || R.len === 0) return at(0, "");
  if (c.phase === "waiting") return at(0, "Ожидаем выезд");
  if (c.phase === "completed") return at(last.d, "Рейс завершён");
  const ci = st.findIndex((s) => s.status === "transit" || s.status === "arrived");
  if (ci < 0) return at(last.d, "");                   // цель ещё не расставлена на карте
  const cur = st[ci];
  if (cur.status === "arrived") return at(cur.d, "На остановке");
  if (c.leg) {
    const el = c.leg.elapsed + (now - c.received) / 1000;
    const from = st[c.leg.from]?.d ?? 0;
    const p = Math.max(0, Math.min(0.9, el / c.leg.seconds));
    const rem = Math.ceil((c.leg.seconds - el) / 60);
    return at(from + (cur.d - from) * p, rem > 0 ? `В пути · ~${rem} мин` : "Скоро на месте");
  }
  return at(0, "В пути");
}
